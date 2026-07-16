---
title: Integrating Tesseract OCR for Medical Claim Forms
description: Step-by-step guide to building a memory-safe, HIPAA-compliant Tesseract OCR pipeline that digitizes CMS-1500 and UB-04 paper claims into EDI-ready fields for X12 837 handoff.
slug: integrating-tesseract-ocr-for-medical-claim-forms
type: article
breadcrumb:
  - name: EDI Ingestion & Parsing Workflows
    url: /edi-ingestion-parsing-workflows/
  - name: OCR Integration for Paper Claim Digitization
    url: /edi-ingestion-parsing-workflows/ocr-integration-for-paper-claim-digitization/
  - name: Integrating Tesseract OCR for Medical Claim Forms
    url: /edi-ingestion-parsing-workflows/ocr-integration-for-paper-claim-digitization/integrating-tesseract-ocr-for-medical-claim-forms/
datePublished: 2025-09-18
dateModified: 2026-07-01
---

<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": ["Article", "TechArticle"],
      "headline": "Integrating Tesseract OCR for Medical Claim Forms",
      "description": "Step-by-step guide to building a memory-safe, HIPAA-compliant Tesseract OCR pipeline that digitizes CMS-1500 and UB-04 paper claims into EDI-ready fields for X12 837 handoff.",
      "datePublished": "2025-09-18",
      "dateModified": "2026-07-01",
      "author": {"@type": "Organization", "name": "EDI Processing"},
      "publisher": {"@type": "Organization", "name": "EDI Processing"},
      "proficiencyLevel": "Expert",
      "dependencies": "Python 3.10+, Tesseract 5.x, pytesseract/tesserocr, OpenCV, Pillow, Pydantic v2"
    },
    {
      "@type": "HowTo",
      "name": "Digitize a CMS-1500 paper claim with Tesseract OCR",
      "description": "Convert a scanned CMS-1500 or UB-04 form into validated, EDI-ready claim fields using a memory-bounded Tesseract pipeline.",
      "step": [
        {"@type": "HowToStep", "name": "Normalize the scan", "text": "Resample to 300 DPI grayscale and apply adaptive thresholding before OCR."},
        {"@type": "HowToStep", "name": "Extract fields by coordinate", "text": "Run --psm 6 with image_to_data over known ROI boxes and filter by confidence."},
        {"@type": "HowToStep", "name": "Validate the payload", "text": "Coerce extracted tokens into a Pydantic model enforcing NPI, ICD-10, and CPT patterns."},
        {"@type": "HowToStep", "name": "Hand off to X12", "text": "Strip ICD-10 decimals and map fields to 837P/837I loops before transmission."}
      ]
    },
    {
      "@type": "BreadcrumbList",
      "itemListElement": [
        {"@type": "ListItem", "position": 1, "name": "EDI Ingestion & Parsing Workflows", "item": "/edi-ingestion-parsing-workflows/"},
        {"@type": "ListItem", "position": 2, "name": "OCR Integration for Paper Claim Digitization", "item": "/edi-ingestion-parsing-workflows/ocr-integration-for-paper-claim-digitization/"},
        {"@type": "ListItem", "position": 3, "name": "Integrating Tesseract OCR for Medical Claim Forms", "item": "/edi-ingestion-parsing-workflows/ocr-integration-for-paper-claim-digitization/integrating-tesseract-ocr-for-medical-claim-forms/"}
      ]
    }
  ]
}
</script>

# Integrating Tesseract OCR for Medical Claim Forms

**The task:** turn a scanned CMS-1500 or UB-04 paper claim into structured, EDI-ready fields — patient name, DOB, NPI, ICD-10 diagnosis codes, and CPT/HCPCS service lines — without OOM-killing a containerized worker or leaking PHI into logs, so the result can be serialized into an X12 837 for clearinghouse submission. This page walks the exact preprocessing, coordinate extraction, and validation steps for that hand-off. For the wider architectural framing of scanned-document ingestion, start from the parent [OCR Integration for Paper Claim Digitization](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/ocr-integration-for-paper-claim-digitization/) guide.

## Prerequisites

- [ ] Python 3.10+ (uses `match`-free typed code; `field_validator` from Pydantic v2)
- [ ] Tesseract 5.x installed with `TESSDATA_PREFIX` pointing at `tessdata_best` (LSTM models materially outperform legacy on form micro-print)
- [ ] `pytesseract` for prototyping and `tesserocr` (`PyTessBaseAPI`) for memory-bound production runs
- [ ] `opencv-python` and `Pillow` for preprocessing; `numpy` for memory-mapped page arrays
- [ ] `pydantic>=2.5` for the claim schema, `psutil` for RSS monitoring during batch runs
- [ ] ASC X12N 005010X222A1 (837P) / 005010X223A2 (837I) implementation guide for the downstream field mapping
- [ ] A clearinghouse or direct-payer SFTP/AS2 credential set (see [Configuring SFTP for HIPAA-Compliant EDI Transfers](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/secure-file-transfer-protocols-for-edi/configuring-sftp-for-hipaa-compliant-edi-transfers/))

## Spec Reference: Fields Extracted per Form

The extraction targets a fixed set of CMS-1500 (837P) boxes. Coordinates are supplied as a `(x, y, w, h)` ROI map calibrated to the 300 DPI normalized scan.

<div style="overflow-x:auto">

| CMS-1500 box | Field | Extraction pattern | 837 target |
|---|---|---|---|
| 2 | Patient name | free text, max 50 chars | `NM1*IL` (loop 2010BA) |
| 3 | Date of birth | `MM/DD/YYYY` | `DMG02` |
| 21 | ICD-10-CM diagnosis | `[A-Z]\d{2}\.[A-Z0-9]{1,4}` | `HI` (loop 2300) |
| 24D | CPT/HCPCS + modifier | `\d{4}[0-9A-Z]` | `SV1` (loop 2400) |
| 33a | Billing provider NPI | `\d{10}` | `NM1*85` (loop 2010AA) |

</div>

<figure class="diagram"><svg viewBox="0 0 960 430" role="img" aria-labelledby="tess-title tess-desc" xmlns="http://www.w3.org/2000/svg" aria-label="Tesseract OCR pipeline turning a scanned CMS-1500 into a validated X12 837, with a dead-letter branch off validation" style="width:100%;height:auto;font-family:var(--ff-sans,system-ui,sans-serif)"><title id="tess-title">Memory-bounded Tesseract pipeline: scanned CMS-1500 to X12 837</title><desc id="tess-desc">A multi-page scanned TIFF is normalized page by page under a memory ceiling (300 DPI grayscale, adaptive threshold, deskew) using numpy.memmap. Each CMS-1500 box is cropped to its own region of interest and passed to Tesseract image_to_data with PSM 6, which returns tokens filtered to those above 85 percent confidence. Extracted tokens are coerced into a Pydantic ClaimPayload that format-checks the NPI, ICD-10, and CPT patterns. Validated payloads are mapped to X12 837 loops, where the ICD-10 decimal is stripped for the HI segment (J06.9 becomes J069), then transmitted over SFTP or AS2. Payloads that fail validation or fall below the confidence floor divert to a dead-letter queue for manual adjudication rather than being retried. Every log line passes through a PHI mask.</desc><style>
.ts-box{fill:var(--c-paper,#fff);stroke:currentColor;stroke-width:1.5;opacity:.94}
.ts-pre{fill:none;stroke:var(--c-accent,#6366f1);stroke-width:2}
.ts-core{fill:none;stroke:var(--c-brand,#0f766e);stroke-width:2}
.ts-ok{fill:none;stroke:var(--c-ok,#16a34a);stroke-width:2}
.ts-err{fill:none;stroke:var(--c-err,#dc2626);stroke-width:2}
.ts-t{fill:currentColor;font-size:14.5px;font-weight:700}
.ts-s{fill:var(--c-ink-soft,#334155);font-size:12px;font-weight:500}
.ts-cap{fill:currentColor;font-size:12px;font-weight:700;letter-spacing:.04em}
.ts-mono{fill:var(--c-ink-soft,#334155);font-size:11.5px;font-weight:600;font-family:var(--ff-mono,ui-monospace,monospace)}
.ts-flow{fill:none;stroke:currentColor;stroke-width:1.8;opacity:.6}
.ts-flow-ok{fill:none;stroke:var(--c-ok,#16a34a);stroke-width:2}
.ts-flow-err{fill:none;stroke:var(--c-err,#dc2626);stroke-width:2}
</style><defs><marker id="ts-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="currentColor"/></marker><marker id="ts-arrow-ok" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--c-ok,#16a34a)"/></marker><marker id="ts-arrow-err" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--c-err,#dc2626)"/></marker></defs>
<text x="24" y="28" class="ts-cap">MEMORY-BOUNDED EXTRACTION (transient PHI, page-by-page)</text>
<rect x="20" y="44" width="146" height="88" rx="8" class="ts-box"/>
<text x="93" y="74" class="ts-t" text-anchor="middle">Scanned TIFF</text>
<text x="93" y="94" class="ts-s" text-anchor="middle">multi-page</text>
<text x="93" y="112" class="ts-mono" text-anchor="middle">CMS-1500 / UB-04</text>
<rect x="196" y="44" width="164" height="88" rx="8" class="ts-box ts-pre"/>
<text x="278" y="70" class="ts-t" text-anchor="middle">Normalize</text>
<text x="278" y="90" class="ts-s" text-anchor="middle">300 DPI · grayscale</text>
<text x="278" y="108" class="ts-s" text-anchor="middle">threshold · deskew</text>
<text x="278" y="125" class="ts-mono" text-anchor="middle">numpy.memmap</text>
<rect x="390" y="44" width="164" height="88" rx="8" class="ts-box ts-core"/>
<text x="472" y="70" class="ts-t" text-anchor="middle">ROI crop</text>
<text x="472" y="90" class="ts-s" text-anchor="middle">per CMS-1500 box</text>
<text x="472" y="108" class="ts-mono" text-anchor="middle">Box 2·21·24D·33a</text>
<text x="472" y="125" class="ts-s" text-anchor="middle">(x, y, w, h)</text>
<rect x="584" y="44" width="164" height="88" rx="8" class="ts-box ts-core"/>
<text x="666" y="70" class="ts-t" text-anchor="middle">Tesseract</text>
<text x="666" y="90" class="ts-s" text-anchor="middle">image_to_data</text>
<text x="666" y="108" class="ts-mono" text-anchor="middle">--psm 6 --oem 3</text>
<text x="666" y="125" class="ts-s" text-anchor="middle">conf &gt; 85%</text>
<rect x="778" y="44" width="162" height="88" rx="8" class="ts-box ts-core"/>
<text x="859" y="76" class="ts-t" text-anchor="middle">Pydantic</text>
<text x="859" y="96" class="ts-s" text-anchor="middle">ClaimPayload</text>
<text x="859" y="114" class="ts-mono" text-anchor="middle">NPI·ICD-10·CPT</text>
<line x1="166" y1="88" x2="192" y2="88" class="ts-flow" marker-end="url(#ts-arrow)"/>
<line x1="360" y1="88" x2="386" y2="88" class="ts-flow" marker-end="url(#ts-arrow)"/>
<line x1="554" y1="88" x2="580" y2="88" class="ts-flow" marker-end="url(#ts-arrow)"/>
<line x1="748" y1="88" x2="774" y2="88" class="ts-flow" marker-end="url(#ts-arrow)"/>
<text x="24" y="196" class="ts-cap">VALIDATION GATE</text>
<rect x="778" y="212" width="162" height="66" rx="8" class="ts-box ts-err"/>
<text x="859" y="240" class="ts-t" text-anchor="middle">Dead-letter</text>
<text x="859" y="260" class="ts-s" text-anchor="middle">manual review</text>
<path d="M859 132 L859 152 L859 208" class="ts-flow" marker-end="url(#ts-arrow)"/>
<path d="M778 172 L120 172 L120 200" class="ts-flow-err" marker-end="url(#ts-arrow-err)"/>
<text x="430" y="166" class="ts-s" text-anchor="middle" fill="var(--c-err,#dc2626)">fails schema · conf &lt; floor — no retry</text>
<rect x="20" y="212" width="150" height="66" rx="8" class="ts-box ts-err"/>
<text x="95" y="240" class="ts-t" text-anchor="middle">Quarantine</text>
<text x="95" y="260" class="ts-s" text-anchor="middle">encrypted · TTL</text>
<line x1="170" y1="245" x2="770" y2="245" class="ts-flow-err" marker-end="url(#ts-arrow-err)"/>
<text x="24" y="322" class="ts-cap">DETERMINISTIC EDI BUILD (validated fields only)</text>
<rect x="196" y="338" width="196" height="72" rx="8" class="ts-box ts-ok"/>
<text x="294" y="366" class="ts-t" text-anchor="middle">Map to 837 loops</text>
<text x="294" y="386" class="ts-s" text-anchor="middle">NM1 · CLM · HI · SV1</text>
<rect x="422" y="338" width="196" height="72" rx="8" class="ts-box ts-ok"/>
<text x="520" y="362" class="ts-t" text-anchor="middle">Strip HI decimal</text>
<text x="520" y="382" class="ts-mono" text-anchor="middle">J06.9 → J069</text>
<text x="520" y="400" class="ts-s" text-anchor="middle">005010 convention</text>
<rect x="648" y="338" width="196" height="72" rx="8" class="ts-box ts-ok"/>
<text x="746" y="366" class="ts-t" text-anchor="middle">Transmit</text>
<text x="746" y="386" class="ts-s" text-anchor="middle">SFTP+SSH · AS2+MDN</text>
<path d="M859 278 L859 300 L392 300 L294 300 L294 334" class="ts-flow-ok" marker-end="url(#ts-arrow-ok)"/>
<text x="640" y="294" class="ts-s" text-anchor="middle" fill="var(--c-ok,#16a34a)">validated payload</text>
<line x1="392" y1="374" x2="418" y2="374" class="ts-flow-ok" marker-end="url(#ts-arrow-ok)"/>
<line x1="618" y1="374" x2="644" y2="374" class="ts-flow-ok" marker-end="url(#ts-arrow-ok)"/>
</svg><figcaption>Confidence-gated flow: pages are normalized under a memory ceiling and extracted box-by-box, validated payloads flow to a deterministic 837 build (decimal stripped at the <code>HI</code> segment), and anything below the confidence floor is quarantined rather than retried.</figcaption></figure>

## Step-by-Step Implementation

### Step 1 — Normalize the scan under a memory ceiling

Tesseract accuracy collapses on raw scans: dense tabular grids, overlapping payer stamps, and variable DPI all suppress the LSTM engine. Loading a full-resolution multi-page TIFF into RAM will OOM-kill a worker, so normalize page-by-page. Resample to 300 DPI, convert to 8-bit grayscale, and apply adaptive thresholding to separate text from the printed form rules. Deskew with a projection-profile scan rather than a Hough transform to keep CPU flat, and process pages in chunks with `numpy.memmap` so resident memory stays bounded.

```python
import cv2
import numpy as np

def normalize_page(gray: np.ndarray) -> np.ndarray:
    """Deskew + binarize a single 300 DPI grayscale claim page."""
    thresh = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY, blockSize=31, C=15,
    )
    coords = np.column_stack(np.where(thresh < 255))
    angle = cv2.minAreaRect(coords)[-1]
    angle = -(90 + angle) if angle < -45 else -angle
    (h, w) = thresh.shape
    m = cv2.getRotationMatrix2D((w // 2, h // 2), angle, 1.0)
    return cv2.warpAffine(thresh, m, (w, h),
                          flags=cv2.INTER_CUBIC,
                          borderValue=255)
```

### Step 2 — Extract each field by coordinate with confidence scoring

Use `--psm 6` (assume a uniform block of text) with `image_to_data` to pull bounding boxes, per-token confidence, and text for a single ROI. Filter tokens below 85% confidence and average only the positive confidences — Tesseract emits `-1` for whitespace tokens, which would otherwise poison the mean.

```python
import pytesseract
import numpy as np
from typing import Tuple

def extract_claim_field(roi_image: np.ndarray,
                        tesseract_config: str = "--psm 6 --oem 3") -> Tuple[str, float]:
    """Extract text from a region of interest with confidence scoring."""
    if roi_image.size == 0:
        return "", 0.0

    data = pytesseract.image_to_data(
        roi_image, config=tesseract_config, output_type=pytesseract.Output.DICT
    )
    valid_tokens = [
        t for t, conf in zip(data["text"], data["conf"])
        if int(conf) > 85 and t.strip()
    ]
    positive_confs = [int(c) for c in data["conf"] if int(c) > 0]
    avg_conf = float(np.mean(positive_confs)) if positive_confs else 0.0
    return " ".join(valid_tokens).strip(), avg_conf
```

### Step 3 — Validate the extracted payload before it ever touches EDI

Coerce the raw tokens into a Pydantic v2 model that enforces the CMS-1500 field formats. This is the same schema discipline described in [Validating EDI Payloads with Pydantic v2](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/pydantic-models-for-edi-schema-validation/validating-edi-payloads-with-pydantic-v2/) — the OCR stage simply moves that validation gate upstream of the X12 build so garbage never reaches the scrubbing engine. Note the ICD-10-CM validator keeps the decimal (`J06.9`) exactly as printed on the form; the strip happens later, at the `HI` segment.

```python
import asyncio
import logging
import re
from pathlib import Path
from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field, field_validator, ValidationError
import cv2
import numpy as np

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("claim_ocr_pipeline")

def mask_phi(text: str) -> str:
    """Redact common PHI patterns before logging or storage (HIPAA §164.312(b))."""
    text = re.sub(r"\b\d{3}-\d{2}-\d{4}\b", "XXX-XX-XXXX", text)      # SSN
    text = re.sub(r"\b\d{2}/\d{2}/\d{4}\b", "XX/XX/YYYY", text)        # DOB
    text = re.sub(r"\b[A-Z]{2}\d{6,}\b", "[MRN_REDACTED]", text)       # MRN
    return text

class ClaimPayload(BaseModel):
    patient_name: Optional[str] = Field(None, max_length=50)
    dob: Optional[str] = Field(None, pattern=r"^\d{2}/\d{2}/\d{4}$")
    icd10_codes: List[str] = Field(default_factory=list)
    cpt_codes: List[str] = Field(default_factory=list)
    provider_npi: Optional[str] = Field(None, pattern=r"^\d{10}$")
    raw_confidence: float = Field(ge=0.0, le=100.0)

    @field_validator("icd10_codes")
    @classmethod
    def validate_icd10(cls, v: List[str]) -> List[str]:
        """ICD-10-CM as printed on CMS-1500 box 21: letter + 2 digits + dot + 1-4 chars (e.g. J06.9)."""
        pattern = re.compile(r"^[A-Z]\d{2}\.[A-Z0-9]{1,4}$")
        return [code for code in v if pattern.match(code)]

    @field_validator("cpt_codes")
    @classmethod
    def validate_cpt(cls, v: List[str]) -> List[str]:
        """CPT: 5 chars; Category III codes end in 'T' (e.g. 0042T)."""
        pattern = re.compile(r"^\d{4}[0-9A-Z]$")
        return [code for code in v if pattern.match(code)]
```

### Step 4 — Orchestrate a page asynchronously with explicit error routing

Tesseract calls are blocking C work, so run them in an executor to keep the event loop free while a batch of pages is in flight. Every log line passes through `mask_phi` so no name, DOB, or MRN reaches disk. This mirrors the async fan-out described in [Implementing Asyncio for Bulk X12 File Processing](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/asynchronous-batch-processing-for-high-volume-claims/implementing-asyncio-for-bulk-x12-file-processing/).

```python
async def process_claim_page_async(image_path: Path,
                                   roi_coords: Dict[str, tuple]) -> ClaimPayload:
    """Asynchronously process one claim page; raise on validation or load failure."""
    try:
        loop = asyncio.get_running_loop()
        img = await loop.run_in_executor(
            None, cv2.imread, str(image_path), cv2.IMREAD_GRAYSCALE
        )
        if img is None:
            raise ValueError(f"Failed to load image: {image_path}")

        tasks = []
        for _field, (x, y, w, h) in roi_coords.items():
            roi = img[y:y + h, x:x + w]
            tasks.append(loop.run_in_executor(None, extract_claim_field, roi))
        results = await asyncio.gather(*tasks, return_exceptions=True)

        def text_of(i: int) -> str:
            return results[i][0] if isinstance(results[i], tuple) else ""

        payload_data: Dict[str, Any] = {
            "patient_name": text_of(0) or None,
            "dob": text_of(1) or None,
            "icd10_codes": re.findall(r"[A-Z]\d{2}\.[A-Z0-9]{1,4}", text_of(2)),
            "cpt_codes": re.findall(r"\d{4}[0-9A-Z]", text_of(3)),
            "provider_npi": (re.findall(r"\d{10}", text_of(4)) or [None])[0],
            "raw_confidence": float(np.mean(
                [r[1] for r in results if isinstance(r, tuple)] or [0.0]
            )),
        }
        return ClaimPayload(**payload_data)

    except ValidationError as ve:
        logger.warning("Schema validation failed for %s: %s",
                       image_path.name, mask_phi(str(ve)))
        raise
    except Exception as e:
        logger.error("OCR pipeline failure for %s: %s",
                     image_path.name, mask_phi(str(e)))
        raise
```

### Step 5 — Map validated fields to the X12 837 and hand off

Once a `ClaimPayload` validates, serialize it into 837P/837I loops: `NM1` for subscriber and billing provider, `CLM` for claim-level detail, `HI` for diagnosis codes, and `LX`/`SV1` for service lines. When populating `HI`, strip the decimal that appears on the printed form — `J06.9` becomes `J069` in the transmission, per ASC X12 005010 conventions. Route the built transaction through a throughput-tuned parser as covered in [X12 Parser Performance Optimization](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/x12-parser-performance-optimization/), and transmit only over SFTP-with-SSH-keys or AS2-with-MDN; never cache raw scans or intermediate OCR text on ephemeral volumes without cryptographic wiping.

```python
def icd10_to_hi(code: str) -> str:
    """Strip the printed decimal for the X12 HI composite: 'J06.9' -> 'J069'."""
    return code.replace(".", "")

def build_hi_segment(codes: list[str], element_sep: str = "*",
                     comp_sep: str = ":") -> str:
    """HI segment, loop 2300; first pointer ABK (principal), rest ABF."""
    parts = []
    for i, code in enumerate(codes):
        qualifier = "ABK" if i == 0 else "ABF"
        parts.append(f"{qualifier}{comp_sep}{icd10_to_hi(code)}")
    return "HI" + element_sep + element_sep.join(parts) + "~"
```

## Verification

Confirm each stage before wiring the pipeline into production:

- **Preprocessing:** dump `normalize_page` output to disk and eyeball the binarized page — form rules should be thin and text solid. Watch RSS with `psutil.Process().memory_info().rss`; if it climbs past ~1.8 GB per worker, swap `pytesseract` for `tesserocr` `PyTessBaseAPI` to drop the fork/exec overhead (40–60% lower peak allocation).
- **Extraction:** on a known test claim, assert `raw_confidence` clears your floor (start at 75% average) and that box 33a yields a 10-digit NPI. Anything below floor is quarantined, not retried.
- **EDI hand-off:** submit the built 837 to the clearinghouse test endpoint and confirm a clean **997/999** acknowledgment. An `IK3`/`IK4` on the `HI` segment almost always means an un-stripped decimal reached the wire.

## Common Gotchas

- **Decimal in the `HI` composite.** The single most common clearinghouse rejection here: `J06.9` transmitted instead of `J069`. Strip it at build time, not at extraction — the validator deliberately keeps the printed form.
- **Whitespace confidences poison the mean.** Tesseract returns `-1` for empty tokens; averaging them tanks `raw_confidence` and dead-letters valid claims. Filter to positive confidences before `np.mean`.
- **PHI in tracebacks.** A raw `ValidationError` echoes the offending value — a patient name or DOB — straight into logs. Every log call must pass through `mask_phi`; this is a HIPAA §164.312(b) audit-control requirement, and it ties into how failures are quarantined in [Error Categorization & Retry Logic Design](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/error-categorization-retry-logic-design/).
- **Blind retries on degraded scans.** Low-confidence OCR is not transient — reprocessing the same blurred TIFF yields the same failure. Route it to a dead-letter queue for manual adjudication; reserve exponential backoff for genuine I/O faults during SFTP ingestion.
- **Wrong `tessdata`.** If `TESSDATA_PREFIX` points at legacy `tessdata` rather than `tessdata_best`, micro-print CPT modifiers silently mis-read. Verify the prefix at startup.

## Related

- [OCR Integration for Paper Claim Digitization](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/ocr-integration-for-paper-claim-digitization/) — parent guide covering the full scanned-claim ingestion architecture.
- [Validating EDI Payloads with Pydantic v2](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/pydantic-models-for-edi-schema-validation/validating-edi-payloads-with-pydantic-v2/) — the schema-validation pattern applied to the extracted `ClaimPayload`.
- [Implementing Asyncio for Bulk X12 File Processing](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/asynchronous-batch-processing-for-high-volume-claims/implementing-asyncio-for-bulk-x12-file-processing/) — scaling the executor-based fan-out to high-volume batches.

Up one level: [OCR Integration for Paper Claim Digitization](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/ocr-integration-for-paper-claim-digitization/).
