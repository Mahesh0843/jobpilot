from datetime import date

import pytest

from app.extract import ExtractError, extract
from app.parser import RANGE, parse_date, parse_resume, total_years
from tests.samples import RESUME_A, RESUME_B, make_blank_pdf, make_docx, make_pdf

TODAY = date(2026, 12, 19)


def parsed(data: bytes) -> dict:
    ex = extract(data)
    return parse_resume(ex.text, ex.links, today=TODAY)


@pytest.fixture(params=["docx", "pdf"])
def resume_a(request):
    return parsed((make_docx if request.param == "docx" else make_pdf)(RESUME_A))


@pytest.fixture(params=["docx", "pdf"])
def resume_b(request):
    return parsed((make_docx if request.param == "docx" else make_pdf)(RESUME_B))


class TestResumeA:
    def test_contact(self, resume_a):
        b = resume_a["profile"]["basics"]
        assert b["name"] == "Ravi Kumar Reddy"
        assert b["email"] == "ravi.reddy@example.com"
        assert b["phone"].replace(" ", "") == "+919876543210"
        assert b["location"]["city"] == "Hyderabad"
        assert b["location"]["region"] == "Telangana"
        assert b["location"]["countryCode"] == "IN"

    def test_links(self, resume_a):
        e = resume_a["profile"]["extensions"]
        assert e["linkedin"] == "https://linkedin.com/in/ravi-reddy"
        assert e["github"] == "https://github.com/ravireddy"

    def test_work(self, resume_a):
        w = resume_a["profile"]["work"]
        assert len(w) == 2
        assert (w[0]["position"], w[0]["name"]) == ("Backend Engineer", "Acme Tech Pvt Ltd")
        assert (w[0]["startDate"], w[0]["endDate"]) == ("2021-06", "")
        assert "Spring Boot APIs serving 2M requests/day" in w[0]["summary"]
        assert "p95 latency" in w[0]["summary"]
        assert (w[1]["position"], w[1]["name"]) == ("Software Engineer Intern", "Globex Solutions")
        assert (w[1]["startDate"], w[1]["endDate"]) == ("2021-01", "2021-05")
        assert "Python scripts" in w[1]["summary"]
        assert "Acme" not in w[1]["summary"]  # bodies do not bleed across entries

    def test_experience_estimate(self, resume_a):
        assert resume_a["profile"]["extensions"]["yearsExperience"] == "6"

    def test_education(self, resume_a):
        e = resume_a["profile"]["education"]
        assert len(e) == 1
        assert e[0]["studyType"].lower().replace(".", "") == "btech"
        assert e[0]["area"] == "Computer Science"
        assert "JNTU" in e[0]["institution"]
        assert e[0]["endDate"] == "2021"
        assert e[0]["score"] == "8.2"

    def test_skills(self, resume_a):
        names = [s["name"] for s in resume_a["profile"]["skills"]]
        assert names == ["Java", "Python", "SQL", "Spring Boot", "FastAPI", "Docker", "AWS", "Git"]

    def test_summary_not_in_work(self, resume_a):
        assert resume_a["profile"]["basics"]["summary"].startswith("Backend engineer with 4 years")


class TestResumeB:
    def test_contact(self, resume_b):
        b = resume_b["profile"]["basics"]
        assert b["name"] == "Priya Sharma"
        assert b["email"] == "priya.s@mail.co.in"
        assert b["phone"] == "9876543210"
        assert b["location"]["city"] == "Pune"
        assert resume_b["profile"]["extensions"]["website"] == "https://priyasharma.dev"

    def test_company_above_title_layout(self, resume_b):
        w = resume_b["profile"]["work"]
        assert [(x["name"], x["position"]) for x in w] == [("Acme Corp", "Senior Data Analyst"), ("Initech", "Data Analyst")]
        assert (w[0]["startDate"], w[0]["endDate"]) == ("2019-03", "2023-08")
        assert (w[1]["startDate"], w[1]["endDate"]) == ("2016", "2019")

    def test_education(self, resume_b):
        e = resume_b["profile"]["education"]
        assert len(e) == 1
        assert e[0]["studyType"].startswith("Master of Computer Applications")
        assert e[0]["institution"] == "Pune University"
        assert e[0]["endDate"] == "2016"
        assert e[0]["score"].startswith("78")

    def test_skills(self, resume_b):
        assert [s["name"] for s in resume_b["profile"]["skills"]] == ["Python", "SQL", "Tableau", "Power BI"]

    def test_years(self, resume_b):
        # 2016-2019 and 03/2019-08/2023 -> Jan 2016 .. Aug 2023 = 92 months = 7.7y
        assert resume_b["profile"]["extensions"]["yearsExperience"] == "7.7"


class TestNeverInvents:
    def test_empty_resume_sections_warn_and_stay_empty(self):
        text = "Jane Doe\njane@example.com\n\nSome free text about nothing in particular here, long enough."
        r = parse_resume(text, today=TODAY)
        p = r["profile"]
        assert p["work"][0]["name"] == "" and p["education"] == [] and p["skills"] == []
        assert p["extensions"]["yearsExperience"] == ""
        paths = {w["path"] for w in r["warnings"]}
        assert {"work", "education", "skills"} <= paths

    def test_unsure_company_title_is_flagged(self):
        text = "Jane Doe\njane@example.com\n\nEXPERIENCE\nSomething Unclear Here    2020 - 2022\n- did things"
        r = parse_resume(text, today=TODAY)
        assert any(w["path"].startswith("work.") for w in r["warnings"])

    def test_missing_contact_is_flagged_not_guessed(self):
        r = parse_resume("EXPERIENCE\nEngineer at Foo Ltd   2020 - 2022\n- x\n\nSKILLS\nPython", today=TODAY)
        b = r["profile"]["basics"]
        assert b["name"] == "" and b["email"] == "" and b["phone"] == ""
        assert {"basics.name", "basics.email", "basics.phone"} <= {w["path"] for w in r["warnings"]}


class TestDates:
    @pytest.mark.parametrize(
        "tok,expected",
        [("Jan 2021", (2021, 1)), ("June 2019", (2019, 6)), ("Sept 2018", (2018, 9)), ("03/2019", (3, 0)[:0] or (2019, 3)), ("2021-06", (2021, 6)), ("2016", (2016, 0)), ("Jan'21", (2021, 1)), ("Present", None), ("till date", None)],
    )
    def test_parse_date(self, tok, expected):
        assert parse_date(tok) == expected

    def test_range_regex(self):
        for s in ["Jun 2021 – Present", "03/2019 - 08/2023", "2016 - 2019", "January 2020 to March 2021", "Aug'19 – Dec'21"]:
            assert RANGE.search(s), s
        assert not RANGE.search("Call 9876543210 today")

    def test_overlaps_are_counted_once(self):
        # Jan 2020-Dec 2020 and Jun 2020-Jun 2021 -> 18 months
        a = (2020 * 12, 2020 * 12 + 11)
        b = (2020 * 12 + 5, 2021 * 12 + 5)
        assert total_years([a, b]) == 1.5


class TestExtractErrors:
    def test_scanned_pdf_has_clear_error(self):
        with pytest.raises(ExtractError, match="No readable text"):
            extract(make_blank_pdf())

    def test_unsupported_and_legacy_doc(self):
        with pytest.raises(ExtractError) as e:
            extract(b"just some text, not a resume file at all")
        assert e.value.status == 415
        with pytest.raises(ExtractError, match="Old .doc"):
            extract(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"0" * 100)

    def test_oversize_and_empty(self):
        with pytest.raises(ExtractError) as e:
            extract(b"%PDF-" + b"0" * (10 * 1024 * 1024 + 1))
        assert e.value.status == 413
        with pytest.raises(ExtractError):
            extract(b"")

    def test_corrupt_pdf(self):
        with pytest.raises(ExtractError, match="Could not read"):
            extract(b"%PDF-1.4 this is not really a pdf")


# ------------------------------------------------------------------------------------------
# Layouts the parser was NOT originally tuned on (regression tests from manual probing)
# ------------------------------------------------------------------------------------------
def pr(text: str) -> dict:
    return parse_resume(text, today=TODAY)


def test_title_at_company_with_dates_on_next_line_and_inline_skills():
    text = """Ananya Iyer
Bengaluru, Karnataka | ananya.iyer@gmail.com | +91-90000-11111

WORK EXPERIENCE
Senior Software Engineer at Zoho Corporation
March 2020 - Present
- Led migration to microservices
Software Developer at Freshworks
July 2017 - February 2020
- Built REST APIs

EDUCATION
Bachelor of Technology in Information Technology
Anna University, Chennai
2013 - 2017
CGPA: 8.9/10

SKILLS: Java, Spring, React, PostgreSQL, Kubernetes
"""
    p = pr(text)["profile"]
    assert [(w["position"], w["name"]) for w in p["work"]] == [("Senior Software Engineer", "Zoho Corporation"), ("Software Developer", "Freshworks")]
    assert p["work"][0]["startDate"] == "2020-03" and p["work"][1]["endDate"] == "2020-02"
    assert p["education"][0]["studyType"] == "Bachelor of Technology"
    assert p["education"][0]["area"] == "Information Technology"
    assert p["education"][0]["institution"] == "Anna University"
    assert [s["name"] for s in p["skills"]] == ["Java", "Spring", "React", "PostgreSQL", "Kubernetes"]


def test_company_and_dates_on_one_line_title_below_unbulleted_body():
    text = """Mohammed Faiz
faiz.m@outlook.com | 8885551234

EXPERIENCE
TCS Limited, Chennai  Aug 2018 – Oct 2022
Systems Engineer
Maintained banking applications and fixed production issues.
Wipro  Dec 2022 – Present
Senior Engineer
Worked on cloud migration

EDUCATION
B.E. Computer Science - Anna University - 2018

SKILLS
Java | SQL | Linux
"""
    p = pr(text)["profile"]
    assert [(w["position"], w["name"]) for w in p["work"]] == [("Systems Engineer", "TCS Limited"), ("Senior Engineer", "Wipro")]
    assert "banking applications" in p["work"][0]["summary"]
    assert "Maintained" not in p["work"][1]["summary"]
    assert (p["education"][0]["studyType"], p["education"][0]["area"], p["education"][0]["institution"]) == ("B.E.", "Computer Science", "Anna University")
    assert [s["name"] for s in p["skills"]] == ["Java", "SQL", "Linux"]


def test_fresher_internship_projects_not_counted_as_work():
    text = """SNEHA PATEL
sneha.patel@college.edu | +91 99887 76655 | Ahmedabad, Gujarat

EDUCATION
B.Tech Computer Engineering, Nirma University, Ahmedabad    2021 - 2025
CGPA: 9.1

INTERNSHIPS
Software Intern, Infosys    May 2024 - Jul 2024
- Worked on REST API testing

PROJECTS
Chat App    Jan 2024 - Mar 2024
- Built a chat application with Node.js

TECHNICAL SKILLS
Python, JavaScript, React, Node.js
"""
    p = pr(text)["profile"]
    assert p["basics"]["name"] == "Sneha Patel"
    assert [(w["position"], w["name"]) for w in p["work"]] == [("Software Intern", "Infosys")]
    e = p["education"][0]
    assert (e["studyType"], e["area"], e["institution"], e["endDate"], e["score"]) == ("B.Tech", "Computer Engineering", "Nirma University", "2025", "9.1")


def test_languages_line_inside_skills_does_not_end_the_skills_section():
    text = "Jo Lee\njo@x.com\n\nSKILLS\nLanguages: Java, Go\nTools: Docker\n"
    assert [s["name"] for s in pr(text)["profile"]["skills"]] == ["Java", "Go", "Docker"]
