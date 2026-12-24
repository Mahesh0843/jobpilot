"""Filters and match score. Plain code, no AI: the same input always gives the same score, with the reasons spelled out."""
from __future__ import annotations

import re

from .verify import TECH

# Everyday words that are also technologies: only count them when written like a name ("REST", "Go"), not "the rest", "go".
_AMBIGUOUS = {"rest": "REST", "excel": "Excel", "express": "Express", "swift": "Swift", "spark": "Spark", "oracle": "Oracle", "helm": "Helm", "flask": "Flask", "rag": "RAG", "react": "React", "spring": "Spring", "node": "Node", "lambda": "Lambda", "ruby": "Ruby", "rust": "Rust", "sap": "SAP", "agile": "Agile", "express.js": "Express.js", "go": "Go", "sre": "SRE", "llm": "LLM"}
_ALIAS = {"golang": "go", "k8s": "kubernetes", "postgres": "postgresql", "nodejs": "node.js", "node": "node.js", "springboot": "spring boot", "dotnet": ".net", "next.js": "nextjs", "bangalore": "bengaluru", "gurgaon": "gurugram", "llms": "llm"}
_SOFT = {"agile", "scrum", "excel", "jira"}  # rarely what makes someone fit


def _alt(words: list[str]) -> str:
    return "|".join(re.escape(w) for w in sorted(words, key=len, reverse=True))


_TERMS = re.compile(rf"(?<![\w.+#])(?:(?i:{_alt([t for t in TECH if t not in _AMBIGUOUS] + ['git', 'html', 'css', 'llms'])})|{_alt(list(_AMBIGUOUS.values()))})(?![\w+#]|\.\w)")


def canon(term: str) -> str:
    t = re.sub(r"\s+", " ", term.strip().lower())
    return _ALIAS.get(t, t)


def job_terms(text: str) -> list[str]:
    found = {canon(m.group(0)) for m in _TERMS.finditer(text)}
    # "We go to market": Go is the language only next to other clear signs
    if "go" in found and not re.search(r"(?i)\bgolang\b|\bGo\b\s*(?:,|/|\)|or\b|and\b|lang|developer|engineer|services?)|(?:,|/|\(|\bin|\bor|\band)\s*Go\b(?!\s+to)", text):
        found.discard("go")
    if "spring boot" in found:
        found.add("spring")
    return sorted(found)


_YEARS = re.compile(r"(\d{1,2})\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*(\d{1,2})\s*\+?\s*)?(?:years?|yrs?)\b(?![^.\n]{0,20}\bago\b)", re.I)


def years_required(text: str) -> int | None:
    """The smallest number of years asked for in lines about experience, or None."""
    hits = []
    for line in re.split(r"[\n.;]", text):
        if re.search(r"experience|exp\b", line, re.I):
            hits += [int(m.group(1)) for m in _YEARS.finditer(line) if 0 < int(m.group(1)) <= 25]
    return min(hits) if hits else None


_COUNTRY = {
    "india": ["india", "bengaluru", "hyderabad", "chennai", "pune", "mumbai", "delhi", "noida", "gurugram", "kolkata", "ahmedabad", "kochi", "jaipur"],
    "united states": ["united states", "usa", "us", "u.s.", "san francisco", "new york", "seattle", "austin", "boston", "chicago"],
    "united kingdom": ["united kingdom", "uk", "london", "england"],
}
_CODE = {"IN": "india", "US": "united states", "GB": "united kingdom"}
_WORLD = re.compile(r"\b(worldwide|anywhere|global)\b", re.I)


def _place(s: str) -> str:
    return re.sub(r"[a-z]+", lambda m: _ALIAS.get(m.group(0), m.group(0)), s.lower())


def _has(text: str, word: str) -> bool:
    return re.search(rf"(?<!\w){re.escape(word)}(?!\w)", text) is not None


def location_ok(job: dict, wanted: list[str], remote_ok: bool) -> bool:
    """'Remote, Netherlands' is not a match for India: remote jobs still have to allow your location."""
    places = [_place(w) for w in wanted if w.strip()]
    if not places:
        return True
    country = job.get("country") or ""
    loc = _place(f"{job.get('location') or ''}; {_CODE.get(country, country)}")
    for w in places:
        if any(_has(loc, x) for x in _COUNTRY.get(w, [w])):
            return True
    bare = re.sub(r"[^a-z]+", " ", loc.replace("remote", "")).strip()
    if remote_ok and job.get("remote"):
        return not bare or bool(_WORLD.search(loc)) or ("india" in places and _has(loc, "apac"))
    return False


def filter_reason(job: dict, f: dict) -> str | None:
    """Why this job is hidden, or None if it passes. Unknown facts never hide a job."""
    title, company = job["title"].lower(), job["company"].lower()
    if any(x.strip() and x.strip().lower() in company for x in f.get("excluded_companies") or []):
        return "Company is on your excluded list"
    roles = [r.strip().lower() for r in f.get("roles") or [] if r.strip()]
    if roles and not any(all(_has(title, w) for w in r.split()) for r in roles):
        return "Title does not match your roles"
    if not location_ok(job, f.get("locations") or [], bool(f.get("remote", True))):
        return f"Location: {job.get('location') or 'not listed'}"
    text = f"{title}\n{job.get('description', '').lower()}"
    for w in f.get("exclude_keywords") or []:
        if w.strip() and _has(text, w.strip().lower()):
            return f"Contains '{w.strip()}'"
    need = [w.strip() for w in f.get("include_keywords") or [] if w.strip()]
    if need and not any(_has(text, w.lower()) for w in need):
        return "Has none of your keywords"
    low, cur = f.get("salary_min"), (f.get("currency") or "").upper()
    if low and cur and job.get("currency") == cur and job.get("salary_max") and job["salary_max"] < low:
        return "Salary is below your minimum"
    return None


_NOISE = {"senior", "sr", "junior", "jr", "staff", "principal", "lead", "ii", "iii", "i", "the", "of", "and", "a", "engineer", "developer"}


def _title_fit(title: str, roles: list[str]) -> tuple[float, str]:
    t = set(re.findall(r"[a-z+#.]+", title.lower()))
    best, name = 0.0, ""
    for r in roles:
        w = set(re.findall(r"[a-z+#.]+", r.lower()))
        if not w:
            continue
        # distinctive words count double: "backend" says more than "engineer"
        weight = lambda ws: sum(1 if x in _NOISE else 2 for x in ws)
        s = weight(w & t) / weight(w)
        if s > best:
            best, name = s, r
    return best, name


def score(job: dict, profile: dict, f: dict) -> dict:
    """0-100. Parts the job ad says nothing about are left out of the total instead of being guessed."""
    skills = {canon(s["name"]): s["name"] for s in profile.get("skills") or [] if isinstance(s, dict) and s.get("name")}
    proven = "\n".join(str(w.get("summary") or "") for w in profile.get("work") or [] if isinstance(w, dict))
    mine = set(skills) | set(job_terms(proven))
    if "spring boot" in mine:
        mine.add("spring")
    terms = [t for t in job.get("terms") or [] if t not in _SOFT and not _has(job["company"].lower(), t)]
    have, missing = [t for t in terms if t in mine], [t for t in terms if t not in mine]
    parts: list[tuple[float, float]] = []
    reasons: list[str] = []
    if len(terms) >= 2:
        # eight or more shared skills is a full match: long ads list far more than anyone needs
        parts.append((55, min(1.0, len(have) / min(len(terms), 8))))
        reasons.append(f"Skills: you have {len(have)} of the {len(terms)} named in the ad")
    else:
        reasons.append("The ad names too few skills to compare")

    work = [w for w in profile.get("work") or [] if isinstance(w, dict)]
    roles = [r for r in (f.get("roles") or []) if r.strip()] or [str(w.get("position")) for w in work[:1] if w.get("position")]
    if roles:
        s, name = _title_fit(job["title"], roles)
        parts.append((30, s))
        reasons.append(f"Title: close to '{name}'" if s >= 0.6 else (f"Title: partly like '{name}'" if s else "Title: unlike your roles"))

    need = years_required(job.get("description", ""))
    try:
        years = float((profile.get("extensions") or {}).get("yearsExperience") or "")
    except ValueError:
        years = None
    if need and years is not None:
        parts.append((15, 1.0 if years >= need else max(0.0, 1 - (need - years) / 4)))
        reasons.append(f"Experience: asks for {need}+ years, you have {years:g}")
    elif need:
        reasons.append(f"Experience: asks for {need}+ years")

    if not job.get("salary_max"):
        reasons.append("Salary not listed")
    total = sum(w for w, _ in parts)
    # With little evidence the score is held down, so an empty ad can never rank first.
    value = round(100 * sum(w * s for w, s in parts) / max(total, 60)) if parts else 0
    return {"score": value, "reasons": reasons, "matched": have, "missing": missing}


def rank(jobs: list[dict], profile: dict, f: dict, limit: int = 100) -> dict:
    hidden: dict[str, int] = {}
    kept = []
    for j in jobs:
        why = filter_reason(j, f)
        if why:
            key = "Location" if why.startswith("Location") else "Unwanted keyword" if why.startswith("Contains") else why
            hidden[key] = hidden.get(key, 0) + 1
            continue
        public = {k: j.get(k) for k in ("id", "ats", "company", "title", "location", "remote", "url", "apply_url", "posted_at", "first_seen", "salary_min", "salary_max", "currency")}
        kept.append({**public, **score(j, profile, f)})
    kept.sort(key=lambda j: (-j["score"], j["title"], j["id"]))
    return {"jobs": kept[:limit], "matching": len(kept), "total": len(jobs), "hidden": hidden}
