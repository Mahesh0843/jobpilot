"""Regressions found by parsing real Word files (and LibreOffice PDFs of them), and by fuzzing."""
import io
import random
import time

import docx
import pytest

from app.extract import extract, normalize_text
from app.parser import parse_resume
from tests.test_parser import TODAY


def _save(d) -> bytes:
    b = io.BytesIO()
    d.save(b)
    return b.getvalue()


def _profile(data: bytes) -> dict:
    return parse_resume(extract(data).text, today=TODAY)["profile"]


def test_word_list_bullets_do_not_become_the_next_jobs_title():
    d = docx.Document()
    for t in ["Karthik Subramanian", "karthik.s@proton.me | +91 91234 56789", "WORK EXPERIENCE", "Senior Data Engineer, Zoho Corporation\tJan 2019 – Present"]:
        d.add_paragraph(t)
    d.add_paragraph("Designed Airflow pipelines", style="List Bullet")
    d.add_paragraph("Reduced cloud spend by 30%", style="List Bullet")
    d.add_paragraph("Data Engineer, Mu Sigma\tJul 2014 – Dec 2018")
    d.add_paragraph("Built ETL jobs", style="List Bullet")
    w = _profile(_save(d))["work"]
    assert [(x["position"], x["name"]) for x in w] == [("Senior Data Engineer", "Zoho Corporation"), ("Data Engineer", "Mu Sigma")]
    assert w[0]["summary"] == "Designed Airflow pipelines\nReduced cloud spend by 30%"


def test_unmarked_bullets_do_not_become_the_next_jobs_title_either():
    text = "A B\na@b.co\n\nEXPERIENCE\nSenior Engineer, Foo Ltd  2019 - 2021\nShipped the thing\nFixed the other thing\nEngineer, Bar Ltd  2016 - 2019\nDid work"
    w = parse_resume(text, today=TODAY)["profile"]["work"]
    assert [(x["position"], x["name"]) for x in w] == [("Senior Engineer", "Foo Ltd"), ("Engineer", "Bar Ltd")]


def test_word_pdf_bullet_glyphs_are_recognised():
    assert normalize_text("\uf0b7 Built APIs\n\uf0a7Led work") == "- Built APIs\n- Led work"


def test_table_layout_and_wrapped_bullets():
    d = docx.Document()
    d.add_paragraph("Sana Qureshi")
    d.add_paragraph("sana.q@gmail.com | 9988776655 | Mumbai, Maharashtra")
    t = d.add_table(rows=0, cols=2)
    for a, b in [("EXPERIENCE", ""), ("Acme Fintech", "Product Manager\nApr 2020 – Present\n- Launched payments used by 1M\nusers"),
                 ("Beta Retail", "Associate Product Manager\nJun 2017 – Mar 2020\n- Ran A/B tests"), ("SKILLS", "Roadmapping, SQL, Figma")]:
        c = t.add_row().cells
        c[0].text, c[1].text = a, b
    p = _profile(_save(d))
    assert [(x["position"], x["name"]) for x in p["work"]] == [("Product Manager", "Acme Fintech"), ("Associate Product Manager", "Beta Retail")]
    assert p["work"][0]["summary"].endswith("1M users")
    assert [s["name"] for s in p["skills"]] == ["Roadmapping", "SQL", "Figma"]


@pytest.mark.parametrize("blob", ["a" * 50000, "9" * 50000, "a." * 25000, "A " * 25000, "( " * 25000, "Bachelor of " + "a " * 20000])
@pytest.mark.parametrize("head", ["", "EXPERIENCE\n", "EDUCATION\n"])
def test_malformed_input_cannot_stall_the_parser(blob, head):
    t = time.time()
    parse_resume(head + blob, today=TODAY)
    assert time.time() - t < 2


def test_random_corruption_never_crashes():
    rnd = random.Random(7)
    base = "Jo Lee\njo@x.com | 9876543210\nEXPERIENCE\nEngineer at Foo  Jan 2020 – Present\n- x\nEDUCATION\nB.Tech in CS, IIT Delhi 2016 - 2020 CGPA: 9\nSKILLS\nJava, Go"
    for _ in range(500):
        t = list(base)
        for _ in range(rnd.randint(1, 40)):
            t[rnd.randrange(len(t))] = rnd.choice(["", "\n", " ", "–", "|", "0", "9/", "é", "हि", "(", "- "])
        parse_resume("".join(t), today=TODAY)
