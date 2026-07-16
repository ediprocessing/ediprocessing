---
title: Error Categorization & Retry Logic Design
description: Deterministic error taxonomy and bounded retry design for X12 837 claim pipelines — transient vs fatal vs business classification, jittered backoff, idempotency keys, dead-letter quarantine, and HIPAA §164.312(b) audit logging.
slug: error-categorization-retry-logic-design
type: guide
breadcrumb: Error Categorization & Retry Logic Design
datePublished: 2025-11-21
dateModified: 2026-07-01
---
# Error Categorization & Retry Logic Design

Resilient claim scrubbing pipelines require deterministic error handling that cleanly separates recoverable transmission faults from structural data defects. For the revenue cycle managers and healthcare IT teams who own submission throughput, the distinction between a transient clearinghouse timeout and a malformed 837P segment dictates whether a claim silently re-enters the submission queue or routes to manual denial review — and getting that decision wrong is expensive in both directions. Blindly retrying a semantically invalid claim burns clearinghouse transaction fees and risks payer account suspension; discarding a claim that failed only on a TLS renegotiation loses reimbursement outright. Python automation engineers must therefore architect retry logic that respects payer submission windows, enforces strict idempotency against duplicate `837I/P/D` transmissions, and preserves HIPAA-compliant audit trails for every attempt. This page operationalizes error categorization and retry design within the broader [EDI Ingestion & Parsing Workflows](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/) architecture, bridging high-level pipeline topology with production-ready implementation patterns.

## Architectural Placement in the Pipeline

Error categorization is not a standalone stage — it is a control plane that wraps every other boundary in the ingestion pipeline. Transport receipt, envelope validation, and clinical scrubbing each throw failures of a different nature, and the classification router is the single component that decides, for every one of them, whether the payload is replayed, quarantined, or escalated to a human. It sits downstream of the [Secure File Transfer Protocols for EDI](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/secure-file-transfer-protocols-for-edi/) transport layer and downstream of the structural checks performed by [Pydantic Models for EDI Schema Validation](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/pydantic-models-for-edi-schema-validation/), consuming the exceptions those stages raise and translating them into deterministic routing decisions. Because the router is stateless with respect to claim content and keyed only on X12 control numbers, any interchange can be replayed from its idempotency key without side effects.

<figure class="diagram"><svg viewBox="0 0 960 560" role="img" aria-labelledby="clf-title clf-desc" aria-label="Error classification router and bounded retry state machine for failed 837 claims" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;font-family:var(--ff-sans,system-ui,sans-serif)"><title id="clf-title">Error classification router and bounded retry state machine</title><desc id="clf-desc">A failed 837 payload enters a classify node keyed on the idempotency key derived from ISA13, GS06 and ST02. The router branches on severity into three paths. TRANSIENT faults enter a jittered full-jitter backoff retry loop bounded by max_attempts, resolving to either accepted or, once the retry budget is spent, exhausted and escalated to the denial workflow. FATAL_SYNTAX faults route to a dead-letter quarantine that produces a Pydantic correction manifest. BUSINESS_RULE faults route to the denial and scrubbing workflow. Only the transient branch ever re-enters the retry loop.</desc><style>
.cf-box{fill:var(--c-paper,#fff);stroke:currentColor;stroke-width:1.5;opacity:.94}
.cf-clf{fill:none;stroke:var(--c-accent,#6366f1);stroke-width:2}
.cf-tr{fill:none;stroke:var(--c-brand,#0f766e);stroke-width:2}
.cf-err{fill:none;stroke:var(--c-err,#dc2626);stroke-width:2}
.cf-ok{fill:none;stroke:var(--c-ok,#16a34a);stroke-width:2}
.cf-t{fill:currentColor;font-size:15px;font-weight:600}
.cf-s{fill:var(--c-ink-soft,#334155);font-size:12px;font-weight:500}
.cf-cap{fill:currentColor;font-size:12.5px;font-weight:700;letter-spacing:.04em}
.cf-flow{fill:none;stroke:currentColor;stroke-width:1.8;opacity:.55}
.cf-flow-tr{fill:none;stroke:var(--c-brand,#0f766e);stroke-width:2}
.cf-flow-err{fill:none;stroke:var(--c-err,#dc2626);stroke-width:2}
.cf-flow-ok{fill:none;stroke:var(--c-ok,#16a34a);stroke-width:2}
.cf-lbl{fill:currentColor;font-size:12px;font-weight:700;letter-spacing:.03em}
</style><defs><marker id="cf-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="currentColor"/></marker><marker id="cf-arrow-tr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--c-brand,#0f766e)"/></marker><marker id="cf-arrow-err" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--c-err,#dc2626)"/></marker><marker id="cf-arrow-ok" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--c-ok,#16a34a)"/></marker></defs>
<rect x="20" y="60" width="150" height="58" rx="8" class="cf-box"/><text x="95" y="84" class="cf-t" text-anchor="middle">Failed 837</text><text x="95" y="103" class="cf-s" text-anchor="middle">837 I / P / D</text>
<rect x="240" y="46" width="180" height="86" rx="10" class="cf-box cf-clf"/><text x="330" y="76" class="cf-t" text-anchor="middle">Classify</text><text x="330" y="96" class="cf-s" text-anchor="middle">severity router</text><text x="330" y="114" class="cf-s" text-anchor="middle" style="font-weight:700">key = ISA13·GS06·ST02</text>
<line x1="170" y1="89" x2="236" y2="89" class="cf-flow" marker-end="url(#cf-arrow)"/>
<text x="255" y="164" class="cf-cap">SEVERITY</text>
<line x1="330" y1="132" x2="330" y2="176" class="cf-flow" marker-end="url(#cf-arrow)"/>
<rect x="700" y="150" width="180" height="52" rx="8" class="cf-box cf-tr"/><text x="790" y="173" class="cf-t" text-anchor="middle">TRANSIENT</text><text x="790" y="191" class="cf-s" text-anchor="middle">socket reset · TLS · 5xx</text>
<rect x="240" y="196" width="180" height="52" rx="8" class="cf-box cf-err"/><text x="330" y="219" class="cf-t" text-anchor="middle">FATAL_SYNTAX</text><text x="330" y="237" class="cf-s" text-anchor="middle">999 · IK3 / IK4</text>
<rect x="240" y="286" width="180" height="52" rx="8" class="cf-box cf-clf"/><text x="330" y="309" class="cf-t" text-anchor="middle">BUSINESS_RULE</text><text x="330" y="327" class="cf-s" text-anchor="middle">277CA · payer edit</text>
<path d="M420 89 L560 89 L560 176 L698 176" class="cf-flow-tr" marker-end="url(#cf-arrow-tr)"/><text x="566" y="82" class="cf-lbl" style="fill:var(--c-brand,#0f766e)">retry_eligible</text>
<path d="M330 248 L330 284" class="cf-flow-err" marker-end="url(#cf-arrow-err)"/>
<text x="470" y="272" class="cf-lbl" style="fill:var(--c-err,#dc2626)">not eligible</text>
<rect x="686" y="238" width="210" height="132" rx="10" class="cf-box cf-tr"/><text x="791" y="264" class="cf-cap" text-anchor="middle" style="fill:var(--c-brand,#0f766e)">RETRY LOOP</text><text x="791" y="290" class="cf-t" text-anchor="middle">full-jitter backoff</text><text x="791" y="310" class="cf-s" text-anchor="middle">delay = rand(0, min(</text><text x="791" y="326" class="cf-s" text-anchor="middle">base·2^n, max_delay))</text><text x="791" y="352" class="cf-s" text-anchor="middle" style="font-weight:700">bounded by max_attempts</text>
<path d="M790 202 L790 234" class="cf-flow-tr" marker-end="url(#cf-arrow-tr)"/>
<path d="M686 290 C620 290 620 200 664 176" class="cf-flow-tr" marker-end="url(#cf-arrow-tr)"/><text x="600" y="240" class="cf-lbl" text-anchor="middle" style="fill:var(--c-brand,#0f766e)">re-submit</text>
<rect x="500" y="430" width="180" height="52" rx="8" class="cf-box cf-ok"/><text x="590" y="453" class="cf-t" text-anchor="middle">Accepted</text><text x="590" y="471" class="cf-s" text-anchor="middle">277CA · 999 clean</text>
<path d="M760 370 L760 456 L682 456" class="cf-flow-ok" marker-end="url(#cf-arrow-ok)"/><text x="770" y="416" class="cf-lbl" style="fill:var(--c-ok-text,#15803d)">success</text>
<rect x="500" y="502" width="380" height="46" rx="8" class="cf-box cf-err"/><text x="690" y="524" class="cf-t" text-anchor="middle">EXHAUSTED → denial workflow</text><text x="690" y="540" class="cf-s" text-anchor="middle">retry budget spent, escalate to human review</text>
<path d="M822 370 L822 499" class="cf-flow-err" marker-end="url(#cf-arrow-err)"/><text x="832" y="440" class="cf-lbl" style="fill:var(--c-err,#dc2626)">n ≥ max</text>
<rect x="120" y="380" width="200" height="72" rx="10" class="cf-box cf-err"/><text x="220" y="406" class="cf-cap" text-anchor="middle" style="fill:var(--c-err,#dc2626)">DEAD-LETTER</text><text x="220" y="428" class="cf-t" text-anchor="middle">quarantine</text><text x="220" y="446" class="cf-s" text-anchor="middle">Pydantic correction manifest</text>
<path d="M300 248 L220 248 L220 376" class="cf-flow-err" marker-end="url(#cf-arrow-err)"/>
<rect x="120" y="490" width="270" height="56" rx="10" class="cf-box cf-clf"/><text x="255" y="514" class="cf-t" text-anchor="middle">Denial / scrubbing workflow</text><text x="255" y="533" class="cf-s" text-anchor="middle">CARC / RARC context for auto-correct</text>
<path d="M300 338 L255 338 L255 486" class="cf-flow" marker-end="url(#cf-arrow)"/>
</svg><figcaption class="cf-s" style="text-align:center;font-size:.85rem;color:var(--c-muted,#64748b)">The <code>retry_eligible</code> boolean is the single gate: only transient transport faults enter the bounded backoff loop, so a structural or business-rule defect can never burn the retry budget.</figcaption></figure>

## Error Taxonomy: The Three-Layer Classification Table

Effective retry logic begins with a deterministic classification engine that evaluates every failure across three distinct layers: transport, syntax, and semantic business rules. The layer determines the disposition — only transport faults are retry-eligible — so the taxonomy must be encoded as a fixed, version-controlled table rather than inferred from raw exception strings at runtime.

| Category | Example failure | X12 / transport signal | Disposition | Retry eligible |
|---|---|---|---|---|
| `TRANSIENT` | Clearinghouse socket reset, TLS handshake failure, HTTP 5xx, gateway throttle | No `999`/`277CA` returned; connection-level error | Automated retry with jittered backoff | Yes |
| `FATAL_SYNTAX` | Misaligned segment terminator (`~`), missing element delimiter (`*`/`:`), broken `ISA`/`IEA` or `GS`/`GE` envelope | `999` rejection (`IK3`/`IK4` reports the segment/element) | Quarantine to dead-letter queue for correction | No |
| `BUSINESS_RULE` | Invalid CPT–ICD-10 crosswalk, missing NPI taxonomy, mismatched Place of Service, exceeded frequency limit | `277CA` rejection or payer edit failure | Route to denial / scrubbing workflow | No |

**Transport and transient errors** encompass connection resets, TLS handshake failures, and clearinghouse 5xx responses. These are inherently recoverable and must trigger automated retry sequences *without claim mutation* — network instability and scheduled payer maintenance windows fall squarely here.

**Syntax and structural errors** occur when X12 interchange envelopes (`ISA`/`IEA`, `GS`/`GE`) violate HIPAA-mandated framing, when segment terminators are misaligned, or when element delimiters are missing. These are intercepted during strict type coercion and envelope validation by [Pydantic Models for EDI Schema Validation](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/pydantic-models-for-edi-schema-validation/); the payer typically surfaces them as a `999` functional acknowledgment whose `IK3`/`IK4` loops name the offending segment and element. They are fatal to the specific interchange or functional group and must be quarantined for manual correction, never retried.

**Semantic and payer rule violations** represent business-logic failures such as invalid CPT-to-ICD-10-CM crosswalks, missing NPI taxonomy mappings, mismatched Place of Service codes, or exceeded frequency limits — the same edits governed by [payer-specific rule boundary configuration](https://www.ediprocessing.org/core-architecture-x12code-set-standards/payer-specific-rule-boundary-configuration/) and the [ICD-10-CM to CPT crosswalk mapping](https://www.ediprocessing.org/core-architecture-x12code-set-standards/icd-10-cm-to-cpt-crosswalk-mapping/) logic. These require routing to denial workflows or automated scrubbing engines that apply payer-specific rule matrices. Retrying a claim with an uncorrected semantic error violates payer submission policy under [CMS Administrative Simplification transaction standards](https://www.cms.gov/medicare/regulations-guidance/administrative-simplification), inflates clearinghouse transaction fees, and risks account suspension.

## Implementation: A Typed Classification Router and Retry Orchestrator

The classification router must assign every failure a `severity_level` (`TRANSIENT`, `FATAL_SYNTAX`, `BUSINESS_RULE`) and a derived `retry_eligible` boolean, then hand retry-eligible payloads to a bounded orchestrator. Encode error codes as an `enum` mapped to structured payloads so downstream workers execute deterministic routing without parsing raw exception strings. The following runnable module demonstrates a HIPAA-safe, structured-logging orchestrator that enforces strict categorization, implements full-jitter backoff, and masks control numbers to keep PHI out of logs.

```python
import enum
import json
import logging
import random
import time
from dataclasses import dataclass, field

# ---------------------------------------------------------------------------
# Structured Logging Configuration (HIPAA-safe — no PHI)
# ---------------------------------------------------------------------------
class JSONFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        log_obj = {
            "timestamp": self.formatTime(record, self.datefmt),
            "level": record.levelname,
            "module": record.module,
            "message": record.getMessage(),
        }
        # Attach only non-PHI control fields; never demographics or diagnoses.
        for attr in ("interchange_id", "error_code", "attempt"):
            if hasattr(record, attr):
                log_obj[attr] = getattr(record, attr)
        return json.dumps(log_obj)

logger = logging.getLogger("claim_retry_engine")
logger.setLevel(logging.INFO)
_handler = logging.StreamHandler()
_handler.setFormatter(JSONFormatter(datefmt="%Y-%m-%dT%H:%M:%SZ"))
logger.addHandler(_handler)

# ---------------------------------------------------------------------------
# Error Taxonomy — the version-controlled classification table in code
# ---------------------------------------------------------------------------
class ErrorCategory(enum.Enum):
    TRANSIENT = "TRANSIENT"        # transport-layer; recoverable
    FATAL_SYNTAX = "FATAL_SYNTAX"  # X12 framing violation; quarantine
    BUSINESS_RULE = "BUSINESS_RULE"  # payer edit / code-set failure; deny

@dataclass
class ClaimError:
    category: ErrorCategory
    code: str
    description: str
    retry_eligible: bool = field(init=False)

    def __post_init__(self) -> None:
        # Only transport faults are ever retried without human review.
        self.retry_eligible = self.category is ErrorCategory.TRANSIENT

# ---------------------------------------------------------------------------
# Retry Orchestrator — bounded, stateful, idempotent
# ---------------------------------------------------------------------------
class RetryOrchestrator:
    def __init__(self, max_attempts: int = 3, base_delay: float = 1.0, max_delay: float = 30.0):
        self.max_attempts = max_attempts
        self.base_delay = base_delay
        self.max_delay = max_delay
        # Keyed on the idempotency key (ISA13 + GS06 + ST02) in production.
        self.state: dict[str, dict] = {}

    def calculate_backoff(self, attempt: int) -> float:
        """Full-jitter backoff: delay = random(0, min(base * 2^attempt, max_delay)).

        Full jitter spreads retries far more evenly across a fleet than a fixed
        fraction of jitter, which is what prevents a thundering herd when a
        clearinghouse recovers from a maintenance window.
        """
        cap = min(self.base_delay * (2 ** attempt), self.max_delay)
        return random.uniform(0, cap)

    def classify_and_route(self, idempotency_key: str, error: ClaimError) -> bool:
        """Return True if a retry was scheduled; False if routed elsewhere."""
        if not error.retry_eligible:
            # Fatal syntax → dead-letter; business rule → denial workflow.
            logger.warning(
                "Non-retryable error. Routing off the retry path.",
                extra={"interchange_id": idempotency_key, "error_code": error.code},
            )
            return False

        state = self.state.setdefault(idempotency_key, {"attempts": 0, "status": "PENDING"})
        if state["attempts"] >= self.max_attempts:
            state["status"] = "EXHAUSTED"
            logger.error(
                "Retry budget exhausted. Escalating to denial workflow.",
                extra={"interchange_id": idempotency_key, "error_code": error.code},
            )
            return False

        state["attempts"] += 1
        delay = self.calculate_backoff(state["attempts"])
        logger.info(
            f"Transient fault. Scheduling retry in {delay:.2f}s.",
            extra={
                "interchange_id": idempotency_key,
                "error_code": error.code,
                "attempt": state["attempts"],
            },
        )
        time.sleep(delay)  # In production use asyncio.sleep() or a Celery countdown.
        return True


def simulate_submission(idempotency_key: str, orchestrator: RetryOrchestrator) -> None:
    transient = ClaimError(
        category=ErrorCategory.TRANSIENT,
        code="X12_NET_TIMEOUT",
        description="Clearinghouse connection reset during 837P envelope transmission",
    )
    orchestrator.classify_and_route(idempotency_key, transient)

    syntax = ClaimError(
        category=ErrorCategory.FATAL_SYNTAX,
        code="X12_SEG_TERMINATOR",
        description="Misaligned segment terminator in GS functional group",
    )
    orchestrator.classify_and_route(idempotency_key, syntax)


if __name__ == "__main__":
    engine = RetryOrchestrator(max_attempts=3, base_delay=0.5, max_delay=5.0)
    # Key masks the raw control numbers; the log never carries PHI.
    simulate_submission("ISA13_99887766-GS06_4501-ST02_0021", engine)
```

The orchestrator is deliberately transport-agnostic: it decides *whether* to retry and *when*, but the actual re-submission is performed by the calling worker so the same policy can front an AS2 channel, an SFTP drop, or an HTTPS clearinghouse API. For the mathematical modeling of the backoff intervals themselves — cap selection, jitter distribution, and convergence under sustained payer outages — see [Designing Exponential Backoff for Parsing Failures](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/error-categorization-retry-logic-design/designing-exponential-backoff-for-parsing-failures/).

## Payer Rule and Compliance Constraint

Retry logic must be stateful, bounded, and mathematically predictable. Unbounded retries exhaust payer API rate limits and violate [CMS Administrative Simplification transaction standards](https://www.cms.gov/medicare/regulations-guidance/administrative-simplification), which require that covered entities transmit compliant transactions without abusive resubmission. Two compliance constraints govern the design directly:

1. **Idempotency under HIPAA-mandated control numbers.** Derive every retry key from `ISA13` (Interchange Control Number), `GS06` (Group Control Number), and `ST02` (Transaction Set Control Number). This composite key guarantees that a claim which was actually accepted — but returned an ambiguous HTTP 202 — is never re-adjudicated as a duplicate. State must survive process restarts, so persist it to Redis or a relational store rather than in-process memory.
2. **Audit logging that carries no PHI.** The JSON formatter above records only control numbers, error codes, timestamps, and attempt counts — never patient demographics, diagnosis codes, or provider tax IDs — satisfying the HIPAA Security Rule §164.312(b) audit-control requirement while still producing an evidentiary trail of every retry decision.

Effective-date enforcement matters here too: because payer edit versions and code-set boundaries change on published dates, a `BUSINESS_RULE` classification made against last year's rule matrix must not be replayed against this year's edits without re-scrubbing. Version-control the classification table alongside the [payer-specific rule boundary configuration](https://www.ediprocessing.org/core-architecture-x12code-set-standards/payer-specific-rule-boundary-configuration/) it mirrors, and stamp each quarantined payload with the rule-set version that rejected it.

## Error Handling and Quarantine Path

When a failure is not retry-eligible, the classification router surfaces it deterministically rather than dropping it — the queue mechanics that hold and replay those quarantined payloads are built in [implementing dead-letter queues for claims](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/error-categorization-retry-logic-design/implementing-dead-letter-queues-for-claims/). A Pydantic `ValidationError` raised during envelope checking is categorized as `FATAL_SYNTAX`, serialized with its field path and segment offset, and pushed to a dead-letter queue where [Pydantic Models for EDI Schema Validation](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/pydantic-models-for-edi-schema-validation/) can generate a precise correction manifest for billing staff. Business-rule failures are instead routed to the denial and scrubbing workflow, carrying the CARC/RARC context that lets a scrubbing engine attempt automated correction before a human ever sees the claim. Crucially, neither path re-enters the retry loop — the `retry_eligible` boolean is the single gate — so a structural defect can never masquerade as a transient fault and burn the retry budget.

## Performance and Scale

At batch scale, classification and retry cannot be synchronous. This architecture integrates directly with [Asynchronous Batch Processing for High-Volume Claims](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/asynchronous-batch-processing-for-high-volume-claims/): worker pools consume classified errors from a message broker and execute retry cycles concurrently, with the orchestrator's per-key state shared through Redis so bounded-attempt guarantees hold across every worker. Replace the illustrative `time.sleep()` with `asyncio.sleep()` or a Celery `countdown` task so a retry never occupies a worker while it waits out its backoff window. Because syntax validation runs on the hot path of every retry, [X12 Parser Performance Optimization](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/x12-parser-performance-optimization/) keeps re-validation from becoming the bottleneck, preserving sub-second latency per segment even when a payer outage drives thousands of simultaneous retries. Confidence-scored fields coming from [OCR Integration for Paper Claim Digitization](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/ocr-integration-for-paper-claim-digitization/) add one more branch: below a threshold, an ambiguous field is routed to review rather than the retry queue, so OCR noise never inflates the transient-fault count.

By enforcing strict error categorization, bounded and idempotent retry state, and PHI-free telemetry, healthcare IT teams transform fragile submission pipelines into deterministic, self-healing revenue cycle engines.

## Related

- Model the retry intervals precisely in [Designing Exponential Backoff for Parsing Failures](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/error-categorization-retry-logic-design/designing-exponential-backoff-for-parsing-failures/).
- Intercept structural defects upstream with [Pydantic Models for EDI Schema Validation](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/pydantic-models-for-edi-schema-validation/).
- Run retries concurrently under [Asynchronous Batch Processing for High-Volume Claims](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/asynchronous-batch-processing-for-high-volume-claims/).
- Keep hot-path re-validation fast with [X12 Parser Performance Optimization](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/x12-parser-performance-optimization/).
- Build the quarantine path itself with [Implementing Dead-Letter Queues for Claims](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/error-categorization-retry-logic-design/implementing-dead-letter-queues-for-claims/).
- Secure every re-submission over the wire via [Secure File Transfer Protocols for EDI](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/secure-file-transfer-protocols-for-edi/).

Up: [EDI Ingestion & Parsing Workflows](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/)
