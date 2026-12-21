#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Validate and build the Classic, NeoUI, and Installer language packs."""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import xml.etree.ElementTree as ET

from editor_catalogs import export_catalogs

ROOT = Path(__file__).resolve().parents[1]
QT_ARGS = re.compile(r"%L?(?:[1-9]\d*|n)")
QT_LOCALE = re.compile(r"[a-z]{2,3}(?:[_@][A-Za-z0-9]+)*")
VUE_ARGS = re.compile(r"\{(?:[A-Za-z_][\w-]*|\d+)\}")


def arguments(pattern, value):
    return Counter(pattern.findall(value))


def qt_messages(tree):
    messages = {}
    for context in tree.findall("context"):
        for message in context.findall("message"):
            key = (context.findtext("name", ""), message.findtext("source", ""),
                   message.findtext("comment", ""), message.get("numerus") == "yes")
            if key in messages:
                raise ValueError(f"Duplicate Qt message: {key}")
            messages[key] = message
    return messages


def qt_forms(translation):
    if translation is None:
        return []
    forms = translation.findall("numerusform")
    return [form.text or "" for form in forms] if forms else [translation.text or ""]


def qt_stats(path, template, errors):
    messages = qt_messages(ET.parse(path))
    if set(messages) != set(template):
        errors.append(f"{path.name}: message keys differ from classic/template.ts")
    translated = fuzzy = 0
    for key, message in messages.items():
        translation = message.find("translation")
        forms = qt_forms(translation)
        if not any(forms):
            continue
        if translation.get("type") == "unfinished":
            fuzzy += 1
            continue
        if translation.get("type") is not None:
            errors.append(f"{path.name}: invalid translation state for {key}")
        if bool(translation.findall("numerusform")) != key[3] or not all(forms):
            errors.append(f"{path.name}: invalid plural forms for {key}")
        if any(arguments(QT_ARGS, key[1]) != arguments(QT_ARGS, form) for form in forms):
            errors.append(f"{path.name}: placeholder mismatch for {key}")
        translated += 1
    return {"translated": translated, "fuzzy": fuzzy, "untranslated": len(template) - translated - fuzzy}


def no_duplicates(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError(f"Duplicate JSON key {key!r}")
        obj[key] = value
    return obj


def json_messages(path):
    def walk(value, keys):
        if isinstance(value, str) and keys:
            yield keys, value
        elif isinstance(value, dict):
            for key, child in value.items():
                if not key or key in {"__proto__", "prototype", "constructor"}:
                    raise ValueError(f"{path.name}: invalid JSON key {key!r}")
                yield from walk(child, (*keys, key))
        else:
            raise ValueError(f"{path.name}: expected a string or object at {keys}")

    return dict(walk(json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=no_duplicates), ()))


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def collect_json_project(project_dir, label, errors):
    paths = sorted((ROOT / project_dir).glob("*.json"))
    reference = {
        **json_messages(ROOT / f"{project_dir}/zh-CN.json"),
        **json_messages(ROOT / f"{project_dir}/en-US.json"),
    }
    index = {}
    for path in paths:
        if not re.fullmatch(r"[a-z]{2,3}(?:-[A-Za-z0-9]+)*", path.stem):
            errors.append(f"Invalid {label} locale: {path.name}")
            continue
        messages = json_messages(path)
        for key, translated in messages.items():
            if key not in reference:
                errors.append(f"{project_dir}/{path.name}: unknown key {key}")
            elif translated and arguments(VUE_ARGS, reference[key]) != arguments(VUE_ARGS, translated):
                errors.append(f"{project_dir}/{path.name}: placeholder mismatch at {key}")
        index[path.stem] = {
            "file": path.name,
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "translated": sum(bool(value.strip()) for value in messages.values()),
            "total": len(reference),
        }
    return paths, reference, index


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    parser.add_argument("--lrelease", default="lrelease")
    parser.add_argument("--check", action="store_true", help="Validate sources without compiling.")
    args = parser.parse_args()
    errors = []
    template = qt_messages(ET.parse(ROOT / "classic/template.ts"))
    classic_files = {}
    for path in sorted((ROOT / "classic").glob("*.ts")):
        if path.stem == "template":
            continue
        if not QT_LOCALE.fullmatch(path.stem):
            errors.append(f"Invalid Qt locale: {path.name}")
            continue
        classic_files[path] = qt_stats(path, template, errors)

    neo_paths, neo_reference, neo_index = collect_json_project("neo", "NeoUI", errors)
    installer_paths, installer_reference, installer_index = collect_json_project("installer", "Installer", errors)

    if not classic_files or not template or not neo_reference or not installer_reference:
        errors.append("Missing Classic, NeoUI, or Installer messages")
    if errors:
        raise SystemExit("\n".join(errors))
    print(f"Validated {len(classic_files)} Classic locales ({len(template)} messages), "
          f"{len(neo_index)} NeoUI locales ({len(neo_reference)} keys), "
          f"{len(installer_index)} Installer locales ({len(installer_reference)} keys).", flush=True)
    if args.check:
        return

    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    classic_index = {}
    for path, stats in classic_files.items():
        qm = output / f"mmc_{path.stem}.qm"
        subprocess.run([args.lrelease, "-nounfinished", str(path), "-qm", str(qm)], check=True)
        data = qm.read_bytes()
        sha1 = hashlib.sha1(data).hexdigest()  # Classic index v2 compatibility.
        filename = f"{sha1}.class"
        qm.replace(output / filename)
        classic_index[path.stem] = {"file": filename, "sha1": sha1, "size": len(data), **stats}
    write_json(output / "index_v2.json",
               {"file_type": "MMC-TRANSLATION-INDEX", "version": 2, "languages": classic_index})
    for project_dir, paths, index in (("neo", neo_paths, neo_index), ("installer", installer_paths, installer_index)):
        project_output = output / project_dir
        project_output.mkdir(exist_ok=True)
        for path in paths:
            shutil.copyfile(path, project_output / path.name)
        write_json(project_output / "index.json", {"version": 1, "languages": index})
    shutil.copytree(ROOT / "site", output, dirs_exist_ok=True)
    export_catalogs(ROOT, output, template, classic_files, neo_index, installer_index,
                    qt_messages, qt_forms, json_messages)
    for path in ("LICENSE", "LICENSE-MPL-2.0", "LICENSE-GPL-3.0", "NOTICE.md"):
        shutil.copyfile(ROOT / path, output / Path(path).name)
    shutil.copyfile(ROOT / "LICENSE", output / "Apache-2.0.txt")


if __name__ == "__main__":
    main()
