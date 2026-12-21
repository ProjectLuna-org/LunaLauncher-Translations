#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Extract installer zh-CN and en-US catalogs from installer-shell/src/i18n.rs."""

import argparse
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_LOCALES = (
    "de-DE", "es-ES", "fr-FR", "it-IT", "ja-JP", "ko-KR", "pl-PL",
    "pt-BR", "ru-RU", "tr-TR", "uk-UA", "vi-VN", "zh-HK", "zh-TW",
)

STRING_LIT = r'"((?:[^"\\]|\\.)*)"'
ARM_PATTERN = re.compile(
    rf'{STRING_LIT}\s*=>\s*\(\s*{STRING_LIT}\s*,\s*{STRING_LIT}\s*,?\s*\)\s*,',
    re.DOTALL,
)


def decode_rust_string(raw: str) -> str:
    return json.loads(f'"{raw}"')


def extract_catalog(source_path: Path):
    text = source_path.read_text(encoding="utf-8")
    match = re.search(r'let\s*\(zh,\s*en\)\s*=\s*match\s+key\s*\{(.*?)_\s*=>\s*return\s+"\?"', text, re.DOTALL)
    if not match:
        raise SystemExit(f"Could not find match key block in {source_path}")
    body = match.group(1)
    zh = {}
    en = {}
    for arm in ARM_PATTERN.finditer(body):
        key = decode_rust_string(arm.group(1))
        zh_val = decode_rust_string(arm.group(2))
        en_val = decode_rust_string(arm.group(3))
        if key in zh:
            raise SystemExit(f"Duplicate key in {source_path}: {key}")
        zh[key] = zh_val
        en[key] = en_val
    expected = len(re.findall(r'=>\s*\(', body))
    if len(zh) != expected:
        raise SystemExit(f"Parsed {len(zh)} entries but found {expected} match arms in {source_path}")
    return zh, en


def write_json(path: Path, data: dict):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Path to installer-shell/src/i18n.rs")
    parser.add_argument("--output", type=Path, default=ROOT / "installer")
    parser.add_argument("--scaffold", action="store_true", help="Create empty {} files for missing target locales.")
    args = parser.parse_args()

    zh, en = extract_catalog(args.source)
    args.output.mkdir(parents=True, exist_ok=True)
    write_json(args.output / "zh-CN.json", zh)
    write_json(args.output / "en-US.json", en)
    if args.scaffold:
        for locale in DEFAULT_LOCALES:
            target = args.output / f"{locale}.json"
            if not target.exists():
                write_json(target, {})
    print(f"Extracted {len(zh)} installer keys to {args.output}")


if __name__ == "__main__":
    main()
