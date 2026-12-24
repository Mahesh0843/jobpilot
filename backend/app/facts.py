"""Turn a profile into a list of citable facts. This list is the ONLY knowledge the answer model gets.

Deliberately excluded (never shown to any LLM): email, phone, street address, postal code, compensation,
notice period, work authorization, sponsorship, relocation, and diversity/EEO answers. Those are filled
by deterministic rules in the extension or left to the user.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Fact:
    id: str
    text: str


def _s(v: object) -> str:
    return v.strip() if isinstance(v, str) else ""


def build_facts(profile: dict) -> list[Fact]:
    facts: list[Fact] = []
    basics = profile.get("basics") or {}
    ext = profile.get("extensions") or {}

    if _s(basics.get("summary")):
        facts.append(Fact("basics.summary", _s(basics["summary"])[:600]))

    loc = basics.get("location") or {}
    place = ", ".join(x for x in (_s(loc.get("city")), _s(loc.get("region"))) if x)
    if place:
        facts.append(Fact("basics.location", f"Based in {place}"))

    for i, w in enumerate(profile.get("work") or []):
        if not isinstance(w, dict):
            continue
        company, position = _s(w.get("name")), _s(w.get("position"))
        if not (company or position):
            continue
        start, end = _s(w.get("startDate")), _s(w.get("endDate"))
        when = f" from {start} to {end or 'present'}" if start else ""
        role = f"{position} at {company}" if position and company else (position or company)
        facts.append(Fact(f"work.{i}", f"Worked as {role}{when}"))
        for j, line in enumerate(_s(w.get("summary")).split("\n")):
            if line.strip():
                facts.append(Fact(f"work.{i}.h{j}", line.strip()[:400]))

    for i, e in enumerate(profile.get("education") or []):
        if not isinstance(e, dict):
            continue
        parts = [x for x in (_s(e.get("studyType")), _s(e.get("area"))) if x]
        deg = " in ".join(parts)
        inst, year = _s(e.get("institution")), _s(e.get("endDate"))
        if deg or inst:
            facts.append(Fact(f"education.{i}", f"Studied {deg or 'at'} {('at ' + inst) if inst and deg else inst}".strip() + (f", completed {year}" if year else "")))

    for s in profile.get("skills") or []:
        name = _s(s.get("name")) if isinstance(s, dict) else ""
        if name:
            facts.append(Fact(f"skills.{name}", f"Skill: {name}"))

    if _s(ext.get("yearsExperience")):
        facts.append(Fact("extensions.yearsExperience", f"About {_s(ext['yearsExperience'])} years of total professional experience (estimated from job dates)"))

    for i, a in enumerate(ext.get("savedAnswers") or []):
        if isinstance(a, dict) and _s(a.get("question")) and _s(a.get("answer")):
            facts.append(Fact(f"savedAnswers.{i}", f"The candidate previously answered '{_s(a['question'])[:200]}' with: {_s(a['answer'])[:600]}"))

    return facts
