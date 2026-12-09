"""Deterministic local extraction (Phase 3).

Used ONLY when no AI provider is configured, for `analyse_document`.
This is plain text parsing — headings and numbered/bulleted items — and
is **never presented as AI output**: results are labelled
"local extraction, no AI provider" and the created requirements carry
`ai_extracted=False`. It exists so a deployment with no provider keys
can still turn a text document into draft requirements for human review.

Limits (recorded honestly): only text-based documents yield text
(`.txt`, `.md`, `.csv` and other UTF-8-decodable files). PDF/DOCX and
other binary formats have no text parser in Phase 3, so extraction
reports "no extractable text" for them rather than guessing.
"""
import re

# A line is a heading if it is a Markdown heading, a numbered section
# header ("1. Scope", "2.1 Control"), or a short line ending in ":".
_HEADING_RE = re.compile(r"^(#{1,4})\s+(.+?)\s*$")
_NUMBERED_HEADING_RE = re.compile(r"^(\d+(?:\.\d+)*)\s+([A-Z][^\n]{2,80})$")
_COLON_HEADING_RE = re.compile(r"^([A-Z][A-Za-z0-9 ,&()/-]{2,60}):\s*$")
# A requirement item: numbered ("1.", "2.1)"), bulleted ("-", "*", "•"),
# or an explicit "REQ-xxx:" reference.
_ITEM_RE = re.compile(
    r"^\s*(?:(\d+(?:\.\d+)*)[.)]|\d+\)|[-•*])\s+(.+?)\s*$"
)
_REQ_REF_RE = re.compile(r"^(REQ[- ]?\d+)\s*[:\-–]\s*(.+?)\s*$", re.IGNORECASE)

_CATEGORY_KEYWORDS: list[tuple[str, tuple[str, ...]]] = [
    ("safety", ("safety", "interlock", "fail-safe", "failsafe", "alarm", "emergency",
                "fire", "smoke", "shutdown", "e-stop", "estop")),
    ("performance", ("setpoint", "set point", "capacity", "tolerance", "response time",
                     "accuracy", "efficiency", "flow rate", "pressure", "temperature",
                     "°c", "°f", "kw", "cfm", "l/s", "m3/h", "within")),
    ("interface", ("bacnet", "modbus", "protocol", "point list", "integration",
                   "api", "interface", "network", "gateway", "controller")),
]

MAX_INPUT_CHARS = 120_000  # gateway truncates document text beyond this
MAX_REQUIREMENTS = 500


def extract_text_from_bytes(data: bytes, filename: str) -> str | None:
    """Best-effort text extraction from uploaded bytes.

    Returns None when the bytes are not usable text (binary formats
    such as PDF/DOCX in Phase 3). Never fabricates text."""
    if not data:
        return None
    text = data.decode("utf-8", errors="replace")
    printable = sum(1 for ch in text if ch.isprintable() or ch in "\n\r\t")
    if len(text) == 0 or printable / max(len(text), 1) < 0.85:
        return None  # binary content: no text parser in Phase 3
    return text


def _category_for(text: str) -> str:
    lowered = text.lower()
    for category, keywords in _CATEGORY_KEYWORDS:
        if any(kw in lowered for kw in keywords):
            return category
    return "functional"


def extract_requirements_local(text: str) -> list[dict]:
    """Parse headings + numbered/bulleted items into requirement dicts.

    Each dict: {text, source_section, category, confidence}. Deterministic:
    the same input always yields the same output.
    """
    items: list[dict] = []
    current_section: str | None = None
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        heading = _HEADING_RE.match(line)
        if heading:
            current_section = heading.group(2).strip()
            continue
        numbered_heading = _NUMBERED_HEADING_RE.match(line)
        if numbered_heading and len(line) < 100:
            current_section = line
            continue
        colon_heading = _COLON_HEADING_RE.match(line)
        if colon_heading:
            current_section = colon_heading.group(1).strip()
            continue
        req_ref = _REQ_REF_RE.match(line)
        if req_ref:
            items.append({
                "text": req_ref.group(2).strip(),
                "source_section": current_section,
                "category": _category_for(req_ref.group(2)),
                "confidence": 0.9,
            })
            continue
        item = _ITEM_RE.match(line)
        if item:
            body = item.group(2).strip() if item.group(2) else item.group(0).strip()
            numbered = bool(item.group(1))
            if len(body) < 5:
                continue
            items.append({
                "text": body,
                "source_section": current_section,
                "category": _category_for(body),
                # Numbered items under a heading are the strongest signal.
                "confidence": 0.9 if (numbered and current_section) else (0.7 if numbered else 0.6),
            })
        if len(items) >= MAX_REQUIREMENTS:
            break
    return items


LOCAL_EXTRACTION_LABEL = "local extraction, no AI provider"
