"""Merges the rendered parts into one PDF with outline bookmarks and metadata.

Usage: python3 merge.py OUT.pdf PART1.pdf PART2.pdf ...
"""
import sys
from pypdf import PdfReader, PdfWriter

out, parts = sys.argv[1], sys.argv[2:]
writer = PdfWriter()
labels = {
    "0-cover.pdf": "Cover",
    "1-front.pdf": "Start here and contents",
    "A-0-divider.pdf": "Part A: Product Requirements Document",
    "B-0-divider.pdf": "Part B: Integration Spec for Claude Code",
}
for part in parts:
    start = len(writer.pages)
    for page in PdfReader(part).pages:
        writer.add_page(page)
    name = part.rsplit("/", 1)[-1]
    if name in labels:
        writer.add_outline_item(labels[name], start)
writer.add_metadata({
    "/Title": "Rample Video Studio: PRD and Claude Code Integration Spec (v3)",
    "/Author": "BAXA Consulting",
    "/Subject": "Part A: Product Requirements Document. Part B: Integration Spec for Claude Code.",
})
with open(out, "wb") as f:
    writer.write(f)
