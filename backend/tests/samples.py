"""Builds realistic sample resumes (DOCX + PDF) in two different layouts for tests."""
from __future__ import annotations

import io

import docx
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

# (left text, right text). Right text is drawn right-aligned on the same line (like real resumes).
RESUME_A = [
    ("RAVI KUMAR REDDY", ""),
    ("Backend Engineer", ""),
    ("Hyderabad, Telangana, India | +91 98765 43210 | ravi.reddy@example.com", ""),
    ("linkedin.com/in/ravi-reddy | github.com/ravireddy", ""),
    ("", ""),
    ("SUMMARY", ""),
    ("Backend engineer with 4 years of experience building Spring Boot APIs.", ""),
    ("", ""),
    ("EXPERIENCE", ""),
    ("Backend Engineer | Acme Tech Pvt Ltd, Hyderabad", "Jun 2021 – Present"),
    ("• Built Spring Boot APIs serving 2M requests/day", ""),
    ("• Cut p95 latency from 800ms to 300ms", ""),
    ("Software Engineer Intern, Globex Solutions", "Jan 2021 – May 2021"),
    ("• Wrote Python scripts for data cleanup", ""),
    ("", ""),
    ("EDUCATION", ""),
    ("B.Tech in Computer Science, JNTU Hyderabad | 2017 – 2021 | CGPA 8.2", ""),
    ("", ""),
    ("SKILLS", ""),
    ("Languages: Java, Python, SQL", ""),
    ("Frameworks: Spring Boot, FastAPI", ""),
    ("Tools: Docker, AWS, Git", ""),
    ("", ""),
    ("CERTIFICATIONS", ""),
    ("AWS Certified Cloud Practitioner", ""),
]

RESUME_B = [
    ("Priya Sharma", ""),
    ("priya.s@mail.co.in  •  9876543210  •  Pune", ""),
    ("https://priyasharma.dev", ""),
    ("", ""),
    ("Professional Experience", ""),
    ("Acme Corp", ""),
    ("Senior Data Analyst", "03/2019 - 08/2023"),
    ("• Built dashboards used by 200 managers", ""),
    ("• Automated weekly reports with Python", ""),
    ("Initech", ""),
    ("Data Analyst", "2016 - 2019"),
    ("• Cleaned and modelled sales data", ""),
    ("", ""),
    ("Education", ""),
    ("Master of Computer Applications", ""),
    ("Pune University", "2014 - 2016"),
    ("Percentage: 78%", ""),
    ("", ""),
    ("Technical Skills", ""),
    ("Python, SQL, Tableau, Power BI", ""),
]


def make_docx(rows: list[tuple[str, str]]) -> bytes:
    d = docx.Document()
    for left, right in rows:
        d.add_paragraph(f"{left}\t{right}" if right else left)
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def make_pdf(rows: list[tuple[str, str]]) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    w, h = A4
    y = h - 50
    for left, right in rows:
        c.setFont("Helvetica", 10)
        if left:
            # reportlab's standard fonts lack some glyphs; swap bullets/dashes for latin-1 safe ones
            c.drawString(50, y, left.replace("•", "-").replace("–", "-"))
        if right:
            c.drawRightString(w - 50, y, right)
        y -= 14
    c.save()
    return buf.getvalue()


def make_blank_pdf() -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    c.rect(100, 100, 200, 200, fill=1)  # graphics only, no text (stands in for a scanned page)
    c.save()
    return buf.getvalue()
