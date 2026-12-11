#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Merge two Prism snapshots into Luna's Classic locale catalogs."""

import argparse
from copy import deepcopy
from pathlib import Path
import re
import xml.etree.ElementTree as ET

from build import QT_ARGS, QT_LOCALE, ROOT, arguments, qt_forms, qt_messages


def upstream_translation(message, key):
    translation = message.find("translation") if message is not None else None
    forms = qt_forms(translation)
    if not any(forms) or translation.get("type") not in {None, "unfinished"}:
        return None
    if (bool(translation.findall("numerusform")) != key[3] or not all(forms)
            or any(arguments(QT_ARGS, key[1]) != arguments(QT_ARGS, form) for form in forms)):
        translation = deepcopy(translation)
        translation.set("type", "unfinished")
    return translation


def translation_value(element):
    if not any(qt_forms(element)):
        return None
    return (element.get("type"), bool(element.findall("numerusform")), qt_forms(element))


def sync_locale(path, source, previous, template, template_keys):
    upstream = ET.parse(source)
    new_messages = qt_messages(upstream)
    old_messages = qt_messages(ET.parse(previous)) if previous.is_file() else {}
    if path.is_file():
        catalog = ET.parse(path)
    else:
        catalog = deepcopy(template)
        language = upstream.getroot().get("language")
        if not language:
            raise ValueError(f"{source.name}: missing upstream Qt language")
        catalog.getroot().set("language", language)

    messages = qt_messages(catalog)
    if messages.keys() != template_keys:
        raise ValueError(f"{path.name}: update locale keys to match classic/template.ts first")
    changed = 0
    for key, message in messages.items():
        incoming = upstream_translation(new_messages.get(key), key)
        if incoming is None:
            continue
        current = message.find("translation")
        current_value = translation_value(current)
        if current_value == translation_value(incoming):
            continue
        previous_value = translation_value(upstream_translation(old_messages.get(key), key))
        if current_value is not None and current_value != previous_value:
            continue
        if current is not None:
            message.remove(current)
        message.append(deepcopy(incoming))
        changed += 1

    if changed:
        ET.indent(catalog, space="    ")
        path.write_text('<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE TS>\n'
                        + ET.tostring(catalog.getroot(), encoding="unicode") + "\n",
                        encoding="utf-8", newline="\n")
        print(f"{path.name}: {changed} updated messages")
    return changed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path, help="Current Prism translation snapshot")
    parser.add_argument("previous", type=Path, help="Previously synced Prism snapshot")
    parser.add_argument("revision", help="Commit SHA of the current snapshot")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.revision):
        parser.error("revision must be a full lowercase Git commit SHA")
    if not all((folder / ".template.ts").is_file() for folder in (args.upstream, args.previous)):
        parser.error("both Prism snapshots must contain .template.ts")

    classic = ROOT / "classic"
    template = ET.parse(classic / "template.ts")
    keys = qt_messages(template).keys()
    changes = 0
    for source in sorted(args.upstream.glob("*.ts")):
        if QT_LOCALE.fullmatch(source.stem):
            changes += sync_locale(classic / source.name, source, args.previous / source.name, template, keys)
    (classic / "prism-revision.txt").write_text(args.revision + "\n", encoding="ascii", newline="\n")
    print(f"Prism {args.revision}: {changes} updated messages")


if __name__ == "__main__":
    main()
