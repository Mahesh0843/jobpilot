"""Job discovery from official public job-board APIs only: Greenhouse, Lever, Ashby.

Never scrapes pages. At most one request per second per host, each board at most once an hour,
with a generic client name and no personal details in any request.
"""
from __future__ import annotations

import html
import json
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx

from .jobstore import JobStore

USER_AGENT = "JobPilot-local/0.1 (personal job search tool)"
MIN_POLL_SECONDS = 3600
MAX_BYTES = 40 * 1024 * 1024
APIS = {
    "greenhouse": "https://boards-api.greenhouse.io/v1/boards/{t}/jobs?content=true",
    "lever": "https://api.lever.co/v0/postings/{t}?mode=json",
    "ashby": "https://api.ashbyhq.com/posting-api/job-board/{t}?includeCompensation=true",
}
# One list for the extension and the backend: sites that forbid automation.
DENIED = tuple(json.loads((Path(__file__).resolve().parents[2] / "shared" / "denied-hosts.json").read_text()))
TOKEN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$")


class SourceError(ValueError):
    """Message is safe to show to the user."""


def parse_source(text: str) -> tuple[str, str]:
    """'https://job-boards.greenhouse.io/gitlab' or 'greenhouse:gitlab' -> ('greenhouse', 'gitlab')."""
    text = text.strip()
    m = re.fullmatch(r"(greenhouse|lever|ashby)\s*:\s*(\S+)", text, re.I)
    if m:
        ats, token = m.group(1).lower(), m.group(2)
    else:
        u = urlparse(text if "://" in text else "https://" + text)
        host = (u.hostname or "").lower()
        if any(host == d or host.endswith("." + d) for d in DENIED):
            raise SourceError("This site does not allow automated access. Open it in your browser and apply there manually.")
        parts = [p for p in u.path.split("/") if p]
        ats = next((a for a, dom in (("greenhouse", "greenhouse.io"), ("lever", "lever.co"), ("ashby", "ashbyhq.com")) if host == dom or host.endswith("." + dom)), "")
        if not ats:
            raise SourceError("Paste a Greenhouse, Lever or Ashby job-board link, for example https://job-boards.greenhouse.io/gitlab")
        token = (parse_qs(u.query).get("for") or [""])[0] if parts[:1] == ["embed"] else (parts[0] if parts else "")
        if parts[:2] == ["v1", "boards"] or parts[:2] == ["v0", "postings"] or parts[:2] == ["posting-api", "job-board"]:
            token = parts[2] if len(parts) > 2 else ""
    if not TOKEN.match(token):
        raise SourceError("Could not find the company name in that link.")
    return ats, token


def strip_html(s: str | None) -> str:
    t = html.unescape(s or "")
    t = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", t)
    t = re.sub(r"(?i)<li\b[^>]*>", "\n- ", t)
    t = re.sub(r"(?i)</?(p|div|br|h\d|ul|ol|tr)\b[^>]*>", "\n", t)
    t = html.unescape(re.sub(r"<[^>]+>", " ", t)).replace("\xa0", " ")
    return re.sub(r"\n\s*\n+", "\n", re.sub(r"[ \t]+", " ", t)).strip()


def _https(u: object) -> str:
    return u if isinstance(u, str) and u.startswith("https://") else ""


def _greenhouse(d: dict, token: str) -> list[dict]:
    return [
        {
            "external_id": str(j["id"]), "company": j.get("company_name") or token, "title": j["title"].strip(),
            "location": (j.get("location") or {}).get("name") or "", "remote": "remote" in ((j.get("location") or {}).get("name") or "").lower(),
            "url": _https(j.get("absolute_url")), "apply_url": _https(j.get("absolute_url")),
            "posted_at": j.get("first_published") or j.get("updated_at") or "", "description": strip_html(html.unescape(j.get("content") or "")),
        }
        for j in d.get("jobs") or []
    ]


def _lever(d: list, token: str) -> list[dict]:
    out = []
    for j in d:
        cat, sal = j.get("categories") or {}, j.get("salaryRange") or {}
        locs = [x for x in (cat.get("allLocations") or [cat.get("location")]) if x]
        country = j.get("country") or ""
        lists = "\n".join(f"{x.get('text', '')}\n{strip_html(x.get('content'))}" for x in j.get("lists") or [])
        yearly = "year" in (sal.get("interval") or "year")
        out.append({
            "external_id": j["id"], "company": token, "title": j["text"].strip(), "location": "; ".join(locs), "country": country,
            "remote": j.get("workplaceType") == "remote", "url": _https(j.get("hostedUrl")), "apply_url": _https(j.get("applyUrl")),
            "posted_at": datetime.fromtimestamp(j["createdAt"] / 1000, timezone.utc).isoformat() if j.get("createdAt") else "",
            "description": "\n".join(x for x in (j.get("descriptionPlain"), lists, j.get("additionalPlain")) if x),
            "salary_min": sal.get("min") if yearly else None, "salary_max": sal.get("max") if yearly else None, "currency": sal.get("currency") or "",
        })
    return out


def _ashby(d: dict, token: str) -> list[dict]:
    out = []
    for j in d.get("jobs") or []:
        if j.get("isListed") is False:
            continue
        locs = [j.get("location")] + [x.get("location") for x in j.get("secondaryLocations") or []]
        country = ((j.get("address") or {}).get("postalAddress") or {}).get("addressCountry") or ""
        sal = next((c for c in (j.get("compensation") or {}).get("summaryComponents") or [] if c.get("compensationType") == "Salary" and c.get("interval") == "1 YEAR"), {})
        out.append({
            "external_id": j["id"], "company": token, "title": j["title"].strip(), "location": "; ".join(x for x in locs if x), "country": country,
            "remote": bool(j.get("isRemote")), "url": _https(j.get("jobUrl")), "apply_url": _https(j.get("applyUrl")),
            "posted_at": j.get("publishedAt") or "", "description": j.get("descriptionPlain") or strip_html(j.get("descriptionHtml")),
            "salary_min": sal.get("minValue"), "salary_max": sal.get("maxValue"), "currency": sal.get("currencyCode") or "",
        })
    return out


NORMALIZE = {"greenhouse": _greenhouse, "lever": _lever, "ashby": _ashby}


def fetch_board(ats: str, token: str, client: httpx.Client) -> list[dict]:
    try:
        r = client.get(APIS[ats].format(t=token))
    except httpx.HTTPError as e:
        raise SourceError(f"Could not reach {ats} ({type(e).__name__})") from e
    if r.status_code == 404:
        raise SourceError(f"No {ats} job board called '{token}'")
    if r.status_code != 200:
        raise SourceError(f"{ats} answered with status {r.status_code}. Try again later")
    if len(r.content) > MAX_BYTES:
        raise SourceError("This job board is too large")
    try:
        jobs = NORMALIZE[ats](r.json(), token)
    except (KeyError, TypeError, ValueError, AttributeError) as e:
        raise SourceError(f"{ats} returned data in an unexpected format") from e
    return [j for j in jobs if j["url"]]


_refreshing = threading.Lock()


def refresh(store: JobStore, *, client: httpx.Client | None = None, now: float | None = None, delay: float = 1.0) -> list[dict]:
    """Poll every board that is due. Boards on the same host go one at a time; hosts run side by side."""
    if not _refreshing.acquire(blocking=False):
        raise SourceError("A refresh is already running")
    own = client is None
    c = client or httpx.Client(timeout=30, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}, follow_redirects=False)
    now = now or time.time()

    def host(sources: list[dict]) -> list[dict]:
        out, called = [], False
        for s in sources:
            res = {"id": s["id"], "ats": s["ats"], "token": s["token"], "status": "ok", "error": ""}
            if now - (s["polled_at"] or 0) < MIN_POLL_SECONDS:
                out.append({**res, "status": "fresh"})
                continue
            if called:
                time.sleep(delay)
            called = True
            try:
                jobs = fetch_board(s["ats"], s["token"], c)
                res.update(store.save_jobs(s["id"], jobs, now))
            except SourceError as e:
                store.mark_error(s["id"], str(e))  # keep the jobs we already have
                res.update(status="error", error=str(e))
            out.append(res)
        return out

    try:
        groups: dict[str, list[dict]] = {}
        for s in store.sources():
            groups.setdefault(s["ats"], []).append(s)
        with ThreadPoolExecutor(max_workers=3) as pool:
            return [r for g in pool.map(host, groups.values()) for r in g]
    finally:
        if own:
            c.close()
        _refreshing.release()
