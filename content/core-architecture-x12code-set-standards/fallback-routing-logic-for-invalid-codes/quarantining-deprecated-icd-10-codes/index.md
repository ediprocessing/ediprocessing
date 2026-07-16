---
title: Quarantining Deprecated ICD-10 Codes
description: Detect and quarantine deprecated or invalid ICD-10-CM diagnosis codes on X12 837 claims in Python — effective-dated validity table, date-of-service checks, a research queue, and successor-code suggestions.
slug: quarantining-deprecated-icd-10-codes
type: article
breadcrumb: Quarantining Deprecated ICD-10 Codes
datePublished: 2026-07-16
dateModified: 2026-07-16
---
# Quarantining Deprecated ICD-10-CM Codes: Effective-Dated Validity, a Research Queue, and Successor Suggestions

**Problem:** the annual ICD-10-CM update takes effect October 1, deleting some codes and expanding others into more specific children, and an 837 claim carrying a code that was valid last year — or a non-billable header code like `E11` where a billable child such as `E11.9` is required — now hits the payer as an invalid diagnosis and comes back a `CARC 16`/`RARC N657` denial. Dropping those claims loses revenue; blocking them silently loses the audit trail. This guide shows the exact Python to validate `HI`-segment diagnosis codes against an effective-dated ICD-10-CM validity table at the claim's date of service, route deprecated or invalid codes to a research/quarantine queue with a disposition, and suggest successor codes. It is the code-set arm of [Fallback Routing Logic for Invalid Codes](https://www.ediprocessing.org/core-architecture-x12code-set-standards/fallback-routing-logic-for-invalid-codes/).

## Prerequisites

- [ ] Python 3.10+ (uses `@dataclass`, `X | None` unions, and `datetime.date` comparisons)
- [ ] The current and prior **ICD-10-CM** code sets with per-code `valid_from` / `valid_through` dates and a `billable` flag (CMS publishes the annual update with effective October 1)
- [ ] A successor/crosswalk map from deleted or expanded codes to their replacement(s)
- [ ] Parsed 837 claims exposing each 2300 `HI` diagnosis code and the claim's date of service (`DTP*472`)
- [ ] A quarantine/research queue keyed on the claim control number (`CLM01`) for correction and replay — see [Handling Unknown Payer IDs in Claim Routing](https://www.ediprocessing.org/core-architecture-x12code-set-standards/fallback-routing-logic-for-invalid-codes/handling-unknown-payer-ids-in-claim-routing/) for the same no-silent-drop pattern

## Spec Reference: ICD-10-CM Validity Dimensions

A diagnosis code can fail validation for three independent reasons; the disposition differs for each, which is why a single "invalid" flag is not enough.

| Dimension | Field | Failure signal | Disposition |
|---|---|---|---|
| Existence | code in table | Code not in any edition | Quarantine — unknown/typo, no successor |
| Effective window | `valid_from` / `valid_through` | DOS outside the code's active dates | Quarantine — deprecated; suggest successor |
| Billability | `billable` flag | Header/category code, not billable | Quarantine — needs a more specific child |
| Successor | crosswalk map | Deleted code has a replacement | Suggest successor code for re-coding |

The annual update is dated October 1: a code deleted in the FY2027 edition is still valid for a date of service of September 30, 2026 but invalid on October 1, 2026. Many expansions add laterality or specificity — a parent like `S52.5` splits into `S52.501`, `S52.502`, and so on — so the failing code often maps to *several* candidate successors, and the queue must present them rather than auto-pick one.

<figure class="diagram"><svg viewBox="0 0 880 270" role="img" aria-labelledby="icd-title icd-desc" xmlns="http://www.w3.org/2000/svg" aria-label="Routing an HI diagnosis code through validity checks into pass or quarantine" style="width:100%;height:auto;font-family:var(--ff-sans,system-ui,sans-serif)"><title id="icd-title">ICD-10-CM validity routing for an HI diagnosis code</title><desc id="icd-desc">An HI diagnosis code and the claim date of service enter three sequential checks. First, does the code exist in any edition; if not it is quarantined as unknown. Second, is the date of service inside the code's effective window; if not it is quarantined as deprecated with a successor suggestion. Third, is the code billable; a non-billable header code is quarantined as needing a more specific child. A code passing all three checks proceeds to the claim as valid.</desc><style>
.icd-box{fill:var(--c-paper,#fff);stroke:currentColor;stroke-width:1.5}
.icd-chk{fill:none;stroke:var(--c-accent,#4f46e5);stroke-width:2}
.icd-ok{fill:none;stroke:var(--c-ok,#15803d);stroke-width:2}
.icd-err{fill:none;stroke:var(--c-err,#be123c);stroke-width:2}
.icd-t{fill:currentColor;font-size:13px;font-weight:600}
.icd-s{fill:var(--c-ink-soft,#334155);font-size:11.5px}
.icd-flow{fill:none;stroke:currentColor;stroke-width:1.6;opacity:.6}
</style><defs><marker id="icd-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="currentColor"/></marker></defs>
<rect x="18" y="108" width="140" height="56" rx="6" class="icd-box"/>
<text x="88" y="132" class="icd-t" text-anchor="middle">HI code</text>
<text x="88" y="150" class="icd-s" text-anchor="middle">+ DOS</text>
<rect x="184" y="104" width="150" height="64" rx="6" class="icd-box icd-chk"/>
<text x="259" y="130" class="icd-t" text-anchor="middle">Exists?</text>
<text x="259" y="149" class="icd-s" text-anchor="middle">in any edition</text>
<line x1="158" y1="136" x2="182" y2="136" class="icd-flow" marker-end="url(#icd-arrow)"/>
<rect x="360" y="104" width="150" height="64" rx="6" class="icd-box icd-chk"/>
<text x="435" y="130" class="icd-t" text-anchor="middle">In window?</text>
<text x="435" y="149" class="icd-s" text-anchor="middle">DOS vs valid dates</text>
<line x1="334" y1="136" x2="358" y2="136" class="icd-flow" marker-end="url(#icd-arrow)"/>
<rect x="536" y="104" width="150" height="64" rx="6" class="icd-box icd-chk"/>
<text x="611" y="130" class="icd-t" text-anchor="middle">Billable?</text>
<text x="611" y="149" class="icd-s" text-anchor="middle">not a header code</text>
<line x1="510" y1="136" x2="534" y2="136" class="icd-flow" marker-end="url(#icd-arrow)"/>
<rect x="712" y="104" width="150" height="64" rx="6" class="icd-box icd-ok"/>
<text x="787" y="130" class="icd-t" text-anchor="middle">Valid</text>
<text x="787" y="149" class="icd-s" text-anchor="middle">proceed on claim</text>
<line x1="686" y1="136" x2="710" y2="136" class="icd-flow" marker-end="url(#icd-arrow)"/>
<rect x="300" y="204" width="470" height="52" rx="6" class="icd-box icd-err"/>
<text x="535" y="227" class="icd-t" text-anchor="middle">Quarantine / research queue</text>
<text x="535" y="245" class="icd-s" text-anchor="middle">unknown &#183; deprecated (+ successor) &#183; header code</text>
<path d="M259 168 L259 230 L298 230" class="icd-flow" marker-end="url(#icd-arrow)"/>
<path d="M435 168 L435 202" class="icd-flow" marker-end="url(#icd-arrow)"/>
<path d="M611 168 L611 230 L772 230" class="icd-flow" marker-end="url(#icd-arrow)"/>
</svg><figcaption class="icd-s" style="text-align:center;font-size:.85rem;color:var(--c-muted,#64748b)">Each check routes a failing diagnosis to the research queue with a distinct disposition — unknown, deprecated (with successor), or non-billable header — instead of dropping the claim.</figcaption></figure>

## Step-by-Step Implementation

### Step 1 — Model the effective-dated ICD-10-CM entry and validity outcome

Each code entry carries its active window and billable flag. Represent the validation outcome as an enum-like disposition so downstream routing branches on cause, not on a boolean. Log only diagnosis codes and control numbers — a diagnosis is PHI when tied to a patient, so never log it alongside a member ID (HIPAA §164.312(b)).

```python
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import date
from enum import Enum

logging.basicConfig(format="%(asctime)s | %(levelname)s | %(name)s | %(message)s")
logger = logging.getLogger("icd10.validity")


class Disposition(str, Enum):
    VALID = "valid"
    UNKNOWN = "unknown"
    DEPRECATED = "deprecated"
    NOT_BILLABLE = "not_billable"


@dataclass(frozen=True, slots=True)
class Icd10Entry:
    code: str
    valid_from: date
    valid_through: date | None   # None = still active
    billable: bool


@dataclass(frozen=True, slots=True)
class ValidityResult:
    code: str
    disposition: Disposition
    successors: tuple[str, ...] = ()
```

### Step 2 — Validate one diagnosis code against the date of service

Run existence, effective-window, and billability checks in order. The window check uses inclusive `valid_from` and, when present, `valid_through`; the October 1 boundary falls out naturally from the dated entries. When a deprecated code has a crosswalk entry, attach the candidate successors rather than choosing one.

```python
def validate_code(
    code: str,
    dos: date,
    table: dict[str, Icd10Entry],
    successors: dict[str, tuple[str, ...]],
) -> ValidityResult:
    entry = table.get(code)
    if entry is None:
        return ValidityResult(code, Disposition.UNKNOWN, successors.get(code, ()))

    active = entry.valid_from <= dos and (
        entry.valid_through is None or dos <= entry.valid_through)
    if not active:
        return ValidityResult(code, Disposition.DEPRECATED, successors.get(code, ()))

    if not entry.billable:
        # Header/category code — needs a more specific billable child.
        return ValidityResult(code, Disposition.NOT_BILLABLE, successors.get(code, ()))

    return ValidityResult(code, Disposition.VALID)
```

### Step 3 — Screen every HI diagnosis on a claim and route failures to quarantine

Walk the 2300 `HI` diagnosis list, collect any non-`VALID` results, and if the claim has one or more failures route the whole claim to the research queue keyed on `CLM01` — never drop it, and never let one bad diagnosis silently strip a code from the claim.

```python
@dataclass(slots=True)
class QuarantinedClaim:
    clm01: str
    dos: date
    problems: list[ValidityResult] = field(default_factory=list)


def screen_claim(
    clm01: str,
    dos: date,
    hi_codes: list[str],
    table: dict[str, Icd10Entry],
    successors: dict[str, tuple[str, ...]],
) -> QuarantinedClaim | None:
    """Return a quarantine record if any HI diagnosis fails validation, else None."""
    problems = [
        r for code in hi_codes
        if (r := validate_code(code, dos, table, successors)).disposition
        is not Disposition.VALID
    ]
    if not problems:
        return None

    for r in problems:
        logger.warning("quarantine | clm01=%s | code=%s | disposition=%s | successors=%s",
                       clm01, r.code, r.disposition.value, ",".join(r.successors) or "-")
    return QuarantinedClaim(clm01=clm01, dos=dos, problems=problems)
```

### Step 4 — Persist to the research queue with a disposition and successor hints

The queue record holds enough for a coder to re-code: the failing code, why it failed, and the candidate successors. Persist keyed on `CLM01` so the corrected claim replaces the original rather than duplicating it.

```python
def enqueue_research(claim: QuarantinedClaim) -> dict[str, object]:
    """Build the research-queue payload; persist to your queue/table by CLM01."""
    record = {
        "clm01": claim.clm01,
        "dos": claim.dos.isoformat(),
        "items": [
            {
                "code": p.code,
                "disposition": p.disposition.value,
                "suggested_successors": list(p.successors),
            }
            for p in claim.problems
        ],
        "status": "awaiting_recode",
    }
    logger.info("research queue | clm01=%s | items=%d", claim.clm01, len(claim.problems))
    # ... upsert into quarantine table / queue keyed on clm01 for correct-then-replay ...
    return record
```

## Verification

Exercise the three failure dispositions and a clean pass with de-identified codes and a dated table straddling the October 1 boundary.

```python
from datetime import date

table = {
    "E11.9":  Icd10Entry("E11.9",  date(2015, 10, 1), None, billable=True),
    "E11":    Icd10Entry("E11",    date(2015, 10, 1), None, billable=False),   # header
    "S52.5":  Icd10Entry("S52.5",  date(2015, 10, 1), date(2026, 9, 30), False),  # expanded
}
successors = {"S52.5": ("S52.501A", "S52.502A", "S52.509A")}

# Clean billable code on a valid DOS -> no quarantine.
assert screen_claim("CLM-1", date(2026, 7, 16), ["E11.9"], table, successors) is None

# Header code -> NOT_BILLABLE.
q = screen_claim("CLM-2", date(2026, 7, 16), ["E11"], table, successors)
assert q.problems[0].disposition is Disposition.NOT_BILLABLE

# Expanded code used after Oct 1, 2026 -> DEPRECATED with successors.
q = screen_claim("CLM-3", date(2026, 10, 2), ["S52.5"], table, successors)
assert q.problems[0].disposition is Disposition.DEPRECATED
assert "S52.501A" in q.problems[0].successors
```

Expected structured log, diagnoses present but never tied to a patient identifier:

```text
2026-07-16 13:11:42 | WARNING | icd10.validity | quarantine | clm01=CLM-3 | code=S52.5 | disposition=deprecated | successors=S52.501A,S52.502A,S52.509A
2026-07-16 13:11:42 | INFO    | icd10.validity | research queue | clm01=CLM-3 | items=1
```

## Common Gotchas

- **Ignoring the October 1 effective boundary.** ICD-10-CM updates annually on October 1. A code deleted in the new edition is still valid for a date of service on or before September 30, so validate on the claim's date of service against dated entries — a flat "current codes only" set falsely denies last fiscal year's claims. Watch payer grace-period policies that briefly accept the prior edition.
- **Treating specificity/laterality expansions as a 1:1 map.** When a parent splits into laterality- or specificity-specific children, one deprecated code maps to several successors. Present the candidates for coder review; auto-selecting a successor mis-codes the diagnosis.
- **Accepting non-billable header codes.** A category/header code (e.g. `E11`) exists in the table but is not billable — it needs a more specific child. Check the `billable` flag separately from existence, or these pass "code exists" and still deny at the payer.
- **Dropping claims instead of quarantining.** Silently stripping a bad diagnosis or discarding the claim loses revenue and the audit trail. Route to the research queue keyed on `CLM01` with a disposition so the claim is corrected and replayed, mirroring the invalid-code fallback pattern.

## Related

- Parent guide: [Fallback Routing Logic for Invalid Codes](https://www.ediprocessing.org/core-architecture-x12code-set-standards/fallback-routing-logic-for-invalid-codes/) — the broader no-silent-drop routing model this validity check feeds.
- [Handling Unknown Payer IDs in Claim Routing](https://www.ediprocessing.org/core-architecture-x12code-set-standards/fallback-routing-logic-for-invalid-codes/handling-unknown-payer-ids-in-claim-routing/) — the same quarantine-and-replay pattern applied to unresolvable payer identifiers.
- [ICD-10-CM to CPT Crosswalk Mapping](https://www.ediprocessing.org/core-architecture-x12code-set-standards/icd-10-cm-to-cpt-crosswalk-mapping/) — the crosswalk layer that consumes only the diagnosis codes this check confirms are valid and billable.

For the annual update files see the [CMS ICD-10-CM code set](https://www.cms.gov/medicare/coding-billing/icd-10-codes) reference; the diagnosis code set is a HIPAA-adopted standard, and audit logging of dispositions follows [HHS HIPAA Security Guidance](https://www.hhs.gov/hipaa/for-professionals/security/guidance/index.html).

Up: [Fallback Routing Logic for Invalid Codes](https://www.ediprocessing.org/core-architecture-x12code-set-standards/fallback-routing-logic-for-invalid-codes/)
