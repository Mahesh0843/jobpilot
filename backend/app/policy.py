"""Questions an LLM must never answer. The extension fills these from your profile by rules, or leaves them to you."""
from __future__ import annotations

import re

_BLOCK = re.compile(
    r"\b("
    r"salary|ctc|compensation|pay expectation|expected pay|remuneration|stipend|"
    r"notice period|when can you (start|join)|start date|joining date|"
    r"sponsor|visa|work permit|authori[sz]ed to work|authori[sz]ation|eligible to work|right to work|citizen|"
    r"gender|race|ethnic|veteran|disabilit|sexual orientation|religio|caste|marital|pregnan|"
    r"date of birth|dob|age\b|aadhaar|aadhar|pan card|passport|ssn|social security|national id|"
    r"criminal|convict|felony|arrest|background check|drug test|"
    r"references?|referral|referred by|"
    r"relocat|willing to travel|"
    r"i certify|i agree|i consent|i acknowledge|i confirm|terms and conditions|privacy policy|declaration|"
    r"password|captcha"
    r")",
    re.I,
)


def blocked_reason(question: str) -> str | None:
    m = _BLOCK.search(question or "")
    if not m:
        return None
    return f"This question ('{m.group(0).lower()}') must be answered by you, never by AI."
