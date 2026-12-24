"""Turn an uploaded PDF/DOCX into plain text (plus any hyperlink targets). No OCR, no network.

Resume contents are never logged. Callers get text back and nothing else is retained.
"""
from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass, field

MAX_BYTES = 10 * 1024 * 1024
MAX_PDF_PAGES = 15


class ExtractError(Exception):
    """Raised with a message that is safe to show to the user."""

    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


@dataclass
class Extracted:
    text: str
    links: list[str] = field(default_factory=list)
    kind: str = ""
    pages: int = 0


_BULLETS = "•●▪◦■□▶►➢✓✔–·"


def normalize_text(raw: str) -> str:
    t = raw.replace("\t", "  ").replace("\u00a0", " ").replace("\u200b", "").replace("\r", "\n")
    # Word/Wingdings bullets come out of PDFs as private-use characters (e.g. U+F0B7)
    t = re.sub(r"(?m)^\s*[\ue000-\uf8ff]\s*", "• ", t)
    lines = []
    for line in t.split("\n"):
        line = line.rstrip()
        stripped = line.lstrip()
        if stripped and stripped[0] in "•●▪◦■□▶►➢✓✔·" or re.match(r"^[-*]\s+", stripped):
            stripped = "- " + re.sub(r"^[•●▪◦■□▶►➢✓✔·\-*]\s*", "", stripped)
        lines.append(re.sub(r"[ \t]{2,}", "  ", stripped))
    out = "\n".join(lines)
    return re.sub(r"\n{3,}", "\n\n", out).strip()


def detect_kind(data: bytes) -> str:
    if data[:5] == b"%PDF-":
        return "pdf"
    if data[:2] == b"PK" and zipfile.is_zipfile(io.BytesIO(data)):
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            if "word/document.xml" in z.namelist():
                return "docx"
    if data[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        raise ExtractError("Old .doc files are not supported. Save the resume as .docx or PDF and try again.", 415)
    raise ExtractError("Unsupported file. Upload a PDF or DOCX resume.", 415)


def _pdf(data: bytes) -> Extracted:
    import pdfplumber

    texts: list[str] = []
    links: list[str] = []
    try:
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            pages = len(pdf.pages)
            for page in pdf.pages[:MAX_PDF_PAGES]:
                texts.append(page.extract_text() or "")
                for h in page.hyperlinks or []:
                    uri = h.get("uri")
                    if uri:
                        links.append(uri)
    except Exception as e:  # corrupt / encrypted
        raise ExtractError("Could not read this PDF (is it corrupted or password-protected?).") from e
    return Extracted("\n".join(texts), links, "pdf", pages)


def _docx(data: bytes) -> Extracted:
    import docx
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    try:
        document = docx.Document(io.BytesIO(data))
    except Exception as e:
        raise ExtractError("Could not read this DOCX file.") from e

    lines: list[str] = []
    body = document.element.body
    for child in body.iterchildren():
        tag = child.tag.rsplit("}", 1)[-1]
        if tag == "p":
            para = Paragraph(child, document)
            style = (para.style.name or "") if para.style is not None else ""
            numbered = child.pPr is not None and child.pPr.numPr is not None
            # Word keeps the bullet in the formatting, not in the text: put it back.
            is_item = bool(para.text.strip()) and (numbered or style.startswith("List"))
            lines.append(("• " if is_item else "") + para.text)
        elif tag == "tbl":
            for row in Table(child, document).rows:
                seen: set[int] = set()
                cells = []
                for cell in row.cells:  # merged cells repeat; dedupe by identity
                    if id(cell._tc) in seen:
                        continue
                    seen.add(id(cell._tc))
                    cells.append(cell.text.strip())
                lines.append("  ".join(c for c in cells if c))
    links = [r.target_ref for r in document.part.rels.values() if r.reltype.endswith("/hyperlink")]
    return Extracted("\n".join(lines), links, "docx", 0)


def extract(data: bytes) -> Extracted:
    if len(data) > MAX_BYTES:
        raise ExtractError("File is larger than 10 MB.", 413)
    if not data:
        raise ExtractError("The file is empty.")
    kind = detect_kind(data)
    ex = _pdf(data) if kind == "pdf" else _docx(data)
    ex.text = normalize_text(ex.text)
    if len(ex.text) < 40:
        raise ExtractError(
            "No readable text found. This looks like a scanned or image-only file; export a text-based PDF or use the DOCX."
        )
    return ex
