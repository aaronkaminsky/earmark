#!/usr/bin/env python3
"""Parse SJPL Classic Catalog reading-history export to JSONL."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

FIELD_LABELS = (
    "ADD AUTHOR",
    "ADD TITLE",
    "PUB INFO",
    "ISBN/ISSN",
    "STANDARD #",
    "LOCATIONS",
    "AUTHOR",
    "TITLE",
    "EDITION",
    "DESCRIPT",
    "SERIES",
    "SUBJECT",
    "NOTE",
)

RECORD_RE = re.compile(r"^Record (\d+) of (\d+)\r?$", re.MULTILINE)
HOLDING_RE = re.compile(r"^(\d+) > (.+)$")

# Map export labels to JSON keys; list values are appended per occurrence.
FIELD_MAP: dict[str, tuple[str, bool]] = {
    "AUTHOR": ("authors", True),
    "ADD AUTHOR": ("add_authors", True),
    "TITLE": ("title", False),
    "ADD TITLE": ("add_titles", True),
    "EDITION": ("edition", False),
    "PUB INFO": ("pub_info", True),
    "DESCRIPT": ("description", False),
    "SERIES": ("series", True),
    "LOCATIONS": ("locations", False),
    "SUBJECT": ("subjects", True),
    "NOTE": ("notes", True),
    "ISBN/ISSN": ("isbns", True),
    "STANDARD #": ("standard_numbers", True),
}


def split_records(text: str) -> list[tuple[int, int, str]]:
    parts = RECORD_RE.split(text)
    records: list[tuple[int, int, str]] = []
    for i in range(1, len(parts), 3):
        records.append((int(parts[i]), int(parts[i + 1]), parts[i + 2]))
    return records


def parse_field_line(line: str) -> tuple[str, str] | None:
    for label in FIELD_LABELS:
        if line.startswith(label):
            rest = line[len(label) :]
            if rest and not rest[:1].isspace():
                continue
            return label, rest.strip()
    return None


def parse_body(body: str) -> dict:
    record: dict = {
        "authors": [],
        "add_authors": [],
        "add_titles": [],
        "pub_info": [],
        "series": [],
        "subjects": [],
        "notes": [],
        "isbns": [],
        "standard_numbers": [],
        "holdings": [],
    }
    current_label: str | None = None

    for raw in body.splitlines():
        line = raw.rstrip("\r")
        if not line.strip():
            continue

        holding = HOLDING_RE.match(line)
        if holding:
            current_label = None
            record["holdings"].append(
                {"copy": int(holding.group(1)), "raw": holding.group(2).strip()}
            )
            continue

        if line[0].isspace():
            if current_label is None:
                continue
            key, is_list = FIELD_MAP[current_label]
            chunk = line.strip()
            if is_list:
                if record[key]:
                    record[key][-1] = f"{record[key][-1]} {chunk}"
                else:
                    record[key].append(chunk)
            else:
                record[key] = f"{record.get(key, '')} {chunk}".strip()
            continue

        parsed = parse_field_line(line)
        if parsed is None:
            continue

        current_label, value = parsed
        key, is_list = FIELD_MAP[current_label]
        if is_list:
            record[key].append(value)
        else:
            record[key] = value

    return record


def record_to_json(num: int, total: int, body: str) -> dict:
    parsed = parse_body(body)
    return {
        "source": "sjpl_classic",
        "record_num": num,
        "record_total": total,
        "title": parsed.get("title"),
        "authors": parsed["authors"],
        "add_authors": parsed["add_authors"],
        "add_titles": parsed["add_titles"],
        "edition": parsed.get("edition"),
        "pub_info": parsed["pub_info"],
        "description": parsed.get("description"),
        "series": parsed["series"],
        "locations": parsed.get("locations"),
        "subjects": parsed["subjects"],
        "notes": parsed["notes"],
        "isbns": parsed["isbns"],
        "standard_numbers": parsed["standard_numbers"],
        "holdings": parsed["holdings"],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "input",
        type=Path,
        nargs="?",
        default=Path("data/export_full.txt"),
        help="SJPL Full Display export file",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=Path("data/sjpl_borrowing_history.jsonl"),
        help="Output JSONL path",
    )
    args = parser.parse_args()

    if not args.input.is_file():
        print(f"error: input not found: {args.input}", file=sys.stderr)
        return 1

    text = args.input.read_text(encoding="utf-8", errors="replace")
    records = split_records(text)
    if not records:
        print("error: no records found", file=sys.stderr)
        return 1

    total = records[0][1]
    nums = {r[0] for r in records}
    missing = [n for n in range(1, total + 1) if n not in nums]
    if missing:
        print(f"warning: missing record numbers: {missing[:10]}...", file=sys.stderr)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8") as out:
        for num, rec_total, body in records:
            out.write(json.dumps(record_to_json(num, rec_total, body), ensure_ascii=False))
            out.write("\n")

    print(f"wrote {len(records)} records to {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
