# SPDX-License-Identifier: MPL-2.0
"""Publish source strings and editable translation values for the website."""

import json
import xml.etree.ElementTree as ET


def editor_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n",
                    encoding="utf-8", newline="\n")


def export_json_catalog(root, catalogs, project, stats, json_messages):
    project_dir = catalogs / project
    project_dir.mkdir(parents=True, exist_ok=True)
    english = json_messages(root / f"{project}/en-US.json")
    chinese = json_messages(root / f"{project}/zh-CN.json")
    reference = {**chinese, **english}
    editor_json(catalogs / f"{project}.json", list(reference.items()))
    for locale in stats:
        values = json_messages(root / f"{project}/{locale}.json")
        editor_json(project_dir / f"{locale}.json", {"rows": [[values.get(key)] for key in reference]})


def export_catalogs(root, output, template, classic_stats, neo_stats, installer_stats,
                    qt_messages, qt_forms, json_messages):
    catalogs = output / "catalogs"
    classic = catalogs / "classic"
    classic.mkdir(parents=True, exist_ok=True)
    keys = list(template)
    editor_json(catalogs / "classic.json", keys)
    for path in classic_stats:
        messages = qt_messages(ET.parse(path))
        rows = []
        finished_plural_sizes = set()
        for key in keys:
            translation = messages[key].find("translation")
            forms = qt_forms(translation)
            unfinished = translation is None or translation.get("type") is not None
            rows.append([forms, unfinished])
            if key[3] and forms and all(forms) and not unfinished:
                finished_plural_sizes.add(len(forms))
        editor_json(classic / f"{path.stem}.json", {
            "pluralForms": next(iter(finished_plural_sizes)) if len(finished_plural_sizes) == 1 else None,
            "rows": rows,
        })

    export_json_catalog(root, catalogs, "neo", neo_stats, json_messages)
    export_json_catalog(root, catalogs, "installer", installer_stats, json_messages)
