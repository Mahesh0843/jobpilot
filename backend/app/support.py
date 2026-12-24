"""Is every statement in a draft backed by ONE fact, not by pieces of several?

Checking words against all cited facts together lets true pieces form a false claim: "6 years" + "Docker" becomes
"6 years of Docker", and work done at one employer moves to another. Here each clause must be covered by a single unit:
one job (its header and cited bullets), the skills list, one school, one saved answer, the summary, or the years total.
A clause with numbers must be covered by a single bullet, with the numbers in the same order.
Deliberately strict: a true sentence in very different words is rejected and left to the user.
"""
from __future__ import annotations

import re

from .facts import Fact

# Words that carry no checkable claim of their own.
_PLAIN = set(
    """a about above across after all also am an and any are as at be because been before being both but by can could current currently
    day did do does doing done during each every example for from further had has have having he help helped helping here how i i'm i've i'd i'll if in
    include included including into is it its job just kind like made make making many may me more most much my myself of on one or other our out over own part
    per previous previously project projects proud recent recently role same several she should skill skills so some such than that the their them then there these they this
    those through to too under up use used uses using very was way we well were what when where which while who will with within work worked working works would
    you your yes experience experienced know knows knowledge familiar involved responsible responsibilities career professional professionally background gained
    time spent today still most mostly mainly key main able ability good relevant employer company position""".split()
)
_IRREGULAR = {"built": "build", "wrote": "write", "written": "write", "ran": "run", "led": "lead", "taught": "teach", "made": "make", "sent": "send", "grew": "grow", "studied": "study"}
_SAME = {w: "build" for w in ("build", "develop", "creat", "writ", "implement")} | {w: "cut" for w in ("cut", "reduc", "low", "decreas")}
_FUTURE = re.compile(r"\b(i would|i'd|i am (?:interested|keen|looking)|i'm (?:interested|keen|looking)|i look forward|i hope to|i want to)\b", re.I)
_NEGATIVE = re.compile(r"\b(?:no|not|never|without|cannot|nor|lack|lacks|lacking)\b|n['’]t\b", re.I)
_SPLIT = re.compile(r";|:|\s[-–—]\s|,\s*(?!\w+ing\b|which\b|that\b|who\b)|\band\b", re.I)
_WORD = re.compile(r"[A-Za-z0-9.][A-Za-z0-9.+#']*")
_SUFFIX = ("ations", "ation", "ings", "ing", "ied", "ies", "ers", "er", "ed", "es", "s", "e")


def stem(word: str) -> str:
    w = _IRREGULAR.get(word, word)
    if not w.isalpha():
        return w
    while True:
        cut = next((w[: -len(s)] for s in _SUFFIX if w.endswith(s) and len(w) - len(s) >= 3), w)
        if cut == w:
            return _SAME.get(w, w)
        w = cut


def _words(text: str) -> list[str]:
    return [t.strip(".'").lower() for t in _WORD.findall(text.replace("’", "'")) if t.strip(".'")]


def _stems(text: str) -> set[str]:
    return {stem(w) for w in _words(text)}


def _claims(text: str, plain: set[str] = _PLAIN) -> set[str]:
    return {stem(w) for w in _words(text) if w not in plain and not re.fullmatch(r"[\d.]+", w)}


def _numbers(text: str) -> list[str]:
    return [n.replace(",", "") for n in re.findall(r"\d[\d,]*(?:\.\d+)?", text)]


def _in_order(need: list[str], have: list[str]) -> bool:
    it = iter(have)
    return all(n in it for n in need)


def _group(fact_id: str) -> str:
    p = fact_id.split(".")
    return ".".join(p[:2]) if p[0] in ("work", "education", "savedAnswers") else "skills" if p[0] == "skills" else fact_id


def _employers(facts: list[Fact]) -> dict[str, set[str]]:
    """Name to look for -> the jobs it stands for (two jobs at one employer share a name)."""
    out: dict[str, set[str]] = {}
    for f in facts:
        if not re.fullmatch(r"work\.\d+", f.id) or " at " not in f.text:
            continue
        name = re.sub(r" from \S+ to \S+$", "", f.text.rsplit(" at ", 1)[1])
        short = re.sub(r"(?i)[\s,]+(pvt|private|ltd|limited|inc|llc|llp|corp|corporation|gmbh|technologies|technology|solutions|systems|tech|labs|software|group|services)\b\.?", "", name).strip()
        for n in {name, short}:
            if len(n) >= 2:
                out.setdefault(n.lower(), set()).add(f.id)
    return out


def unsupported(answer: str, citations: list[str], facts: list[Fact]) -> list[str]:
    """Problems found, in plain words the model can act on. Empty means every clause has a single source."""
    by_id = {f.id: f for f in facts}
    cited = [by_id[c] for c in dict.fromkeys(citations) if c in by_id]
    groups: dict[str, list[Fact]] = {}
    for f in cited:
        groups.setdefault(_group(f.id), []).append(f)
    header = {g: by_id[g].text if g.startswith("work.") and g in by_id else "" for g in groups}
    names = _employers(facts)
    issues: list[str] = []
    place: set[str] | None = None  # the employer being talked about carries over to the next sentence

    for sentence in re.split(r"(?<=[.!?])\s+|\n+", answer.strip()):
        if not sentence.strip():
            continue
        if _NEGATIVE.search(sentence):
            issues.append(f"a negative statement cannot be verified: '{sentence.strip()[:80]}'")
            continue
        if _FUTURE.search(sentence) and not _numbers(sentence):
            continue  # intentions, not claims; names, tools and claim words in it are still checked by the caller
        low = sentence.lower()
        found = [n for n in names if re.search(rf"(?<!\w){re.escape(n)}(?!\w)", low)]
        jobs = set().union(*(names[n] for n in found)) if found else None
        if found and len({frozenset(names[n]) for n in found}) > 1:
            issues.append("one sentence mixes two employers; write one sentence for each")
            continue
        if jobs:
            place = jobs
        for clause in _SPLIT.split(sentence):
            need, nums = _claims(clause), _numbers(clause)
            if not need and not nums:
                continue
            ok = False
            for g, fs in groups.items():
                if jobs and g not in jobs or (not jobs and place and g.startswith("work.") and g not in place):
                    continue
                sources = [f.text for f in fs] if nums else [" ".join(f.text for f in fs)]
                if any(need <= _stems(s + " " + header[g]) and _in_order(nums, _numbers(s)) for s in sources):
                    ok = True
                    break
            if not ok:
                issues.append(f"no single cited fact says this: '{clause.strip()[:80]}'")
    return issues


_ASK = _PLAIN | set("hands programming coding language languages framework frameworks tool tools technology technologies development developing database databases cloud library libraries either".split())


def question_gaps(question: str, citations: list[str], facts: list[Fact]) -> list[str]:
    """What a yes/no question asks for that no single cited fact proves."""
    if _NEGATIVE.search(question):
        return ["the question is phrased negatively, so answer it yourself"]
    if re.search(r"(?<![A-Za-z])\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten)\b", question, re.I):
        return ["the question asks for an amount, so answer it yourself"]
    by_id = {f.id: f for f in facts}
    groups: dict[str, str] = {}
    for c in citations:
        if c in by_id:
            groups[_group(c)] = groups.get(_group(c), "") + " " + by_id[c].text
    need = _claims(question, _ASK)
    if any(need <= _stems(t) for t in groups.values()):
        return []
    return ["no single cited fact covers everything the question asks: " + ", ".join(sorted(need))]
