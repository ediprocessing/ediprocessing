---
title: Denial Analytics & Reporting
description: Aggregate parsed 835/CARC denial data into a de-identified warehouse and KPIs — denial rate, first-pass resolution, dollars at risk, days-to-appeal — with PHI-safe pandas reporting under HIPAA §164.514.
slug: denial-analytics-and-reporting
type: guide
breadcrumb: Denial Analytics & Reporting
datePublished: 2026-07-16
dateModified: 2026-07-16
---
# Denial Analytics & Reporting

A denial that is worked but never counted is a process failure that will recur next month. Revenue cycle leaders, healthcare IT teams, and the Python automation engineers who own the remittance pipeline all need the same thing from denial data: not a queue of individual claims to rework, but an aggregate signal that tells them *which payer, which reason code, and which service line* is bleeding reimbursement — and whether last quarter's process fix actually moved the number. That signal only exists if the parsed 835 remittance stream is landed in a structured, query-able store and rolled up into a small set of trustworthy KPIs. This section covers the analytics layer of the [Denial Management & Appeals Automation](https://www.ediprocessing.org/denial-management-appeals-automation/) architecture: the warehouse model that turns `CLP` and `CAS` segments into facts, the KPI definitions that survive an audit, and the de-identification boundary that keeps the whole reporting surface outside the scope of PHI. Get the model right and denial management stops being reactive firefighting; get it wrong and you produce dashboards that quietly double-count adjustments and drive the wrong fixes.

## Architectural Placement: Downstream of Adjudication, Upstream of Process Change

Denial analytics sits at the far end of the revenue cycle. It consumes the electronic remittance advice that payers return after adjudication — the same [X12 835 remittance structure](https://www.ediprocessing.org/core-architecture-x12code-set-standards/x12-835-remittance-structure-breakdown/) whose `CLP` claim-payment loops and `CAS` adjustment segments carry every reason a dollar was not paid — and it consumes the routing decisions made by the [CARC/RARC denial routing](https://www.ediprocessing.org/denial-management-appeals-automation/carc-rarc-denial-routing/) engine. Nothing downstream of analytics is a machine: the outputs are read by humans who change payer contracts, retrain coders, and re-scope scrubbing rules. Because the audience is people and trend lines rather than per-claim workflows, the analytics store is built on aggregate, de-identified data by design, and it is the one place in the pipeline where individual claim identity is deliberately dissolved into cohorts.

<figure class="diagram"><svg viewBox="0 0 960 430" role="img" aria-labelledby="da-title da-desc" aria-label="Data flow from 835 remittance events through a de-identified denial warehouse to a KPI dashboard" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;font-family:var(--ff-sans,system-ui,sans-serif)"><title id="da-title">Denial analytics data flow: 835 events to warehouse to KPI dashboard</title><desc id="da-desc">Parsed 835 remittance events carrying CLP and CAS segments flow into a parse-and-de-identify stage that strips direct identifiers under HIPAA section 164.514. That stage loads a denial fact table whose grain is one row per claim keyed on CLP01. Four conformed dimensions — payer, CARC reason code, service line, and calendar date — join to the fact table. A pandas group-by aggregation reads the fact and dimensions and emits a KPI dashboard reporting denial rate, first-pass resolution rate, dollars at risk, and days-to-appeal, all as payer and reason-code cohorts with no member identifiers in the output.</desc><style>
.da-box{fill:var(--c-paper,#fff);stroke:currentColor;stroke-width:1.5;opacity:.94}
.da-src{fill:none;stroke:var(--c-accent,#4f46e5);stroke-width:2}
.da-fact{fill:none;stroke:var(--c-brand,#0f766e);stroke-width:2}
.da-dim{fill:none;stroke:var(--c-ink-soft,#334155);stroke-width:1.5}
.da-ok{fill:none;stroke:var(--c-ok,#15803d);stroke-width:2}
.da-t{fill:currentColor;font-size:15px;font-weight:600}
.da-s{fill:var(--c-ink-soft,#334155);font-size:12px;font-weight:500}
.da-cap{fill:currentColor;font-size:12.5px;font-weight:700;letter-spacing:.04em}
.da-flow{fill:none;stroke:currentColor;stroke-width:1.8;opacity:.55}
.da-flow-dim{fill:none;stroke:var(--c-ink-soft,#334155);stroke-width:1.5;opacity:.6}
.da-lbl{fill:currentColor;font-size:12px;font-weight:700;letter-spacing:.03em}
</style><defs><marker id="da-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="currentColor"/></marker><marker id="da-arrow-dim" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--c-ink-soft,#334155)"/></marker></defs>
<text x="97" y="40" class="da-cap" text-anchor="middle">SOURCE</text>
<rect x="18" y="54" width="158" height="70" rx="8" class="da-box da-src"/><text x="97" y="82" class="da-t" text-anchor="middle">835 events</text><text x="97" y="102" class="da-s" text-anchor="middle">CLP · CAS · SVC</text>
<rect x="210" y="54" width="168" height="70" rx="8" class="da-box da-src"/><text x="294" y="82" class="da-t" text-anchor="middle">Parse + de-identify</text><text x="294" y="102" class="da-s" text-anchor="middle">§164.514 · strip PHI</text>
<line x1="176" y1="89" x2="206" y2="89" class="da-flow" marker-end="url(#da-arrow)"/>
<text x="490" y="40" class="da-cap" text-anchor="middle">WAREHOUSE</text>
<rect x="412" y="54" width="170" height="70" rx="8" class="da-box da-fact"/><text x="497" y="82" class="da-t" text-anchor="middle">denial_fact</text><text x="497" y="102" class="da-s" text-anchor="middle">grain: claim (CLP01)</text>
<line x1="378" y1="89" x2="408" y2="89" class="da-flow" marker-end="url(#da-arrow)"/>
<rect x="612" y="54" width="150" height="70" rx="8" class="da-box da-fact"/><text x="687" y="82" class="da-t" text-anchor="middle">pandas</text><text x="687" y="102" class="da-s" text-anchor="middle">groupby + agg</text>
<line x1="582" y1="89" x2="608" y2="89" class="da-flow" marker-end="url(#da-arrow)"/>
<text x="868" y="40" class="da-cap" text-anchor="middle">DASHBOARD</text>
<rect x="784" y="54" width="158" height="70" rx="8" class="da-box da-ok"/><text x="863" y="82" class="da-t" text-anchor="middle">KPI dashboard</text><text x="863" y="102" class="da-s" text-anchor="middle">payer · CARC cohorts</text>
<line x1="762" y1="89" x2="780" y2="89" class="da-flow" marker-end="url(#da-arrow)"/>
<text x="497" y="238" class="da-cap" text-anchor="middle">CONFORMED DIMENSIONS</text>
<rect x="40" y="256" width="150" height="58" rx="8" class="da-box da-dim"/><text x="115" y="282" class="da-t" text-anchor="middle">payer</text><text x="115" y="300" class="da-s" text-anchor="middle">N1 · payer id</text>
<rect x="270" y="256" width="150" height="58" rx="8" class="da-box da-dim"/><text x="345" y="282" class="da-t" text-anchor="middle">CARC</text><text x="345" y="300" class="da-s" text-anchor="middle">group + reason</text>
<rect x="500" y="256" width="150" height="58" rx="8" class="da-box da-dim"/><text x="575" y="282" class="da-t" text-anchor="middle">service line</text><text x="575" y="300" class="da-s" text-anchor="middle">SVC01 · CPT</text>
<rect x="730" y="256" width="150" height="58" rx="8" class="da-box da-dim"/><text x="805" y="282" class="da-t" text-anchor="middle">date</text><text x="805" y="300" class="da-s" text-anchor="middle">remit month</text>
<path d="M115 256 L115 200 L440 200 L470 124" class="da-flow-dim" marker-end="url(#da-arrow-dim)"/>
<path d="M345 256 L345 214 L484 214 L488 124" class="da-flow-dim" marker-end="url(#da-arrow-dim)"/>
<path d="M575 256 L575 214 L510 214 L506 124" class="da-flow-dim" marker-end="url(#da-arrow-dim)"/>
<path d="M805 256 L805 200 L560 200 L524 124" class="da-flow-dim" marker-end="url(#da-arrow-dim)"/>
</svg><figcaption class="da-s" style="text-align:center;font-size:.85rem;color:var(--c-muted,#64748b)">De-identification happens on the way <em>into</em> the warehouse, so every downstream aggregation — and the dashboard itself — operates only on cohorts keyed on <code>CLP01</code>, never on member identifiers.</figcaption></figure>

## The Denial Warehouse Model

The reporting store is a classic star schema. A single fact table, `denial_fact`, holds one row per adjudicated claim line at the grain of the claim payment loop — keyed on `CLP01`, the payer's claim control number echoed from the original [837P submission](https://www.ediprocessing.org/core-architecture-x12code-set-standards/x12-837p-segment-architecture-guide/). Each fact row carries the measurable, additive quantities: `CLP03` billed charge, `CLP04` paid amount, and the adjustment dollars extracted from the `CAS` segments. Around the fact sit four conformed dimensions that every KPI slices by.

- **Payer** — derived from the `N1` payer loop and normalized to a stable internal payer key so that a payer's several clearinghouse aliases collapse to one cohort. Without this normalization, denial-rate-by-payer fragments and no single payer ever looks like the outlier it is.
- **CARC** — the Claim Adjustment Reason Code and its group code (`CAS01`: `CO` contractual, `PR` patient responsibility, `OA` other adjustment, `PI` payer initiated). The group code is decisive: `PR` amounts are patient responsibility, not denials, and must be kept out of the denial numerator.
- **Service line** — the `SVC01` procedure identifier (the CPT/HCPCS code) so denials can be traced to a specific procedure, modifier, or specialty rather than a whole claim.
- **Date** — the remittance production date from the `BPR16`/`DTM` values, rolled to a month grain for trend reporting.

Denormalizing these four attributes onto every fact row at load time — rather than joining at query time — is what keeps the aggregation code trivial and fast. The fact table is append-only and immutable per remittance: a corrected claim produces a *new* `835` with its own `CLP01`-scoped row, and reversals (`CLP02 = 22`) are stored as signed adjustments rather than deletes, so the ledger reconciles to the penny and remains auditable.

## Core KPI Specification

Every KPI below is defined once, in code, against a named source element — never re-derived ad hoc in a BI tool where two analysts will compute "denial rate" two different ways. The denominator discipline is the single most important column in this table: a denial rate whose denominator is service *lines* one week and billed *claims* the next is worse than no metric at all.

| KPI | Formula | Source field(s) |
|---|---|---|
| Denial rate | `denied_claims / adjudicated_claims` | `CLP02 = 4` (denied) counted over distinct `CLP01` |
| First-pass resolution rate | `first_pass_paid / total_submitted` | `CLP02 = 1` on the **first** `835` for a `CLP01`, no prior denial |
| Denial $ at risk | `Σ CAS03 where CAS01 in {CO, PI}` | `CAS03` adjustment amount, grouped by `CAS01` |
| Days-to-appeal | `appeal_filed_date − remit_production_date` | `BPR16` / `DTM` remit date, appeal-log timestamp |
| Denial $ recovery rate | `recovered_$ / denied_$_at_risk` | paid `CLP04` on resubmission ÷ prior `CAS03` |

Two definitions deserve emphasis. **First-pass resolution rate** measures how often a claim is paid cleanly on its first adjudication with no denial and no rework — it is the leading indicator of scrubbing quality, and it must be computed on the *first* remittance for a claim, because a claim that is denied, appealed, and later paid is a first-pass failure no matter how it ends. **Days-to-appeal** is a timeliness metric that feeds directly into the [timely-filing appeal deadline](https://www.ediprocessing.org/denial-management-appeals-automation/automated-appeal-letter-generation/) tracking: a rising days-to-appeal against a payer with a 90-day appeal window is an early warning that recoverable dollars are about to expire unworked.

## Implementation: A PHI-Safe Denial-Rate-by-Payer Report

The reporting job reads a de-identified denial DataFrame — one row per claim, direct identifiers already stripped at load — and produces an aggregate report with no member-level rows in the output. The function below computes denial rate and dollars at risk by payer, logs only aggregate row counts (never a claim or member identifier), and returns a tidy frame suitable for a dashboard or a scheduled email. Notice that the *input* frame carries a hashed `claim_token` in place of `CLP01` and has no name, member ID, or date of birth at all: de-identification is an ingestion-time guarantee, not something the report has to remember to do.

```python
from __future__ import annotations

import logging
from dataclasses import dataclass

import pandas as pd

# Structured, PHI-free logging — records only aggregate shape, never a row.
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)
logger = logging.getLogger("denial.analytics")

# CAS01 claim adjustment group codes that count as a denied/withheld dollar.
DENIAL_GROUP_CODES: frozenset[str] = frozenset({"CO", "PI"})  # PR = patient resp.
DENIED_STATUS: int = 4  # CLP02 = 4 -> claim denied


@dataclass(frozen=True)
class DenialReport:
    """Immutable, aggregate-only result. No claim- or member-level rows."""

    by_payer: pd.DataFrame
    total_claims: int
    total_denied: int


def build_denial_report(denials: pd.DataFrame) -> DenialReport:
    """Aggregate a de-identified denial DataFrame into a payer-cohort report.

    Expected columns (all de-identified upstream under §164.514):
        claim_token   : str  -> salted hash of CLP01, NOT the raw control no.
        payer_key      : str  -> normalized payer cohort
        clp02_status   : int  -> 835 claim status code
        cas01_group    : str  -> CO / PR / OA / PI
        cas03_amount   : float-> adjustment dollars (>= 0)
        clp03_charge   : float-> billed charge
    """
    required = {
        "claim_token", "payer_key", "clp02_status",
        "cas01_group", "cas03_amount", "clp03_charge",
    }
    missing = required - set(denials.columns)
    if missing:
        raise ValueError(f"de-identified frame missing columns: {sorted(missing)}")

    # A claim is "denied" once, even if it carries several CAS lines.
    claim_status = (
        denials.groupby(["payer_key", "claim_token"], observed=True)["clp02_status"]
        .max()  # any denied status on the claim marks the claim denied
        .reset_index()
    )
    claim_status["is_denied"] = claim_status["clp02_status"].eq(DENIED_STATUS)

    # Denominator = distinct billed CLAIMS per payer, not CAS lines.
    per_payer_claims = (
        claim_status.groupby("payer_key", observed=True)
        .agg(adjudicated_claims=("claim_token", "nunique"),
             denied_claims=("is_denied", "sum"))
    )

    # Dollars at risk = sum of CO/PI adjustment amounts only.
    at_risk = (
        denials[denials["cas01_group"].isin(DENIAL_GROUP_CODES)]
        .groupby("payer_key", observed=True)["cas03_amount"]
        .sum()
        .rename("denial_dollars_at_risk")
    )

    by_payer = per_payer_claims.join(at_risk).fillna({"denial_dollars_at_risk": 0.0})
    by_payer["denial_rate"] = (
        by_payer["denied_claims"] / by_payer["adjudicated_claims"]
    ).round(4)
    by_payer = by_payer.sort_values("denial_dollars_at_risk", ascending=False)

    report = DenialReport(
        by_payer=by_payer.reset_index(),
        total_claims=int(by_payer["adjudicated_claims"].sum()),
        total_denied=int(by_payer["denied_claims"].sum()),
    )
    # Log aggregate shape only — safe under §164.312(b) audit controls.
    logger.info(
        "denial report built | payers=%d | claims=%d | denied=%d",
        len(by_payer), report.total_claims, report.total_denied,
    )
    return report
```

The two grouping passes are deliberate. The first collapses many `CAS` lines down to a single denied/paid status per `CLP01` so a claim with four adjustment segments is counted as *one* denied claim, not four. The second sums adjustment dollars across every `CAS` line, because a claim's dollars at risk genuinely is the sum of its contractual and payer-initiated withholds. Conflating those two grains — counting `CAS` rows in the denial-rate numerator — is the most common way a denial dashboard inflates its own numbers, and it is exactly the double-counting trap the [pandas KPI computation guide](https://www.ediprocessing.org/denial-management-appeals-automation/denial-analytics-and-reporting/computing-denial-rate-kpis-with-pandas/) walks through step by step.

## Cohorting by Payer and Reason Code

A single organization-wide denial rate is nearly useless for driving change; the actionable unit is the cohort. Slicing by `payer_key` × `cas01_group` × top-N `CARC` surfaces the specific pathology — for example, a spike in `CO-197` (precertification absent) concentrated in one payer and one service line points at a prior-authorization workflow gap, while `CO-16` (missing information) scattered across payers points at a scrubbing rule that never fired upstream. Pivoting the fact table into a payer-by-CARC matrix and ranking cells by dollars at risk turns a flat denial list into a prioritized worklist. Those same reason-code groupings are the taxonomy the [CARC/RARC routing engine](https://www.ediprocessing.org/denial-management-appeals-automation/carc-rarc-denial-routing/) uses to dispatch denials to auto-correction versus human appeal, so the analytics cohorts and the routing rules share one code-set definition — and analytics closes the loop by measuring whether each routing rule actually reduced its cohort's denial rate. The upstream [error categorization taxonomy](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/error-categorization-retry-logic-design/) provides the complementary view for pre-submission rejections, so a full denial picture stitches `277CA` rejection cohorts to `835` denial cohorts.

## Compliance: De-Identification and Retention

Because denial analytics reports on aggregate cohorts, the entire surface can and should operate on de-identified data, which removes it from most PHI handling obligations under the HIPAA Privacy Rule. The governing standard is [HIPAA §164.514](https://www.hhs.gov/hipaa/for-professionals/privacy/special-topics/de-identification/index.html): the **Safe Harbor** method requires removing all eighteen identifier categories — names, member IDs, full dates finer than year, geographic subdivisions smaller than state, and the rest — while the **Expert Determination** method permits a statistician to certify a very small re-identification risk. The ingestion job that loads `denial_fact` must implement one of these: replace `CLP01` with a salted, keyed hash (`claim_token`) so claims still correlate across remittances without exposing the raw control number, generalize service dates to the month, and drop patient demographics entirely. The report output must never regain row-level identity — enforce a minimum cell size (suppress any payer or service-line cohort with fewer than, say, 11 claims) so a small cohort cannot single out an individual.

Two operational constraints follow. First, keep the de-identification key material and the analytics store in separate trust boundaries; if the hashing salt and the warehouse ever co-locate, re-identification becomes trivial and the Safe Harbor claim collapses. Second, set an explicit retention policy: source `835` files that still contain PHI live under the covered entity's records-retention schedule (commonly six years under HIPAA §164.316(b)(2) for required documentation), but the de-identified aggregates can be retained indefinitely for trend analysis precisely because they are no longer PHI. Document which store is which, and never let a de-identified dashboard silently accrete raw identifiers through a well-meaning "drill-to-claim" feature.

## Performance and Scale

At the volume a mid-size billing operation generates — millions of claim lines a year — the aggregation must not re-read the whole history on every dashboard refresh. Partition `denial_fact` by remittance month and pre-aggregate the KPI cohorts into a small rollup table on each nightly load, so the dashboard queries thousands of cohort rows rather than millions of fact rows. In pandas, cast `payer_key` and `cas01_group` to the `category` dtype (as the `observed=True` group-bys above assume) to cut memory and speed the group-by; for datasets that outgrow memory, push the same star-schema aggregation into DuckDB or the warehouse SQL engine and let pandas consume the already-reduced result. Because the incremental load is append-only per month, the expensive full re-aggregation is only ever needed when a KPI *definition* changes — at which point versioning the KPI formulas alongside the code, exactly as the definitions table above prescribes, lets you recompute history deterministically.

By landing parsed `835`/`CAS` data in a de-identified star schema, defining every KPI once against a named source element, and cohorting by payer and reason code, denial analytics converts a stream of individual rejections into the small set of trend lines that actually drive process change — without ever putting PHI on a dashboard.

## Related

- Compute the metrics end to end in [Computing Denial-Rate KPIs with pandas](https://www.ediprocessing.org/denial-management-appeals-automation/denial-analytics-and-reporting/computing-denial-rate-kpis-with-pandas/).
- Track denial rates over time and catch upticks in [Visualizing Denial Trends by Payer](https://www.ediprocessing.org/denial-management-appeals-automation/denial-analytics-and-reporting/visualizing-denial-trends-by-payer/).
- Route each reason-code cohort to correction or appeal with the [CARC/RARC Denial Routing](https://www.ediprocessing.org/denial-management-appeals-automation/carc-rarc-denial-routing/) engine.
- Trace the `CLP`/`CAS` source elements back to the [X12 835 Remittance Structure Breakdown](https://www.ediprocessing.org/core-architecture-x12code-set-standards/x12-835-remittance-structure-breakdown/).
- Stitch pre-submission rejections into the denial picture via the [Error Categorization & Retry Logic Design](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/error-categorization-retry-logic-design/) taxonomy.

Up: [Denial Management & Appeals Automation](https://www.ediprocessing.org/denial-management-appeals-automation/)
