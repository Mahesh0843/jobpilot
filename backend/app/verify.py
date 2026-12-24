"""Code-level verification of a drafted answer. Nothing here calls an LLM.

An answer passes only if everything checkable in it is backed by the facts it cites:
 - cited fact ids exist (and at least one is cited)
 - every number appears in the cited facts
 - every capitalised name / tool appears in the cited facts, the job ad's company/title, or the question
 - every known technology term appears in the cited facts
 - every statement is covered by ONE fact (see support.py), so true pieces cannot be combined into a false claim
 - length limits hold
Yes/No questions: only an affirmative answer backed by facts is ever allowed. "No" is never auto-answered,
because missing evidence in a profile is not proof that you lack the experience.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from .facts import Fact
from .support import question_gaps, unsupported

# Technology / skill vocabulary. If the answer mentions one of these, a cited fact must mention it too.
TECH = {
    "java", "python", "javascript", "typescript", "golang", "rust", "kotlin", "scala", "ruby", "php", "swift",
    "c++", "c#", ".net", "dotnet", "sql", "nosql", "mysql", "postgres", "postgresql", "mongodb", "redis", "cassandra",
    "oracle", "dynamodb", "elasticsearch", "kafka", "rabbitmq", "spark", "hadoop", "airflow", "snowflake", "bigquery",
    "spring", "spring boot", "springboot", "hibernate", "django", "flask", "fastapi", "express", "node", "node.js",
    "nodejs", "react", "angular", "vue", "nextjs", "next.js", "redux", "graphql", "grpc", "rest", "microservices",
    "docker", "kubernetes", "k8s", "helm", "terraform", "ansible", "jenkins", "gitlab", "github actions", "ci/cd",
    "aws", "azure", "gcp", "lambda", "ec2", "s3", "eks", "linux", "bash", "nginx", "prometheus", "grafana", "datadog",
    "tensorflow", "pytorch", "scikit-learn", "pandas", "numpy", "langchain", "langgraph", "llm", "rag", "openai",
    "tableau", "power bi", "excel", "salesforce", "sap", "jira", "figma", "selenium", "junit", "pytest", "agile", "scrum",
    "machine learning", "deep learning", "nlp", "devops", "sre", "blockchain", "android", "ios", "flutter",
}

NUM_WORDS = {
    "one": "1", "two": "2", "three": "3", "four": "4", "five": "5", "six": "6", "seven": "7", "eight": "8",
    "nine": "9", "ten": "10", "eleven": "11", "twelve": "12", "fifteen": "15", "twenty": "20", "thirty": "30",
}
BIG_NUMBER_WORDS = ("hundred", "thousand", "million", "billion", "lakh", "crore", "dozen")
COUNTED = r"(?:years?|months?|projects?|engineers?|developers?|people|members|teams?|clients?|customers?|users?|systems?|services?|applications?|apps?)"

# Capitalised words that are fine without evidence.
SAFE_CAPS = {
    "i", "i'm", "i've", "i'd", "i'll", "my", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
    "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
    "yes", "no", "thanks", "thank", "hello", "hi", "dear", "regards", "sincerely", "english", "hindi",
}

_word = re.compile(r"[A-Za-z0-9][A-Za-z0-9.+#'/&-]*")


def _tokens(text: str) -> list[str]:
    return [t.strip(".,'-/&") .lower() for t in _word.findall(text)]


def vocab(text: str) -> set[str]:
    out: set[str] = set()
    for t in _tokens(text):
        if t:
            out.add(t)
            if "." in t:
                out.add(t.replace(".", ""))
    return out


def _has_term(text_lower: str, term: str) -> bool:
    return re.search(r"(?<![\w.+#])" + re.escape(term) + r"(?![\w+#]|\.\w)", text_lower) is not None


def numbers_in(text: str) -> set[str]:
    out = {n.replace(",", "") for n in re.findall(r"\d[\d,]*(?:\.\d+)?", text)}
    low = text.lower()
    for w, d in NUM_WORDS.items():
        if re.search(rf"\b{w}\b[\s-]+{COUNTED}\b|\b{w}\b\s*(?:\+|x\b)", low):
            out.add(d)
    for w in BIG_NUMBER_WORDS:
        if re.search(rf"\b{w}\b", low):
            out.add(w)
    return out


def _sentence_initial_positions(text: str) -> set[int]:
    pos = {0}
    for m in re.finditer(r"[.!?\n]\s+|\n", text):
        pos.add(m.end())
    return pos


def capitalised_entities(text: str) -> set[str]:
    """Words containing a capital letter that are not simply the first word of a sentence."""
    starts = _sentence_initial_positions(text)
    out: set[str] = set()
    for m in re.finditer(r"[A-Za-z0-9][A-Za-z0-9.+#&'/-]*", text):
        raw = m.group(0)
        if raw[0].isdigit() or not any(c.isupper() for c in raw):
            continue  # numbers are checked separately; all-lowercase words are checked via TECH / CLAIM_WORDS
        w = raw.strip(".,'-&/")
        if not w or w.lower() in SAFE_CAPS:
            continue
        if m.start() in starts and w.lower() not in TECH:
            continue
        out.add(w.lower())
    return out


# Claims that need explicit support in the cited facts. A word here may only appear in an answer if a cited fact has it too.
CLAIM_WORDS = {
    "certified", "certification", "certifications", "certificate", "licensed", "license", "phd", "doctorate", "doctoral",
    "mba", "award", "awarded", "patent", "patents", "published", "publication", "publications", "promoted", "promotion",
    "founded", "cofounded", "co-founded", "led", "managed", "mentored", "supervised", "headed", "directed", "architected",
    "owned", "ceo", "cto", "vp", "director", "head", "manager", "lead", "leading", "managing", "mentoring", "leadership",
    "designed", "expert", "expertise", "extensive", "deep", "advanced", "proficient", "proficiency", "mastery", "seasoned",
    "fluent", "strong", "exceptional", "successfully", "significantly",
}


@dataclass
class Check:
    ok: bool
    issues: list[str] = field(default_factory=list)


def cited_text(citations: list[str], by_id: dict[str, Fact]) -> str:
    return "\n".join(by_id[c].text for c in citations if c in by_id)


def verify_free_text(
    answer: str,
    citations: list[str],
    facts: list[Fact],
    *,
    company: str = "",
    title: str = "",
    question: str = "",
    max_chars: int | None = None,
) -> Check:
    issues: list[str] = []
    by_id = {f.id: f for f in facts}
    answer = (answer or "").strip()

    if not answer:
        return Check(False, ["empty answer"])
    limit = min(max_chars, 3000) if max_chars else 1500
    if len(answer) > limit:
        issues.append(f"answer is {len(answer)} characters, the limit is {limit}")
    if not citations:
        issues.append("no facts were cited")
    unknown = [c for c in citations if c not in by_id]
    if unknown:
        issues.append("cited unknown fact ids: " + ", ".join(unknown[:5]))
    ctext = cited_text([c for c in citations if c in by_id], by_id)
    cvocab = vocab(ctext)
    clow = ctext.lower()

    for n in sorted(numbers_in(answer) - numbers_in(ctext)):
        issues.append(f"the number '{n}' is not in the cited facts")

    allowed = cvocab | vocab(company) | vocab(title)  # NOT the question: echoing a question is not evidence
    for e in sorted(capitalised_entities(answer)):
        if e not in allowed and e.replace(".", "") not in allowed:
            issues.append(f"'{e}' is not in the cited facts")

    # The company you are applying to may be NAMED, but you may not claim to have worked there unless a cited fact says so.
    if company.strip() and not vocab(company) <= cvocab:
        past = rf"\b(?:worked|working|employed|interned|served|experience|employee|colleague)\b(?:\s+\w+){{0,3}}\s+(?:at|for|with|in)\s+{re.escape(company.strip())}"
        if re.search(past, answer, re.I):
            issues.append(f"it claims past work at '{company.strip()}', which is not in the cited facts")

    for w in sorted(vocab(answer) & CLAIM_WORDS):
        if w not in cvocab:
            issues.append(f"the claim '{w}' is not in the cited facts")

    low = answer.lower()
    for term in sorted(TECH):
        if _has_term(low, term) and not _has_term(clow, term):
            # a longer term (e.g. "spring boot") covers its parts; "node" is covered by "node.js"
            if any(t != term and term in t and _has_term(clow, t) for t in TECH):
                continue
            issues.append(f"'{term}' is not in the cited facts")
    issues += unsupported(answer, citations, facts)
    # de-duplicate while keeping order
    seen: set[str] = set()
    uniq = [i for i in issues if not (i in seen or seen.add(i))]
    return Check(not uniq, uniq)


_YES = re.compile(r"^\s*(yes|y|true)\b", re.I)


def pick_yes_option(options: list[str]) -> str | None:
    hits = [o for o in options if _YES.match(o)]
    return hits[0] if len(hits) == 1 else None


def verify_yes_no(
    answer: str,
    citations: list[str],
    facts: list[Fact],
    options: list[str],
    *,
    question: str,
) -> Check:
    """Allow only 'Yes', and only when the cited facts cover every technology/name the question asks about."""
    issues: list[str] = []
    by_id = {f.id: f for f in facts}
    yes = pick_yes_option(options)
    if not yes:
        return Check(False, ["could not identify a single 'Yes' option"])
    if not _YES.match(answer or ""):
        return Check(False, ["only 'Yes' can be answered automatically; 'No' or anything else must be answered by you"])
    if not citations or any(c not in by_id for c in citations):
        return Check(False, ["'Yes' needs at least one real cited fact"])
    ctext = cited_text(citations, by_id)
    clow, cvocab = ctext.lower(), vocab(ctext)
    qlow = question.lower()
    asked = [t for t in sorted(TECH) if _has_term(qlow, t)]
    asked = [t for t in asked if not any(t != o and t in o and o in asked for o in TECH)]  # keep the longest terms
    if not asked and not capitalised_entities(question):
        issues.append("cannot tell what this question asks about, so 'Yes' cannot be verified")
    for t in asked:
        if not _has_term(clow, t):
            issues.append(f"'{t}' is not in the cited facts")
    for e in sorted(capitalised_entities(question)):
        if e not in cvocab and e not in TECH and e.replace(".", "") not in cvocab:
            issues.append(f"'{e}' is not in the cited facts")
    issues += question_gaps(question, citations, facts)
    return Check(not issues, issues)
