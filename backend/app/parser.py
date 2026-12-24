"""Rules-first resume parser. Deterministic, no network, no LLM.

Output matches the extension's Profile shape, plus a list of warnings telling the UI which
fields the user should double-check. When unsure we leave a field empty and warn; we never guess.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date

# --------------------------------------------------------------------------------------------
# Dates
# --------------------------------------------------------------------------------------------
_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
_MON = r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?"
_DATE = rf"(?:{_MON}\s*['’]?\s*\d{{2,4}}|\d{{1,2}}/\d{{4}}|\d{{4}}-\d{{2}}|(?<!\d)(?:19|20)\d{{2}}(?!\d))"
_PRESENT = r"(?:present|current|till date|till now|to date|now|ongoing)"
RANGE = re.compile(rf"(?P<s>{_DATE})\s*(?:-|–|—|to|until|till)\s*(?P<e>{_DATE}|{_PRESENT})", re.I)


def _year(tok: str) -> int:
    y = int(tok)
    if y < 100:
        return 2000 + y if y < 70 else 1900 + y
    return y


def parse_date(tok: str) -> tuple[int, int] | None:
    """-> (year, month) with month 0 when unknown. None for 'present'."""
    t = tok.strip().lower().replace("’", "'")
    if re.fullmatch(_PRESENT, t):
        return None
    m = re.fullmatch(rf"({_MON})\s*'?\s*(\d{{2,4}})", t)
    if m:
        return _year(m.group(2)), _MONTHS.index(m.group(1)[:3]) + 1
    m = re.fullmatch(r"(\d{1,2})/(\d{4})", t)
    if m:
        mo = int(m.group(1))
        return int(m.group(2)), mo if 1 <= mo <= 12 else 0
    m = re.fullmatch(r"(\d{4})-(\d{2})", t)
    if m:
        mo = int(m.group(2))
        return int(m.group(1)), mo if 1 <= mo <= 12 else 0
    m = re.fullmatch(r"(\d{4})", t)
    if m:
        return int(m.group(1)), 0
    return None


def fmt_date(d: tuple[int, int] | None) -> str:
    if d is None:
        return ""
    y, m = d
    return f"{y}-{m:02d}" if m else f"{y}"


def _range_months(s: tuple[int, int], e: tuple[int, int] | None, today: date) -> tuple[int, int]:
    start = s[0] * 12 + (s[1] - 1 if s[1] else 0)
    if e is None:
        end = today.year * 12 + today.month - 1
    else:
        end = e[0] * 12 + (e[1] - 1 if e[1] else (today.month - 1 if e[0] == today.year else 11))
    return start, max(start, end)


def total_years(ranges: list[tuple[int, int]]) -> float:
    """Union of month-index ranges (overlaps counted once), in years."""
    if not ranges:
        return 0.0
    merged: list[list[int]] = []
    for s, e in sorted(ranges):
        if merged and s <= merged[-1][1] + 1:
            merged[-1][1] = max(merged[-1][1], e)
        else:
            merged.append([s, e])
    months = sum(e - s + 1 for s, e in merged)
    return round(months / 12, 1)


# --------------------------------------------------------------------------------------------
# Sections
# --------------------------------------------------------------------------------------------
SECTION_HEADS = {
    "summary": {"summary", "professional summary", "profile", "profile summary", "objective", "career objective", "about me", "about"},
    "experience": {
        "experience", "work experience", "professional experience", "employment", "employment history",
        "work history", "career history", "internships", "internship experience", "relevant experience",
    },
    "education": {"education", "academic background", "academics", "educational qualification", "educational qualifications", "qualifications", "academic qualifications"},
    "skills": {"skills", "technical skills", "key skills", "core competencies", "technologies", "tech stack", "skills & tools", "skills and tools", "technical proficiency", "it skills"},
    "projects": {"projects", "personal projects", "academic projects", "key projects", "selected projects"},
    "certifications": {"certifications", "certificates", "licenses", "licenses & certifications", "courses"},
    "other": {
        "achievements", "awards", "publications", "languages", "interests", "hobbies", "references",
        "declaration", "extracurricular activities", "volunteer experience", "volunteering", "personal details",
        "personal information", "activities",
    },
}


def heading_of(line: str) -> str | None:
    if len(line) > 45 or line.startswith("- "):
        return None
    t = re.sub(r"[^a-z& ]", "", line.lower()).strip()
    t = re.sub(r"\s+", " ", t)
    for sec, names in SECTION_HEADS.items():
        if t in names:
            return sec
    return None


def split_sections(lines: list[str]) -> dict[str, list[str]]:
    sections: dict[str, list[str]] = {"header": []}
    cur = "header"
    for ln in lines:
        inline = re.match(r"^([A-Za-z &]{3,30}):\s*(\S.*)$", ln.strip())
        if inline and heading_of(inline.group(1)) not in (None, "other"):
            cur = heading_of(inline.group(1))  # type: ignore[assignment]
            sections.setdefault(cur, []).append(inline.group(2))
            continue
        # "SKILLS  Python, SQL": an all-caps heading sharing its line with content (table layouts)
        caps = re.match(r"^([A-Z][A-Z &]{4,30}?)\s+(\S.*)$", ln.strip())
        if caps and heading_of(caps.group(1)) not in (None, "other") and not heading_of(ln.strip()):
            cur = heading_of(caps.group(1))  # type: ignore[assignment]
            sections.setdefault(cur, []).append(caps.group(2))
            continue
        h = heading_of(ln.strip())
        if h:
            cur = h if h != "other" else "other"
            sections.setdefault(cur, [])
            if cur == "other":  # keep multiple 'other' blocks from bleeding into real sections
                sections["other"] = sections.get("other", [])
            continue
        sections.setdefault(cur, []).append(ln)
    return sections


# --------------------------------------------------------------------------------------------
# Contact
# --------------------------------------------------------------------------------------------
EMAIL = re.compile(r"(?<![\w.+-])[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63})+")
PHONE = re.compile(r"(?<![\w/])(?:\+\s?\d{1,3}[\s-]?)?\(?\d[\d\s().-]{8,16}\d(?![\w/])")
LINKEDIN = re.compile(r"(?:https?://)?(?:[a-z]{2,3}\.)?linkedin\.com/(?:in|pub)/[\w\-%.]+/?", re.I)
GITHUB = re.compile(r"(?:https?://)?(?:www\.)?github\.com/[\w\-.]+/?(?![\w/])", re.I)
URL = re.compile(r"https?://[^\s,;|)>\]]+", re.I)

COUNTRIES = {"india": "IN", "usa": "US", "united states": "US", "u.s.a": "US", "uk": "GB", "united kingdom": "GB", "canada": "CA", "australia": "AU", "germany": "DE", "singapore": "SG", "uae": "AE"}
CITIES = {
    "hyderabad", "bengaluru", "bangalore", "chennai", "pune", "mumbai", "delhi", "new delhi", "noida", "gurgaon",
    "gurugram", "kolkata", "ahmedabad", "kochi", "coimbatore", "jaipur", "indore", "chandigarh", "remote",
    "london", "new york", "san francisco", "seattle", "toronto", "singapore", "dubai",
}
NAME_STOP = {
    "resume", "curriculum", "vitae", "cv", "profile", "contact", "address", "email", "phone", "mobile", "summary",
    "objective", "page", "career", "details", "personal", "linkedin", "github",
}


def _with_scheme(u: str) -> str:
    u = u.strip().rstrip("/.,;")
    return u if re.match(r"https?://", u, re.I) else "https://" + u


def looks_like_name(seg: str) -> bool:
    seg = seg.strip()
    if not seg or any(c.isdigit() for c in seg) or "@" in seg or "http" in seg.lower():
        return False
    toks = re.findall(r"[A-Za-z][A-Za-z.'’-]*", seg)
    if not (2 <= len(toks) <= 4) or len(" ".join(toks)) != len(re.sub(r"\s+", " ", seg)):
        return False
    return not any(t.lower().strip(".") in NAME_STOP for t in toks) and not TITLE_WORDS.search(seg)


def parse_header(lines: list[str], all_text: str, links: list[str], warnings: list[dict]) -> dict:
    head = [l.strip() for l in lines[:14] if l.strip()]
    blob = "\n".join(head)

    out = {"name": "", "email": "", "phone": "", "city": "", "region": "", "country": "", "linkedin": "", "github": "", "website": ""}

    # Name: first plausible line (or the part of it before a separator).
    for ln in head[:6]:
        for seg in re.split(r"\s+[|•·–—]\s+|\s{3,}", ln):
            if looks_like_name(seg):
                out["name"] = seg.title() if seg.isupper() else seg.strip()
                break
        if out["name"]:
            break
    if not out["name"]:
        warnings.append({"path": "basics.name", "reason": "Could not find your name"})

    m = EMAIL.search(blob) or EMAIL.search(all_text)
    out["email"] = m.group(0) if m else ""
    if not out["email"]:
        warnings.append({"path": "basics.email", "reason": "No email found"})

    out["phone"] = ""
    for cand in PHONE.finditer(blob):
        digits = re.sub(r"\D", "", cand.group(0))
        if 10 <= len(digits) <= 13 and not RANGE.search(cand.group(0)):
            out["phone"] = re.sub(r"\s+", " ", cand.group(0)).strip()
            break
    if not out["phone"]:
        warnings.append({"path": "basics.phone", "reason": "No phone number found"})

    haystack = blob + "\n" + "\n".join(links)
    m = LINKEDIN.search(haystack) or LINKEDIN.search(all_text)
    out["linkedin"] = _with_scheme(m.group(0)) if m else ""
    m = GITHUB.search(haystack) or GITHUB.search(all_text)
    out["github"] = _with_scheme(m.group(0)) if m else ""
    for m in URL.finditer(haystack):
        u = m.group(0).rstrip("/.")
        if not re.search(r"linkedin\.com|github\.com|mailto:", u, re.I):
            out["website"] = u
            break

    # Location: "City, State[, Country]" or a known city, from the header block only.
    for ln in head:
        for seg in re.split(r"\s*[|•·]\s*|\s+[-–—]\s+|\s{2,}", ln):
            seg = seg.strip()
            if not seg or "@" in seg or any(c.isdigit() for c in seg) or "http" in seg.lower():
                continue
            parts = [p.strip() for p in seg.split(",") if p.strip()]
            if 2 <= len(parts) <= 3 and all(re.fullmatch(r"[A-Za-z .]+", p) for p in parts) and not TITLE_WORDS.search(seg):
                out["city"] = parts[0]
                if parts[-1].lower() in COUNTRIES:
                    out["country"] = COUNTRIES[parts[-1].lower()]
                    if len(parts) == 3:
                        out["region"] = parts[1]
                else:
                    out["region"] = parts[1]
                break
            if seg.lower() in CITIES:
                out["city"] = seg
                break
        if out["city"]:
            break
    return out


# --------------------------------------------------------------------------------------------
# Experience
# --------------------------------------------------------------------------------------------
TITLE_WORDS = re.compile(
    r"\b(engineer|developer|manager|analyst|intern|internship|lead|architect|consultant|designer|scientist|director|"
    r"administrator|specialist|associate|officer|head|programmer|tester|qa|sde|trainee|executive|coordinator|"
    r"supervisor|technician|sre|devops|founder|researcher|professor|lecturer|teacher|assistant|vp|president|"
    r"owner|freelance|freelancer|apprentice|fellow)\b",
    re.I,
)
COMPANY_HINT = re.compile(r"\b(pvt|ltd|llc|inc|corp|corporation|technologies|technology|solutions|systems|labs|software|consulting|services|limited|gmbh|bank|group|infotech|studios)\b", re.I)
SEP = re.compile(r"\s{2,}|\s+at\s+|\s*@\s*|\s+\|\s+|\s+[–—-]\s+|,\s+", re.I)


def _is_bullet(s: str) -> bool:
    return s.startswith("- ")


def _short_header(s: str) -> bool:
    return 0 < len(s) <= 90 and not s.endswith(".") and not _is_bullet(s) and heading_of(s) is None


def _strip_location(s: str) -> str:
    parts = [p.strip() for p in re.split(r",|\s\|\s", s) if p.strip()]
    if len(parts) > 1 and parts[-1].lower() in CITIES | set(COUNTRIES):
        return ", ".join(parts[:-1]) if "," in s else parts[0]
    return s.strip(" ,|-–—")


def split_title_company(headers: list[str]) -> tuple[str, str, bool]:
    """-> (position, company, confident)."""
    hs = [h.strip(" ,|-–—") for h in headers if h.strip(" ,|-–—")]
    if not hs:
        return "", "", False
    if len(hs) == 1:
        h = hs[0]
        m = re.search(r"\s+at\s+|\s*@\s*", h, re.I)
        if m:
            return h[: m.start()].strip(), _strip_location(h[m.end():].strip()), True
        parts = SEP.split(h, maxsplit=1)
        if len(parts) == 2:
            a, b = parts[0].strip(), parts[1].strip()
            ta, tb = bool(TITLE_WORDS.search(a)), bool(TITLE_WORDS.search(b))
            if ta and not tb:
                return a, _strip_location(b), True
            if tb and not ta:
                return b, _strip_location(a), True
            if not ta and not tb and b.lower() in CITIES:
                return "", a, False
            return a, _strip_location(b), False
        return (h, "", False) if TITLE_WORDS.search(h) else ("", h, False)
    h1, h2 = _strip_location(hs[0]), _strip_location(hs[1])
    t1, t2 = bool(TITLE_WORDS.search(h1)), bool(TITLE_WORDS.search(h2))
    if t1 and not t2:
        return h1, h2, True
    if t2 and not t1:
        return h2, h1, True
    c1, c2 = bool(COMPANY_HINT.search(h1)), bool(COMPANY_HINT.search(h2))
    if c1 and not c2:
        return h2, h1, True
    if c2 and not c1:
        return h1, h2, True
    return h1, h2, False


@dataclass
class _Anchor:
    idx: int
    start: tuple[int, int]
    end: tuple[int, int] | None
    remainder: str


def parse_experience(lines: list[str], today: date, warnings: list[dict]) -> tuple[list[dict], list[tuple[int, int]]]:
    joined: list[str] = []
    for l in (x.strip() for x in lines):
        # a wrapped bullet: the continuation starts in lower case
        if joined and _is_bullet(joined[-1]) and l[:1].islower() and not RANGE.search(l):
            joined[-1] += " " + l
        else:
            joined.append(l)
    lines = joined
    anchors: list[_Anchor] = []
    for i, ln in enumerate(lines):
        if _is_bullet(ln):
            continue
        m = RANGE.search(ln)
        if not m:
            continue
        s = parse_date(m.group("s"))
        if s is None:
            continue
        e = parse_date(m.group("e"))
        anchors.append(_Anchor(i, s, e, (ln[: m.start()] + " " + ln[m.end():]).strip(" |,-–—()")))

    entries: list[dict] = []
    ranges: list[tuple[int, int]] = []
    consumed: set[int] = set()
    next_anchor_idx = [a.idx for a in anchors[1:]] + [len(lines) + 5]

    def complete(a: _Anchor) -> bool:
        """The date line already names both title and company, so neighbouring lines are not headers."""
        return split_title_company([a.remainder])[2]

    for k, a in enumerate(anchors):
        header_idx: list[int] = []
        headers: list[str] = []
        for j in (a.idx - 2, a.idx - 1):
            if not complete(a) and j >= 0 and j not in consumed and lines[j] and _short_header(lines[j]) and RANGE.search(lines[j]) is None:
                header_idx.append(j)
                headers.append(lines[j])
        if a.remainder:
            headers.append(a.remainder)
        consumed.update(header_idx)
        consumed.add(a.idx)
        last_header = a.idx
        pos0, comp0, _ = split_title_company(headers)
        if not (pos0 and comp0):
            j = a.idx + 1
            if j < len(lines) and j not in consumed and lines[j] and _short_header(lines[j]) and RANGE.search(lines[j]) is None:
                pos1, comp1, _ = split_title_company(headers + [lines[j]])
                if pos1 and comp1:
                    headers.append(lines[j])
                    consumed.add(j)
                    last_header = j
        body: list[str] = []
        stop = next_anchor_idx[k]
        # the next entry's own header lines (up to 2 non-bullet lines right before its anchor) are not our body
        j = last_header + 1
        while j < min(stop, len(lines)):
            if lines[j] and _short_header(lines[j]) and stop - j <= 2 and k + 1 < len(anchors) and not complete(anchors[k + 1]):
                break
            if lines[j]:
                body.append(re.sub(r"^- ", "", lines[j]))
            consumed.add(j)
            j += 1

        position, company, confident = split_title_company(headers)
        entry = {
            "name": company,
            "position": position,
            "startDate": fmt_date(a.start),
            "endDate": fmt_date(a.end),
            "summary": "\n".join(body)[:1500],
        }
        entries.append(entry)
        n = len(entries) - 1
        if not confident or not company or not position:
            warnings.append({"path": f"work.{n}", "reason": "Company/title split is a guess. Please check it"})
        ranges.append(_range_months(a.start, a.end, today))
    return entries, ranges


# --------------------------------------------------------------------------------------------
# Education
# --------------------------------------------------------------------------------------------
DEGREE = re.compile(
    r"(?<![\w])(b\.?\s?tech|b\.?\s?e\b\.?|b\.?\s?sc\.?|b\.?\s?com\.?|b\.?\s?ca|b\.?\s?ba|b\.?\s?a\b\.?|m\.?\s?tech|m\.?\s?e\b\.?|m\.?\s?sc\.?|m\.?\s?com\.?|m\.?\s?ca|m\.?\s?ba|m\.?\s?s\b\.?|ph\.?\s?d|"
    r"bachelors?(?:\s+of\s+[a-z]+(?:\s+(?!in\b|from\b|at\b)[a-z]+){0,3})?|masters?(?:\s+of\s+[a-z]+(?:\s+(?!in\b|from\b|at\b)[a-z]+){0,3})?|diploma(?:\s+in)?|intermediate|higher secondary|hsc|ssc|secondary school|class\s+(?:x|xii|10|12))(?![\w])",
    re.I,
)
INSTITUTION = re.compile(
    r"\b(university|institute|college|school|iit|nit|iiit|bits|academy|vidyalaya|polytechnic|jntu|jntuh|vit|srm|manipal|amity|osmania|anna)\b",
    re.I,
)
SCORE = re.compile(r"(?:cgpa|gpa|percentage|percent|marks|aggregate)\s*[:\-]?\s*(\d+(?:\.\d+)?\s*%?(?:\s*/\s*\d+(?:\.\d+)?)?)", re.I)
PCT = re.compile(r"(?<![\w.])(\d{2}(?:\.\d+)?)\s*%")
YEAR = re.compile(r"(?<!\d)((?:19|20)\d{2})(?!\d)")


def parse_education(lines: list[str], warnings: list[dict]) -> list[dict]:
    entries: list[dict] = []
    cur: dict | None = None

    def push() -> None:
        nonlocal cur
        if cur and (cur["institution"] or cur["studyType"]):
            entries.append(cur)
        cur = None

    def new() -> dict:
        return {"institution": "", "area": "", "studyType": "", "endDate": "", "score": "", "_text": ""}

    for raw in lines:
        s = raw.strip().lstrip("- ").strip()
        if not s:
            continue
        has_inst = bool(INSTITUTION.search(s))
        has_deg = bool(DEGREE.search(s))
        if not (has_inst or has_deg or cur):
            continue
        if cur is not None:
            if has_inst and cur["institution"] and not has_deg:
                push()
            elif has_deg and cur["studyType"]:
                push()
        if cur is None:
            cur = new()
        cur["_text"] += " " + s

        sc = SCORE.search(s) or None
        if sc and not cur["score"]:
            cur["score"] = sc.group(1).strip()
        elif not cur["score"]:
            pm = PCT.search(s)
            if pm:
                cur["score"] = pm.group(1) + "%"

        segs = [x.strip() for x in re.split(r"\s*[|•·]\s*|\s+[–—-]\s+|,\s+|\s{2,}", s) if x.strip()]
        after_degree = False
        for seg in segs:
            core = RANGE.sub("", seg)
            core = SCORE.sub("", core)
            core = YEAR.sub("", core).strip(" ,()-–—:")
            if not core:
                continue
            d = DEGREE.search(core)
            if d and not cur["studyType"] and not (INSTITUTION.search(core) and not core.lower().startswith(d.group(0).lower())):
                cur["studyType"] = d.group(0).strip()
                rest = (core[d.end():]).strip(" ,-–—")
                m = re.match(r"(?:in|of)\s+(.+)", rest, re.I)
                if m and not INSTITUTION.search(m.group(1)):
                    cur["area"] = m.group(1).strip(" ()")
                elif rest.startswith("(") and rest.endswith(")"):
                    cur["area"] = rest.strip("()")
                elif rest and re.fullmatch(r"[A-Za-z&,. /]+", rest) and not INSTITUTION.search(rest) and len(rest) < 60:
                    cur["area"] = rest
                after_degree = not cur["area"]
                continue
            if INSTITUTION.search(core) and not cur["institution"]:
                cur["institution"] = core
                after_degree = False
                continue
            if after_degree and not cur["area"] and not INSTITUTION.search(core) and re.fullmatch(r"[A-Za-z&,. /]+", core) and len(core) < 60:
                cur["area"] = core
            after_degree = False
        years = YEAR.findall(cur["_text"])
        if years:
            cur["endDate"] = max(years)
    push()
    for n, e in enumerate(entries):
        e.pop("_text", None)
        if not e["institution"] or not e["studyType"]:
            warnings.append({"path": f"education.{n}", "reason": "Education entry is incomplete. Please check it"})
    return entries


# --------------------------------------------------------------------------------------------
# Skills
# --------------------------------------------------------------------------------------------
def parse_skills(lines: list[str]) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for raw in lines:
        s = raw.strip().lstrip("- ").strip()
        if not s:
            continue
        m = re.match(r"^([A-Za-z &/+#.]{2,32}):\s*(.+)$", s)
        if m and len(m.group(1).split()) <= 4:
            s = m.group(2)
        for tok in re.split(r"[,;|•·]|\s{2,}|\s/\s", s):
            tok = tok.strip(" .-–—()")
            if not tok or len(tok) > 40 or len(tok.split()) > 4:
                continue
            key = tok.lower()
            if key not in seen:
                seen.add(key)
                out.append(tok)
    return out


# --------------------------------------------------------------------------------------------
# Entry point
# --------------------------------------------------------------------------------------------
def parse_resume(text: str, links: list[str] | None = None, today: date | None = None) -> dict:
    today = today or date.today()
    links = links or []
    warnings: list[dict] = []
    # No real resume line is this long; the caps keep malformed files from stalling the regexes.
    lines = [l[:1000] for l in text.split("\n")[:3000]]
    text = "\n".join(lines)
    sections = split_sections(lines)

    hdr = parse_header(sections.get("header", []), text, links, warnings)

    work, ranges = ([], [])
    if "experience" in sections:
        work, ranges = parse_experience(sections["experience"], today, warnings)
    else:
        warnings.append({"path": "work", "reason": "No Experience section found"})
    education = parse_education(sections.get("education", []), warnings) if "education" in sections else []
    if "education" not in sections:
        warnings.append({"path": "education", "reason": "No Education section found"})
    skills = parse_skills(sections.get("skills", [])) if "skills" in sections else []
    if not skills:
        warnings.append({"path": "skills", "reason": "No Skills section found"})

    summary = " ".join(l.strip() for l in sections.get("summary", []) if l.strip())[:800]

    years = total_years(ranges)
    years_str = ""
    if ranges:
        years_str = f"{years:g}"
        warnings.append({"path": "extensions.yearsExperience", "reason": "Estimated from your job dates. Adjust if needed"})

    profile = {
        "basics": {
            "name": hdr["name"],
            "email": hdr["email"],
            "phone": hdr["phone"],
            "summary": summary,
            "location": {"city": hdr["city"], "region": hdr["region"], "countryCode": hdr["country"], "postalCode": "", "address": ""},
            "profiles": [
                {"network": n, "url": u} for n, u in (("LinkedIn", hdr["linkedin"]), ("GitHub", hdr["github"])) if u
            ],
        },
        "work": work or [{"name": "", "position": "", "startDate": "", "endDate": "", "summary": ""}],
        "education": education,
        "skills": [{"name": s} for s in skills],
        "extensions": {
            "yearsExperience": years_str,
            "linkedin": hdr["linkedin"],
            "github": hdr["github"],
            "website": hdr["website"],
            "portfolio": hdr["website"],
        },
    }
    if hdr["city"] and not hdr["region"] and not hdr["country"]:
        warnings.append({"path": "basics.location", "reason": "Only the city was found. Add state/country if forms ask"})
    return {"profile": profile, "warnings": warnings}
