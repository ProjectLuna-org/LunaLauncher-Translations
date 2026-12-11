#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Seed or refresh a Qt locale by exact context, source, comment and plural flag."""

import argparse
from collections import defaultdict
from copy import deepcopy
from pathlib import Path, PurePosixPath
import xml.etree.ElementTree as ET

from build import QT_ARGS, arguments, qt_forms, qt_messages


def source_file(path):
    return PurePosixPath(path.replace("\\", "/")).name


def match_po_locations(candidates, entry, locations):
    references = {(source_file(path), line) for path, line in entry.occurrences}
    files = {path for path, _ in references}
    by_file = []
    by_line = []
    for key in candidates:
        occurrences = locations[key]
        if files.intersection(path for path, _ in occurrences):
            by_file.append(key)
        if references.intersection(occurrences):
            by_line.append(key)
    return by_file if len(by_file) == 1 else by_line


def same_translation(left, right):
    return (left is not None and right is not None
            and left.get("type") == right.get("type")
            and qt_forms(left) == qt_forms(right))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("template", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--language", required=True)
    parser.add_argument("--upstream", type=Path)
    parser.add_argument("--po", type=Path, action="append", default=[])
    parser.add_argument("--po-locations", type=Path, help="Qt template extracted with -locations absolute")
    args = parser.parse_args()
    template = ET.parse(args.template)
    template.getroot().set("language", args.language)
    messages = qt_messages(template)
    upstream = qt_messages(ET.parse(args.upstream)) if args.upstream else {}
    current = qt_messages(ET.parse(args.output)) if args.output.is_file() else {}
    overrides = {}
    conflicts = set()
    missing = set()
    ambiguous = set()
    if args.po:
        import polib

        locations = defaultdict(set)
        if args.po_locations:
            for key, message in qt_messages(ET.parse(args.po_locations)).items():
                for occurrence in message.findall("location"):
                    filename, line = occurrence.get("filename"), occurrence.get("line")
                    if filename and line and line.isdecimal():
                        locations[key].add((source_file(filename), line))
        by_source = defaultdict(list)
        for key in messages:
            if not key[2] and not key[3]:
                by_source[key[1]].append(key)
        for path in args.po:
            for entry in polib.pofile(str(path)):
                if entry.obsolete or entry.msgid_plural or not entry.msgstr.strip():
                    continue
                if entry.msgctxt:
                    context, _, comment = entry.msgctxt.partition("|")
                    key = (context, entry.msgid, comment, False)
                else:
                    candidates = by_source[entry.msgid]
                    if not candidates:
                        missing.add((None, entry.msgid))
                        continue
                    if len(candidates) > 1:
                        candidates = match_po_locations(candidates, entry, locations)
                        if len(candidates) != 1:
                            ambiguous.add(entry.msgid)
                            continue
                    key = candidates[0]
                if key not in messages:
                    missing.add(key)
                    continue
                if key in overrides and overrides[key][0] != entry.msgstr:
                    conflicts.add(key)
                if key not in overrides:
                    overrides[key] = (entry.msgstr, "fuzzy" in entry.flags)
    if args.po:
        print(f"Matched {len(overrides)} legacy PO keys. Unmatched: {len(missing)}, "
              f"ambiguous: {len(ambiguous)}, conflicting: {len(conflicts)}.")

    for key, message in messages.items():
        translation = message.find("translation")
        candidate = upstream.get(key)
        upstream_item = None
        if candidate is not None and candidate.find("translation") is not None:
            item = candidate.find("translation")
            if item.get("type") not in {"obsolete", "vanished"} and any(qt_forms(item)):
                upstream_item = item
                translation = deepcopy(item)
        if key in overrides:
            text, fuzzy = overrides[key]
            translation = ET.Element("translation", {"type": "unfinished"} if fuzzy or key in conflicts else {})
            translation.text = text
        forms = qt_forms(translation)
        if any(forms) and any(arguments(QT_ARGS, key[1]) != arguments(QT_ARGS, form) for form in forms):
            translation.set("type", "unfinished")
        if key in current:
            existing = current[key].find("translation")
            # An explicit PO import can replace an empty entry or an inherited Prism translation.
            if existing is not None and (key not in overrides
                                         or (any(qt_forms(existing)) and not same_translation(existing, upstream_item))):
                translation = deepcopy(existing)
        message.remove(message.find("translation"))
        message.append(translation)

    ET.indent(template, space="    ")
    args.output.write_text('<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE TS>\n'
                           + ET.tostring(template.getroot(), encoding="unicode") + "\n",
                           encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
