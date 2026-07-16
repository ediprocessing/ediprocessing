---
title: Logging & Categorizing X12 Syntax Errors
description: Capture, mask, and deterministically categorize X12 837/835/277 syntax failures into a machine-readable taxonomy, emit PHI-safe structured logs under HIPAA §164.312(b), and route each category to retry, quarantine, or clinical scrubbing without stalling clean claims.
slug: logging-and-categorizing-x12-syntax-errors
type: article
breadcrumb: Logging & Categorizing X12 Syntax Errors
datePublished: 2025-11-19
dateModified: 2026-07-01
---

<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "TechArticle",
      "headline": "Logging and Categorizing X12 Syntax Errors",
      "description": "Capture, mask, and deterministically categorize X12 837/835/277 syntax failures into a machine-readable taxonomy, emit PHI-safe structured logs under HIPAA §164.312(b), and route each category to retry, quarantine, or clinical scrubbing without stalling clean claims.",
      "datePublished": "2025-11-19",
      "dateModified": "2026-07-01",
      "author": { "@type": "Organization", "name": "EDI Processing" },
      "publisher": { "@type": "Organization", "name": "EDI Processing" }
    },
    {
      "@type": "HowTo",
      "name": "Log and categorize X12 syntax errors without leaking PHI",
      "description": "Classify X12 parse failures into a deterministic taxonomy, mask PHI before serialization, emit structured JSON logs, and route each category to retry, quarantine, or scrubbing.",
      "step": [
        { "@type": "HowToStep", "name": "Define the taxonomy", "text": "Enumerate error categories and severities as string Enums keyed to payer rejection behavior (TA1, 999, 277CA)." },
        { "@type": "HowToStep", "name": "Mask PHI", "text": "Redact SSN, MRN, and NPI patterns from any raw segment text before it reaches a log handler or serializer." },
        { "@type": "HowToStep", "name": "Emit structured logs", "text": "Serialize a Pydantic log record keyed on control numbers and segment indices to a JSON stream handler, never patient identifiers." },
        { "@type": "HowToStep", "name": "Route by category", "text": "Map each category to a routing decision — drop, quarantine, scrub, or retry with exponential backoff — inside the async batch processor." }
      ]
    },
    {
      "@type": "BreadcrumbList",
      "itemListElement": [
        { "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ediprocessing.org/" },
        { "@type": "ListItem", "position": 2, "name": "EDI Ingestion & Parsing Workflows", "item": "https://ediprocessing.org/edi-ingestion-parsing-workflows/" },
        { "@type": "ListItem", "position": 3, "name": "X12 Parser Performance Optimization", "item": "https://ediprocessing.org/edi-ingestion-parsing-workflows/x12-parser-performance-optimization/" },
        { "@type": "ListItem", "position": 4, "name": "Logging & Categorizing X12 Syntax Errors", "item": "https://ediprocessing.org/edi-ingestion-parsing-workflows/x12-parser-performance-optimization/logging-and-categorizing-x12-syntax-errors/" }
      ]
    }
  ]
}
</script>

# Logging and Categorizing X12 Syntax Errors

**The task:** turn every X12 837/835/277 parse failure into one deterministic category, emit a structured log record that carries no PHI, and route that category to retry, quarantine, or clinical scrubbing — so a single malformed `GS`/`GE` loop or an unrecognized ICD-10-CM code degrades one payload instead of stalling a nightly batch or triggering an unlogged payer rejection (`TA1`, `999`, or `277CA`). This page is the error-handling reference for the tokenization stage described in [X12 Parser Performance Optimization](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/x12-parser-performance-optimization/); it assumes the parser already streams segments and simply needs a taxonomy, a masker, and a router around them.

## Prerequisites

<ul class="task-list">
<li><label><input class="task-list-item-checkbox" type="checkbox" disabled> <strong>Python 3.10+</strong> — the code uses <code>str</code> Enums, structural pattern-friendly typing, and <code>datetime.now(timezone.utc)</code>.</label></li>
<li><label><input class="task-list-item-checkbox" type="checkbox" disabled> <strong>Pydantic v2</strong> (<code>pip install "pydantic&gt;=2"</code>) — for the typed log record and <code>model_dump()</code> serialization.</label></li>
<li><label><input class="task-list-item-checkbox" type="checkbox" disabled> <strong>A streaming X12 tokenizer</strong> that raises on structural failure — see <a href="/edi-ingestion-parsing-workflows/x12-parser-performance-optimization/">X12 Parser Performance Optimization</a> for the byte-level reader this wraps.</label></li>
<li><label><input class="task-list-item-checkbox" type="checkbox" disabled> <strong>X12 5010 guide versions</strong> for the transaction sets you ingest (<code>005010X222A2</code> for 837P, <code>005010X223A3</code> for 837I, <code>005010X221A1</code> for 835).</label></li>
<li><label><input class="task-list-item-checkbox" type="checkbox" disabled> <strong>A log sink that accepts JSON lines</strong> (stdout, CloudWatch, or an ELK/Loki pipeline) and an <strong>immutable audit store</strong> for <code>CRITICAL</code> events, per HIPAA §164.312(b).</label></li>
</ul>

## Spec Reference: Error Categories and Their Triggers

Categorization must be machine-readable and deterministic — the same segment defect always yields the same category, and each category maps to exactly one routing decision. The table below is the contract every parser callsite codes against.

| Category | X12 trigger (segment / element) | Severity | Routing action |
|----------|--------------------------------|----------|----------------|
| `SYNTAX_DELIMITER` | Invalid `~`, `*`, or `:` separators read from `ISA16`/`ISA` byte 3; corrupted line endings | `CRITICAL` | Drop interchange, alert transport monitor, no retry |
| `STRUCTURE_MISSING` | Absent mandatory segment (`CLM`, `REF`, `NM1`); missing `ST`/`SE` wrapper; loop cardinality mismatch | `HIGH` | Quarantine, trigger manual review queue |
| `SEMANTIC_INVALID` | Unrecognized CPT/ICD-10 code, invalid `SV1` pricing, mismatched `HI01` diagnosis pointer | `MEDIUM` | Route to clinical scrubbing engine, no blind retry |
| `ENVELOPE_MISMATCH` | `ISA13`/`IEA02` or `ST02`/`SE02` control-number mismatch; invalid `GS08` implementation-guide version | `HIGH` | Reject at gateway, request retransmission |
| `COMPLIANCE_HIPAA` | Unredacted PHI reaching a log record; invalid `ISA` security info; missing encryption headers | `CRITICAL` | Halt pipeline, write immutable audit trail |

The severity column is not cosmetic: `CRITICAL` events must be persisted to a tamper-evident store, and the retry decision (covered in step 4) branches on whether a failure is transient. That transient-vs-persistent split is the same one formalized in [Error Categorization & Retry Logic Design](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/error-categorization-retry-logic-design/) — a delimiter or truncation fault may be re-pulled from transport, but an invalid ICD-10-CM code will fail identically on every retry and must skip straight to scrubbing.

<figure class="diagram"><svg viewBox="0 0 960 560" role="img" aria-labelledby="cat-title cat-desc" xmlns="http://www.w3.org/2000/svg" aria-label="Deterministic X12 error categorizer fanning five categories to routing sinks, with a shared PHI-masking gate feeding one structured log stream" style="width:100%;height:auto;font-family:var(--ff-sans,system-ui,sans-serif)"><title id="cat-title">X12 syntax-error categorization and routing</title><desc id="cat-desc">A raised X12ParseError enters a deterministic categorizer that assigns exactly one of five categories. SYNTAX_DELIMITER (CRITICAL) drops the interchange and alerts the transport monitor. STRUCTURE_MISSING (HIGH) goes to the quarantine and manual-review queue. SEMANTIC_INVALID (MEDIUM) routes to the clinical scrubbing engine and never retries. ENVELOPE_MISMATCH (HIGH) is rejected at the gateway with a retransmission request. COMPLIANCE_HIPAA (CRITICAL) halts the pipeline and writes an immutable audit trail. On the way to every sink, each error first passes through a shared PHI-masking gate that redacts SSN, MRN, and NPI values before a single typed JSON record is emitted to the structured log stream. The two CRITICAL categories are drawn in the alert accent colour.</desc><style>
.ce-box{fill:var(--c-paper,#fff);stroke:currentColor;stroke-width:1.5;opacity:.94}
.ce-cat{fill:none;stroke:var(--c-brand,#0f766e);stroke-width:2}
.ce-crit{fill:none;stroke:var(--c-err,#dc2626);stroke-width:2}
.ce-high{fill:none;stroke:var(--c-accent,#6366f1);stroke-width:2}
.ce-med{fill:none;stroke:var(--c-ok,#16a34a);stroke-width:2}
.ce-t{fill:currentColor;font-size:13.5px;font-weight:700}
.ce-s{fill:var(--c-ink-soft,#334155);font-size:11.5px;font-weight:500}
.ce-cap{fill:currentColor;font-size:12px;font-weight:700;letter-spacing:.04em}
.ce-mono{fill:var(--c-ink-soft,#334155);font-size:11px;font-weight:600;font-family:var(--ff-mono,ui-monospace,monospace)}
.ce-flow{fill:none;stroke:currentColor;stroke-width:1.6;opacity:.6}
.ce-sev{font-size:10.5px;font-weight:700;letter-spacing:.03em}
</style><defs><marker id="ce-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="currentColor"/></marker></defs>
<text x="24" y="28" class="ce-cap">DETERMINISTIC CATEGORIZATION — one defect, one category</text>
<rect x="20" y="44" width="150" height="70" rx="8" class="ce-box"/>
<text x="95" y="72" class="ce-t" text-anchor="middle">X12ParseError</text>
<text x="95" y="92" class="ce-mono" text-anchor="middle">category + raw seg</text>
<rect x="216" y="44" width="150" height="70" rx="8" class="ce-box ce-cat"/>
<text x="291" y="72" class="ce-t" text-anchor="middle">Categorizer</text>
<text x="291" y="92" class="ce-s" text-anchor="middle">CATEGORY_SEVERITY</text>
<line x1="170" y1="79" x2="214" y2="79" class="ce-flow" marker-end="url(#ce-arrow)"/>
<!-- five category rows -->
<rect x="216" y="140" width="230" height="58" rx="7" class="ce-box ce-crit"/>
<text x="230" y="164" class="ce-t">SYNTAX_DELIMITER</text>
<text x="230" y="184" class="ce-mono">ISA16 · ~ * : separators</text>
<text x="428" y="158" class="ce-sev" text-anchor="end" style="fill:var(--c-err,#dc2626)">CRITICAL</text>
<rect x="216" y="212" width="230" height="58" rx="7" class="ce-box ce-high"/>
<text x="230" y="236" class="ce-t">STRUCTURE_MISSING</text>
<text x="230" y="256" class="ce-mono">CLM · REF · ST/SE loop</text>
<text x="428" y="230" class="ce-sev" text-anchor="end" style="fill:var(--c-accent,#6366f1)">HIGH</text>
<rect x="216" y="284" width="230" height="58" rx="7" class="ce-box ce-med"/>
<text x="230" y="308" class="ce-t">SEMANTIC_INVALID</text>
<text x="230" y="328" class="ce-mono">CPT · ICD-10 · HI01</text>
<text x="428" y="302" class="ce-sev" text-anchor="end" style="fill:var(--c-ok,#16a34a)">MEDIUM</text>
<rect x="216" y="356" width="230" height="58" rx="7" class="ce-box ce-high"/>
<text x="230" y="380" class="ce-t">ENVELOPE_MISMATCH</text>
<text x="230" y="400" class="ce-mono">ISA13/IEA02 · GS08</text>
<text x="428" y="374" class="ce-sev" text-anchor="end" style="fill:var(--c-accent,#6366f1)">HIGH</text>
<rect x="216" y="428" width="230" height="58" rx="7" class="ce-box ce-crit"/>
<text x="230" y="452" class="ce-t">COMPLIANCE_HIPAA</text>
<text x="230" y="472" class="ce-mono">unredacted PHI in log</text>
<text x="428" y="446" class="ce-sev" text-anchor="end" style="fill:var(--c-err,#dc2626)">CRITICAL</text>
<!-- categorizer to each row -->
<path d="M291 114 L291 128 L200 128 L200 169 L214 169" class="ce-flow" marker-end="url(#ce-arrow)"/>
<path d="M200 128 L200 241 L214 241" class="ce-flow" marker-end="url(#ce-arrow)"/>
<path d="M200 128 L200 313 L214 313" class="ce-flow" marker-end="url(#ce-arrow)"/>
<path d="M200 128 L200 385 L214 385" class="ce-flow" marker-end="url(#ce-arrow)"/>
<path d="M200 128 L200 457 L214 457" class="ce-flow" marker-end="url(#ce-arrow)"/>
<!-- routing sinks -->
<text x="708" y="122" class="ce-cap" text-anchor="middle">ROUTING SINK — one action per category</text>
<rect x="592" y="140" width="232" height="58" rx="7" class="ce-box ce-crit"/>
<text x="708" y="165" class="ce-t" text-anchor="middle">Drop + alert monitor</text>
<text x="708" y="184" class="ce-s" text-anchor="middle">no retry · transport halt</text>
<rect x="592" y="212" width="232" height="58" rx="7" class="ce-box ce-high"/>
<text x="708" y="237" class="ce-t" text-anchor="middle">Quarantine queue</text>
<text x="708" y="256" class="ce-s" text-anchor="middle">manual review · bounded retry</text>
<rect x="592" y="284" width="232" height="58" rx="7" class="ce-box ce-med"/>
<text x="708" y="309" class="ce-t" text-anchor="middle">Clinical scrubber</text>
<text x="708" y="328" class="ce-s" text-anchor="middle">no blind retry</text>
<rect x="592" y="356" width="232" height="58" rx="7" class="ce-box ce-high"/>
<text x="708" y="381" class="ce-t" text-anchor="middle">Gateway reject</text>
<text x="708" y="400" class="ce-s" text-anchor="middle">request retransmission</text>
<rect x="592" y="428" width="232" height="58" rx="7" class="ce-box ce-crit"/>
<text x="708" y="453" class="ce-t" text-anchor="middle">Halt + immutable audit</text>
<text x="708" y="472" class="ce-s" text-anchor="middle">HIPAA §164.312(b)</text>
<line x1="446" y1="169" x2="590" y2="169" class="ce-flow" marker-end="url(#ce-arrow)"/>
<line x1="446" y1="241" x2="590" y2="241" class="ce-flow" marker-end="url(#ce-arrow)"/>
<line x1="446" y1="313" x2="590" y2="313" class="ce-flow" marker-end="url(#ce-arrow)"/>
<line x1="446" y1="385" x2="590" y2="385" class="ce-flow" marker-end="url(#ce-arrow)"/>
<line x1="446" y1="457" x2="590" y2="457" class="ce-flow" marker-end="url(#ce-arrow)"/>
<!-- shared PHI mask gate feeding one log stream -->
<rect x="468" y="500" width="150" height="46" rx="8" class="ce-box" style="stroke:var(--c-accent,#6366f1)"/>
<text x="543" y="521" class="ce-t" text-anchor="middle">mask_phi()</text>
<text x="543" y="537" class="ce-mono" text-anchor="middle">SSN · MRN · NPI</text>
<rect x="676" y="500" width="200" height="46" rx="8" class="ce-box ce-cat"/>
<text x="776" y="521" class="ce-t" text-anchor="middle">Structured log stream</text>
<text x="776" y="537" class="ce-mono" text-anchor="middle">X12ErrorLog · JSON line</text>
<path d="M291 486 L291 523 L466 523" class="ce-flow" marker-end="url(#ce-arrow)"/>
<text x="291" y="504" class="ce-s" text-anchor="middle">every category</text>
<line x1="618" y1="523" x2="674" y2="523" class="ce-flow" marker-end="url(#ce-arrow)"/>
</svg><figcaption>Every raised <code>X12ParseError</code> is assigned exactly one category, routed to a single sink, and — regardless of category — passed through the shared <code>mask_phi()</code> gate before one typed JSON record reaches the log stream. CRITICAL categories are shown in the alert accent.</figcaption></figure>

## Step-by-Step Implementation

### Step 1 — Define the taxonomy as typed Enums

Model both axes of the taxonomy as `str` Enums so category and severity serialize as plain strings in JSON and compare cheaply in routing branches. The custom exception carries the category and the offending (still-raw) segment so the callsite decides masking exactly once.

```python
from enum import Enum
from typing import Optional


class ErrorCategory(str, Enum):
    SYNTAX_DELIMITER = "SYNTAX_DELIMITER"
    STRUCTURE_MISSING = "STRUCTURE_MISSING"
    SEMANTIC_INVALID = "SEMANTIC_INVALID"
    ENVELOPE_MISMATCH = "ENVELOPE_MISMATCH"
    COMPLIANCE_HIPAA = "COMPLIANCE_HIPAA"


class Severity(str, Enum):
    CRITICAL = "CRITICAL"
    HIGH = "HIGH"
    MEDIUM = "MEDIUM"


# Single source of truth: category -> severity. Never infer severity ad hoc.
CATEGORY_SEVERITY: dict[ErrorCategory, Severity] = {
    ErrorCategory.SYNTAX_DELIMITER: Severity.CRITICAL,
    ErrorCategory.STRUCTURE_MISSING: Severity.HIGH,
    ErrorCategory.SEMANTIC_INVALID: Severity.MEDIUM,
    ErrorCategory.ENVELOPE_MISMATCH: Severity.HIGH,
    ErrorCategory.COMPLIANCE_HIPAA: Severity.CRITICAL,
}


class X12ParseError(Exception):
    def __init__(
        self,
        category: ErrorCategory,
        message: str,
        segment: Optional[str] = None,
    ) -> None:
        self.category = category
        self.message = message
        self.segment = segment  # raw; mask only at log time
        super().__init__(f"[{category.value}] {message}")
```

### Step 2 — Mask PHI before anything is serialized

The single most common `COMPLIANCE_HIPAA` violation is a raw `NM1` or `REF` segment landing verbatim in a log line. Sanitize every string that will be logged. Anchor the NPI pattern to an explicit `NPI` qualifier so you do not accidentally redact 10-digit `ISA13` control numbers, which are not PHI.

```python
import re

PHI_PATTERNS: dict[str, re.Pattern[str]] = {
    "SSN": re.compile(r"\b\d{3}-\d{2}-\d{4}\b"),
    "MRN": re.compile(r"\b(MRN|PATIENT_ID|ACCT_NUM)[\s:=]*[\w-]+", re.IGNORECASE),
    # Anchored to the NPI qualifier so control numbers are not masked.
    "NPI": re.compile(r"\bNPI[\s:=]*\d{10}\b", re.IGNORECASE),
}


def mask_phi(text: str) -> str:
    """Redact PHI from raw X12 text before logging or serialization."""
    if not text:
        return ""
    masked = text
    for pattern in PHI_PATTERNS.values():
        masked = pattern.sub("[REDACTED_PHI]", masked)
    return masked
```

### Step 3 — Emit a typed, structured log record

Validate the log payload itself with a [Pydantic model](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/pydantic-models-for-edi-schema-validation/) so a malformed error record can never itself become a silent failure inside your message queue. The record is keyed on interchange and transaction control numbers and segment context — never on patient identifiers.

```python
import json
import logging
from datetime import datetime, timezone

from pydantic import BaseModel, Field


class X12ErrorLog(BaseModel):
    interchange_id: str = Field(..., min_length=1)  # ISA13
    transaction_id: str = Field(..., min_length=1)  # ST02
    error_category: ErrorCategory
    severity: Severity
    raw_segment_snippet: Optional[str] = None
    masked_context: str
    timestamp: str = Field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )


def setup_x12_logger() -> logging.Logger:
    logger = logging.getLogger("x12.ingestion")
    logger.setLevel(logging.INFO)
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("%(message)s"))  # JSON per line
    logger.addHandler(handler)
    return logger


logger = setup_x12_logger()


def log_x12_error(err: X12ParseError, interchange_id: str, tx_id: str) -> None:
    entry = X12ErrorLog(
        interchange_id=interchange_id,
        transaction_id=tx_id,
        error_category=err.category,
        severity=CATEGORY_SEVERITY[err.category],
        raw_segment_snippet=mask_phi(err.segment or ""),
        masked_context=mask_phi(err.message),
    )
    logger.error(json.dumps(entry.model_dump()))
```

### Step 4 — Route each category, retrying only transient failures

The routing decision reads severity and category, not the message text. Structural and delimiter faults may be transient (a truncated transport pull), so they earn bounded exponential backoff; `SEMANTIC_INVALID` never retries because the code set will be invalid on every attempt, and is handed off to scrubbing directly. This mirrors the fan-out design in [Asynchronous Batch Processing for High-Volume Claims](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/asynchronous-batch-processing-for-high-volume-claims/).

```python
import asyncio
from typing import Any

NON_RETRYABLE = {ErrorCategory.SEMANTIC_INVALID, ErrorCategory.COMPLIANCE_HIPAA}


async def validate_and_route_claim(
    claim: dict[str, Any], interchange_id: str, tx_id: str
) -> None:
    """Parse, categorize, and route one transaction with bounded retry."""
    max_retries = 3
    for attempt in range(max_retries):
        try:
            raw = claim.get("raw_segment", "")
            if "ISA" not in raw:
                raise X12ParseError(
                    ErrorCategory.STRUCTURE_MISSING,
                    "Missing mandatory ISA envelope segment",
                    segment=raw,
                )
            logger.info(json.dumps({"tx": tx_id, "status": "validated"}))
            return
        except X12ParseError as err:
            log_x12_error(err, interchange_id, tx_id)
            if err.category in NON_RETRYABLE:
                logger.info(json.dumps({"tx": tx_id, "routed": err.category.value}))
                return
            if attempt < max_retries - 1:
                await asyncio.sleep(2 ** attempt)  # 1s, 2s backoff
            else:
                logger.critical(
                    json.dumps({"tx": tx_id, "status": "quarantined"})
                )


async def run_ingestion_pipeline(batch: list[dict[str, Any]]) -> None:
    await asyncio.gather(
        *(
            validate_and_route_claim(
                c,
                c.get("interchange_id", "UNKNOWN"),
                c.get("tx_id", "UNKNOWN"),
            )
            for c in batch
        )
    )
```

## Verification

Confirm the categorizer and masker behave before wiring them into the live queue:

1. **Feed a missing-`ISA` payload** and assert the emitted JSON line has `"error_category": "STRUCTURE_MISSING"` and `"severity": "HIGH"`. A clean claim should produce `{"tx": ..., "status": "validated"}` and nothing else.
2. **Feed a segment containing `NM109*123-45-6789`** and grep the log stream for the raw SSN — it must appear only as `[REDACTED_PHI]`. Any hit on the raw digits is itself a `COMPLIANCE_HIPAA` finding.
3. **Cross-check against the ack:** a payload you categorized as `ENVELOPE_MISMATCH` (e.g. `ISA13` ≠ `IEA02`) should, when submitted, return a `TA1` interchange-level reject; a `STRUCTURE_MISSING` fault should surface as a `999` implementation-acknowledgment error. If your category disagrees with the ack the payer returns, the taxonomy mapping is wrong, not the payer.

## Common Gotchas

- **Un-anchored NPI/control-number masking.** A bare `\d{10}` pattern will redact `ISA13` and `GS06` control numbers, breaking your ability to correlate a log record back to an interchange. Keep the NPI pattern anchored to its `NPI` qualifier as in step 2.
- **`GS08` version drift looks like corruption.** An unexpected `005010X222A2` vs `005010X221A1` mismatch is an `ENVELOPE_MISMATCH`, not a delimiter fault — categorize it against the payer-specific guide version before you assume the file is garbled. This is where OCR-sourced files diverge: expect elevated `SYNTAX_DELIMITER` and `STRUCTURE_MISSING` rates from [OCR Integration for Paper Claim Digitization](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/ocr-integration-for-paper-claim-digitization/) and normalize before parsing.
- **Retrying semantic failures.** Backoff on an invalid ICD-10-CM code (`J06.9` in decimal form where `HI01` requires the no-decimal `J069`) just burns three attempts and delays the claim; keep `SEMANTIC_INVALID` in the `NON_RETRYABLE` set and route it to scrubbing.
- **`CRITICAL` events to a mutable log only.** HIPAA §164.312(b) audit controls require that `COMPLIANCE_HIPAA` and delimiter-drop events land in a tamper-evident store, not just stdout — a rotating file that can be overwritten does not satisfy the audit-trail requirement. Terminate the transport connection (SFTP/AS2) on these before continuing, coordinated with [Secure File Transfer Protocols for EDI](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/secure-file-transfer-protocols-for-edi/).

## Segment-Level Troubleshooting Matrix

| Segment / element | Typical error | Category | Corrective action |
|-------------------|---------------|----------|-------------------|
| `GS08` | Invalid implementation-guide version | `ENVELOPE_MISMATCH` | Verify payer IG version (`005010X222A2` for 837P vs `005010X221A1` for 835) |
| `ST01` / `SE01` | Mismatched transaction-set ID | `STRUCTURE_MISSING` | Confirm `ST01` matches the expected `837I`/`837P`/`835` before parsing |
| `CLM05` | Invalid claim frequency code | `SEMANTIC_INVALID` | Cross-reference payer frequency tables; valid values are `1`–`9` |
| `REF01` / `REF02` | Missing required reference qualifier | `STRUCTURE_MISSING` | Enforce mandatory `REF` loops (`1W`, `P4`, `F8`) in schema validation |
| `NM101` | Invalid entity identifier code | `SEMANTIC_INVALID` | Validate against ASC X12 code sets (`IL`, `PR`, `85`, `87`); flag for review |
| `HI01` | Invalid diagnosis pointer | `SEMANTIC_INVALID` | Use ICD-10-CM no-decimal form (`J069`, not `J06.9`); route to scrubber |

For authoritative healthcare transaction standards, consult the [ASC X12 Healthcare Implementation Guides](https://x12.org/); for the logging framework's async and structured-output options, see the [Python Logging HOWTO](https://docs.python.org/3/howto/logging.html); and align every audit path with the [HIPAA Security Rule](https://www.hhs.gov/hipaa/for-professionals/security/guidance/index.html) so trails stay tamper-evident and PHI stays compartmentalized.

## Related

- [X12 Parser Performance Optimization](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/x12-parser-performance-optimization/) — the streaming tokenizer this error layer wraps (up-link to parent).
- [Error Categorization & Retry Logic Design](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/error-categorization-retry-logic-design/) — the transient-vs-persistent retry model behind step 4.
- [Pydantic Models for EDI Schema Validation](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/pydantic-models-for-edi-schema-validation/) — typed validation for both claim payloads and the log record itself.
- [Asynchronous Batch Processing for High-Volume Claims](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/asynchronous-batch-processing-for-high-volume-claims/) — the async fan-out this router plugs into.

Parent: [EDI Ingestion & Parsing Workflows](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/)
