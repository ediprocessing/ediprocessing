---
title: Configuring SFTP for HIPAA-Compliant EDI Transfers
description: Hardened OpenSSH SFTP for X12 837/835 exchange under HIPAA §164.312 — curve25519/AES-256-GCM cipher policy, ed25519 key-only auth, root-owned ChrootDirectory, PHI-safe async ingestion with asyncssh, and SHA-256 post-transfer integrity checks.
slug: configuring-sftp-for-hipaa-compliant-edi-transfers
type: article
breadcrumb: Configuring SFTP for HIPAA-Compliant EDI Transfers
datePublished: 2025-11-15
dateModified: 2026-07-01
---

<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "TechArticle",
      "headline": "Configuring SFTP for HIPAA-Compliant EDI Transfers",
      "description": "Hardened OpenSSH SFTP for X12 837/835 exchange under HIPAA §164.312 — curve25519/AES-256-GCM cipher policy, ed25519 key-only auth, root-owned ChrootDirectory, PHI-safe async ingestion with asyncssh, and SHA-256 post-transfer integrity checks.",
      "datePublished": "2025-11-15",
      "dateModified": "2026-07-01",
      "author": { "@type": "Organization", "name": "EDI Processing" },
      "publisher": { "@type": "Organization", "name": "EDI Processing" },
      "articleSection": "EDI Ingestion & Parsing Workflows",
      "proficiencyLevel": "Expert",
      "dependencies": "OpenSSH 8.0+, Python 3.10+, asyncssh, aiofiles"
    },
    {
      "@type": "HowTo",
      "name": "Configure SFTP for HIPAA-compliant EDI transfers",
      "description": "Harden an OpenSSH SFTP subsystem for X12 837/835 exchange with a modern cipher policy, key-only authentication, a root-owned chroot per payer, PHI-safe async ingestion, and SHA-256 integrity verification under HIPAA §164.312.",
      "step": [
        { "@type": "HowToStep", "name": "Harden the SSH transport", "text": "Restrict KexAlgorithms, Ciphers, MACs, and HostKeyAlgorithms in sshd_config to audited modern suites and disable password authentication." },
        { "@type": "HowToStep", "name": "Isolate payers with ChrootDirectory", "text": "Give each payer a root-owned, 0755 chroot so no trading partner can traverse another's inbound directory." },
        { "@type": "HowToStep", "name": "Sanitize the audit trail", "text": "Enable verbose SFTP logging but mask X12 control numbers and PHI before archival to WORM storage." },
        { "@type": "HowToStep", "name": "Ingest with bounded memory", "text": "Stream the file in chunks over asyncssh with known_hosts pinning, retry categorization, and PHI-safe logging." },
        { "@type": "HowToStep", "name": "Verify integrity", "text": "Compare a SHA-256 digest against the sender's manifest before the file enters the parser." }
      ]
    },
    {
      "@type": "BreadcrumbList",
      "itemListElement": [
        { "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ediprocessing.org/" },
        { "@type": "ListItem", "position": 2, "name": "EDI Ingestion & Parsing Workflows", "item": "https://ediprocessing.org/edi-ingestion-parsing-workflows/" },
        { "@type": "ListItem", "position": 3, "name": "Secure File Transfer Protocols for EDI", "item": "https://ediprocessing.org/edi-ingestion-parsing-workflows/secure-file-transfer-protocols-for-edi/" },
        { "@type": "ListItem", "position": 4, "name": "Configuring SFTP for HIPAA-Compliant EDI Transfers", "item": "https://ediprocessing.org/edi-ingestion-parsing-workflows/secure-file-transfer-protocols-for-edi/configuring-sftp-for-hipaa-compliant-edi-transfers/" }
      ]
    }
  ]
}
</script>

# Configuring SFTP for HIPAA-Compliant EDI Transfers

The task is narrow and unforgiving: stand up an OpenSSH SFTP endpoint that accepts X12 837 claim batches and returns 835 remittances from named payers, while satisfying every HIPAA §164.312 technical safeguard for transmission integrity, access control, and audit — and a default `sshd_config` fails that bar on day one. This page is the concrete recipe: cipher policy, key-only authentication, per-payer isolation, PHI-safe async ingestion, and post-transfer integrity verification. It is the transport boundary that everything in [Secure File Transfer Protocols for EDI](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/secure-file-transfer-protocols-for-edi/) sits on, and the first stage of the wider [EDI Ingestion & Parsing Workflows](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/) pipeline.

## Prerequisites

- [ ] OpenSSH 8.0+ on the server (for `curve25519-sha256`, ed25519 host keys, and `-etm` MACs)
- [ ] Python 3.10+ for the ingestion client (uses `dataclass` slots, `AsyncIterator`, and `pathlib.Path` typing)
- [ ] `asyncssh` for non-blocking SFTP (`pip install asyncssh`) — a third-party library, not part of the standard library
- [ ] `aiofiles` for non-blocking local writes (`pip install aiofiles`)
- [ ] A dedicated `sftpusers` system group and an unprivileged service account per trading partner — never share one account across payers
- [ ] Known X12 implementation-guide version per feed: `005010X222A2` for 837P inbound, `005010X221A1` for 835 return; the transport layer does not parse these but the directory layout should segregate them
- [ ] A pinned `known_hosts` entry for every payer you *push* to; inbound-only endpoints still need host keys distributed to senders out of band

Files that clear this transport boundary are handed straight to the parser — the same buffer discipline described in [X12 Parser Performance Optimization](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/x12-parser-performance-optimization/) takes over once staging completes.

## Spec Reference: sshd_config Elements This Task Sets

The transport is only as strong as the weakest negotiated primitive. These directives pin the SSH transport to audited, modern suites and remove every legacy fallback a scanner (or an auditor) will flag.

| Directive | Value | Requirement | Why |
|-----------|-------|-------------|-----|
| `KexAlgorithms` | `curve25519-sha256@libssh.org,diffie-hellman-group16-sha512` | Mandatory | Removes SHA-1 and small-group DH key exchange |
| `Ciphers` | `aes256-gcm@openssh.com,chacha20-poly1305@openssh.com` | Mandatory | AEAD only; no CBC, no RC4, no 3DES |
| `MACs` | `hmac-sha2-256-etm@openssh.com,hmac-sha2-512-etm@openssh.com` | Mandatory | Encrypt-then-MAC; drops MD5 and 96-bit MACs |
| `HostKeyAlgorithms` | `ssh-ed25519,rsa-sha2-512` | Mandatory | ed25519 host key; RSA only with SHA-2 |
| `AuthenticationMethods` | `publickey` | Mandatory | §164.312(d) — no passwords over the wire |
| `PasswordAuthentication` | `no` | Mandatory | Closes brute-force and credential-stuffing paths |
| `ChrootDirectory` | per-payer path, `root:root` `0755` | Mandatory | §164.312(a)(1) access isolation between payers |
| `Subsystem sftp` | internal-sftp with `-l INFO -f AUTH` | Recommended | §164.312(b) audit trail of every file operation |

The single most important row is `ChrootDirectory`: OpenSSH refuses to chroot into any path that is writable by a non-root user, so the chroot root itself must be owned by `root:root` at mode `0755` with the writable `inbound/` subdirectory nested *inside* it.

## Step-by-Step Implementation

### Step 1 — Pin the SSH transport to audited primitives

Edit `/etc/ssh/sshd_config` (or a drop-in under `/etc/ssh/sshd_config.d/`) so negotiation can only land on suites aligned with the [HIPAA Security Rule technical safeguards](https://www.hhs.gov/hipaa/for-professionals/security/laws-regulations/index.html):

```text
# /etc/ssh/sshd_config
KexAlgorithms curve25519-sha256@libssh.org,diffie-hellman-group16-sha512
Ciphers aes256-gcm@openssh.com,chacha20-poly1305@openssh.com
MACs hmac-sha2-256-etm@openssh.com,hmac-sha2-512-etm@openssh.com
HostKeyAlgorithms ssh-ed25519,rsa-sha2-512
AuthenticationMethods publickey
PasswordAuthentication no
PermitRootLogin no
```

Validate before reloading — a typo here can lock out every payer at once: `sshd -t && systemctl reload ssh`.

### Step 2 — Isolate each payer with a root-owned chroot

Give every trading partner its own jail so a compromised or curious account cannot traverse into another payer's 837 batches.

```bash
# One chroot per payer; root owns the jail, the account owns only inbound/
install -d -o root -g root -m 0755 /sftp/aetna
install -d -o svc_aetna -g sftpusers -m 0750 /sftp/aetna/inbound
install -d -o svc_aetna -g sftpusers -m 0750 /sftp/aetna/outbound
```

Bind the match block to the group so new payers inherit the policy:

```text
Match Group sftpusers
    ChrootDirectory /sftp/%u
    ForceCommand internal-sftp -l INFO -f AUTH
    AllowTcpForwarding no
    X11Forwarding no
```

<figure class="diagram"><svg viewBox="0 0 960 520" role="img" aria-labelledby="hs-title hs-desc" xmlns="http://www.w3.org/2000/svg" aria-label="Sequence of a HIPAA-compliant payer SFTP handshake from ed25519 key presentation through chroot to a PHI-masked audit record" style="width:100%;height:auto;font-family:var(--ff-sans,system-ui,sans-serif)"><title id="hs-title">HIPAA-compliant payer SFTP handshake sequence</title><desc id="hs-desc">A payer client opens an SSH transport to sshd, which negotiates a curve25519 key exchange with an AES-256-GCM cipher and rejects any legacy fallback. The client presents an ed25519 public key; because PasswordAuthentication is off, sshd verifies it against the payer authorized_keys file and denies anything else. On success sshd matches the sftpusers group, chroots the session into the root-owned jail at /sftp/payer, and launches internal-sftp. The client writes the 837 batch only into the writable inbound subdirectory. Every file operation is emitted to the subsystem audit log, but control numbers and member IDs are passed through mask_phi first so no PHI reaches the log sink.</desc><style>
.hs-life{stroke:currentColor;stroke-width:1.4;opacity:.35;stroke-dasharray:3 4}
.hs-actor{fill:var(--c-paper,#fff);stroke:currentColor;stroke-width:1.5}
.hs-actor-ok{fill:var(--c-paper,#fff);stroke:var(--c-brand,#0f766e);stroke-width:1.8}
.hs-h{fill:currentColor;font-size:14.5px;font-weight:700}
.hs-hs{fill:var(--c-muted,#64748b);font-size:11px;font-weight:600}
.hs-flow{fill:none;stroke:currentColor;stroke-width:1.8;opacity:.7}
.hs-ok{fill:none;stroke:var(--c-ok,#16a34a);stroke-width:2}
.hs-err{fill:none;stroke:var(--c-err,#dc2626);stroke-width:2}
.hs-msg{fill:currentColor;font-size:12.5px;font-weight:600}
.hs-sub{fill:var(--c-ink-soft,#334155);font-size:11px;font-weight:500}
.hs-okt{fill:var(--c-ok-text,#15803d);font-size:11px;font-weight:700}
.hs-errt{fill:var(--c-err,#dc2626);font-size:11px;font-weight:700}
.hs-note{fill:var(--c-paper,#fff);stroke:var(--c-accent,#6366f1);stroke-width:1.4}
</style><defs><marker id="hs-a" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="currentColor"/></marker><marker id="hs-a-ok" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="var(--c-ok,#16a34a)"/></marker><marker id="hs-a-err" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="var(--c-err,#dc2626)"/></marker></defs>
<line x1="160" y1="70" x2="160" y2="470" class="hs-life"/>
<line x1="500" y1="70" x2="500" y2="470" class="hs-life"/>
<line x1="820" y1="70" x2="820" y2="470" class="hs-life"/>
<rect x="70" y="24" width="180" height="46" rx="9" class="hs-actor"/><text x="160" y="46" class="hs-h" text-anchor="middle">Payer client</text><text x="160" y="62" class="hs-hs" text-anchor="middle">asyncssh · ed25519 key</text>
<rect x="410" y="24" width="180" height="46" rx="9" class="hs-actor-ok"/><text x="500" y="46" class="hs-h" text-anchor="middle">sshd</text><text x="500" y="62" class="hs-hs" text-anchor="middle">Match Group sftpusers</text>
<rect x="720" y="24" width="200" height="46" rx="9" class="hs-actor"/><text x="820" y="46" class="hs-h" text-anchor="middle">Audit log</text><text x="820" y="62" class="hs-hs" text-anchor="middle">mask_phi → WORM</text>
<line x1="160" y1="104" x2="497" y2="104" class="hs-flow" marker-end="url(#hs-a)"/><text x="330" y="96" class="hs-msg" text-anchor="middle">1 · SSH transport open</text><text x="330" y="120" class="hs-sub" text-anchor="middle">kex curve25519 · cipher aes256-gcm</text>
<line x1="160" y1="150" x2="497" y2="150" class="hs-flow" marker-end="url(#hs-a)"/><text x="330" y="142" class="hs-msg" text-anchor="middle">2 · publickey (ed25519)</text><text x="330" y="166" class="hs-sub" text-anchor="middle">PasswordAuthentication no</text>
<path d="M500 190 h44 v22 h-44" class="hs-err" marker-end="url(#hs-a-err)"/><text x="556" y="196" class="hs-errt">verify vs authorized_keys</text><text x="556" y="210" class="hs-errt">no match → Permission denied</text>
<line x1="500" y1="240" x2="163" y2="240" class="hs-ok" marker-end="url(#hs-a-ok)"/><text x="330" y="232" class="hs-msg" text-anchor="middle" style="fill:var(--c-ok-text,#15803d)">3 · auth accepted</text>
<rect x="360" y="262" width="280" height="52" rx="9" class="hs-note"/><text x="500" y="284" class="hs-msg" text-anchor="middle">4 · chroot /sftp/%u  (root:root 0755)</text><text x="500" y="302" class="hs-sub" text-anchor="middle">ForceCommand internal-sftp · session jailed</text>
<line x1="160" y1="348" x2="497" y2="348" class="hs-flow" marker-end="url(#hs-a)"/><text x="330" y="340" class="hs-msg" text-anchor="middle">5 · put 837 batch → inbound/</text><text x="330" y="364" class="hs-sub" text-anchor="middle">only writable subtree · outbound/ read for 835</text>
<line x1="500" y1="404" x2="817" y2="404" class="hs-flow" marker-end="url(#hs-a)"/><text x="660" y="396" class="hs-msg" text-anchor="middle">6 · open / write / close</text><text x="660" y="420" class="hs-sub" text-anchor="middle">ISA13 · SSN · MRN → [REDACTED_PHI]</text>
<rect x="360" y="446" width="280" height="24" rx="6" class="hs-note"/><text x="500" y="463" class="hs-okt" text-anchor="middle">§164.312 (a) isolation · (b) audit · (d) auth</text>
</svg><figcaption class="hs-hs" style="text-align:center;font-size:.85rem;color:var(--c-muted,#64748b)">Step 2 fails closed: with <code>PasswordAuthentication no</code>, a key absent from the payer's <code>authorized_keys</code> is denied before any chroot or write can occur — isolation (step 4) and PHI masking (step 6) only ever run for an already-authenticated session.</figcaption></figure>

### Step 3 — Stream the batch with bounded memory and PHI-safe logging

High-volume claim batches routinely exceed 2 GB, so a synchronous download plus in-memory read is an OOM waiting to happen. `asyncssh` with `aiofiles` reads the remote file in fixed chunks and never holds more than one chunk in memory. Every log line passes through a PHI mask first, satisfying the §164.312(b) requirement to keep patient identifiers and X12 control numbers out of the system-activity trail.

```python
import asyncio
import asyncssh
import aiofiles
import logging
import re
from pathlib import Path
from typing import AsyncIterator
from dataclasses import dataclass

logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s")
logger = logging.getLogger("edi.sftp")

CHUNK_SIZE = 8 * 1024 * 1024  # 8 MB chunks bound peak memory on large 837 batches
MAX_RETRIES = 3
RETRY_DELAY = 2.0

_PHI_PATTERNS = [
    re.compile(r"\b\d{3}-\d{2}-\d{4}\b"),        # SSN
    re.compile(r"\b\d{10,15}\b"),                 # MRN / account numbers
    re.compile(r"(ISA\d{2}|GS\d{2})\*[^*]*"),    # X12 control-number values (ISA13/GS06)
]

def mask_phi(message: str) -> str:
    """Redact PHI and X12 control numbers before anything reaches a log sink."""
    for pattern in _PHI_PATTERNS:
        message = pattern.sub("[REDACTED_PHI]", message)
    return message

@dataclass(slots=True)
class TransferConfig:
    host: str
    username: str
    key_path: Path
    known_hosts: Path                       # pin the payer host key; never None in production
    remote_path: str = "/inbound/payer_837_batch.dat"
    local_path: Path = Path("./staging/837_batch.dat")
    port: int = 22

async def stream_sftp_file(config: TransferConfig) -> AsyncIterator[bytes]:
    """Memory-bounded async SFTP reader with retry and error categorization."""
    attempt = 0
    while attempt < MAX_RETRIES:
        try:
            async with asyncssh.connect(
                config.host,
                port=config.port,
                username=config.username,
                client_keys=[str(config.key_path)],
                known_hosts=str(config.known_hosts),   # host-key verification is mandatory
                encryption_algs=["aes256-gcm@openssh.com", "chacha20-poly1305@openssh.com"],
            ) as conn:
                async with conn.start_sftp_client() as sftp:
                    async with await sftp.open(config.remote_path, "rb") as remote:
                        while chunk := await remote.read(CHUNK_SIZE):
                            yield chunk
            return
        except asyncssh.PermissionDenied as exc:
            logger.error(mask_phi(f"Auth failure: {exc}"))
            raise RuntimeError(
                "SFTP authentication failed. Verify key permissions and the payer allowlist."
            ) from exc
        except (asyncssh.ConnectionLost, ConnectionResetError) as exc:
            attempt += 1
            logger.warning(mask_phi(f"Connection interrupted (attempt {attempt}/{MAX_RETRIES}): {exc}"))
            if attempt >= MAX_RETRIES:
                raise
            await asyncio.sleep(RETRY_DELAY * attempt)
        except Exception as exc:  # noqa: BLE001 — categorize, then re-raise
            logger.error(mask_phi(f"Uncategorized SFTP error: {exc}"))
            raise
```

### Step 4 — Stage the file and hand it to the pipeline

Decouple transport from parsing so a slow disk write never stalls the SSH connection, and delete partial files so the parser never sees a truncated interchange.

```python
async def ingest_claim_batch(config: TransferConfig) -> Path:
    """Stream to local staging; on any failure, remove the partial file and re-raise."""
    config.local_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        async with aiofiles.open(config.local_path, "wb") as local_file:
            async for chunk in stream_sftp_file(config):
                await local_file.write(chunk)
                await asyncio.sleep(0)  # yield so co-running EDI parsers keep progressing
        logger.info(mask_phi(f"Batch staged: {config.local_path.name}"))
        return config.local_path
    except Exception:
        if config.local_path.exists():
            config.local_path.unlink()  # never leave a truncated 837 for the parser
        raise
```

### Step 5 — Verify integrity before the parser touches it

HIPAA §164.312(c)(1) requires a mechanism to confirm the data was not altered in transit. Compare a SHA-256 digest against the manifest the sender publishes alongside the batch.

```python
import hashlib

def verify_digest(path: Path, expected_sha256: str) -> None:
    """Fail closed if the staged file does not match the sender's manifest."""
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != expected_sha256.lower():
        raise ValueError("SHA-256 mismatch — quarantine the batch; do not parse it.")
    logger.info(mask_phi(f"Integrity verified for {path.name}"))
```

Only after this check passes does the file cross into validation — routed through the [Pydantic models for EDI schema validation](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/pydantic-models-for-edi-schema-validation/) that enforce the `ISA` → `GS` → `ST` envelope hierarchy, with transient and structural faults classified by the taxonomy in [Error Categorization & Retry Logic Design](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/error-categorization-retry-logic-design/).

## Verification

Confirm the endpoint is both hardened and functional before pointing a payer at it:

- **Cipher negotiation:** `ssh -vvv sftpuser@host 2>&1 | grep 'kex:'` must show `curve25519-sha256` and an AES-256-GCM cipher — never `diffie-hellman-group1` or a CBC mode.
- **Password auth is dead:** `ssh -o PreferredAuthentications=password sftpuser@host` must return `Permission denied (publickey)` with no password prompt.
- **Chroot holds:** after login, `pwd` returns `/` and `cd ..` cannot escape `/sftp/<payer>`; a `get` from another payer's path fails with `No such file`.
- **Audit trail is clean:** the SFTP subsystem log records `open`/`close`/`write` operations, and `grep -E 'ISA13|[0-9]{3}-[0-9]{2}-[0-9]{4}' /var/log/auth.log` returns nothing — the mask is working.
- **Round trip:** `ingest_claim_batch()` writes the staged file at flat memory, and `verify_digest()` logs `Integrity verified` against the sender's manifest.

## Common Gotchas

- **`ChrootDirectory` permission denied.** OpenSSH rejects any chroot path a non-root user can write to. Fix with `chown root:root /sftp/<payer> && chmod 0755 /sftp/<payer>`, and keep the writable `inbound/` directory nested inside — this is the top support ticket for new payer onboarding.
- **`known_hosts=None` in production.** Disabling host-key verification for "brevity" removes the only defense against a man-in-the-middle on the SSH transport; pin the payer's host key and treat any mismatch as a hard failure, exactly as [secure file transfer protocols for EDI](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/secure-file-transfer-protocols-for-edi/) requires.
- **PHI leaking into logs.** `Subsystem sftp -l INFO` can echo filenames and, if you log raw exceptions, X12 control numbers (`ISA13`/`GS06`) or member IDs. Route every sink through `mask_phi()` and hash filenames that embed a claim identifier.
- **Duplicate 837 submissions on retry.** A reconnect can re-download and re-stage a batch already ingested; deduplicate downstream on a key of `ISA13*GS06*ST02` before submission, mirroring the idempotency discipline in [Error Categorization & Retry Logic Design](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/error-categorization-retry-logic-design/).

## Troubleshooting Reference

| Symptom | Root cause | Resolution |
|---------|------------|------------|
| `Algorithm negotiation failed` | Server/client cipher mismatch | Align `sshd_config` `Ciphers` with the client `encryption_algs`; confirm FIPS mode is not forcing deprecated suites |
| Partial batch / truncated `IEA` | Network timeout or disk quota exceeded | Enable `asyncssh` keepalives; verify staging volume has more than 2× the payload free |
| `ISA13` appears in `auth.log` | Unsanitized SFTP subsystem logging | Apply `mask_phi()` to every sink; run a `logrotate` postrotate sanitizer |
| `ChrootDirectory` permission denied | Chroot path not owned by root | `chown root:root /sftp/<payer> && chmod 0755 /sftp/<payer>` |
| Duplicate 837 submissions | Missing idempotency key on retry | Enforce `ISA13 + GS06 + ST02` as a unique constraint in the ingestion database |

**Compliance checklist (HIPAA §164.312):**

- [ ] SSH host keys rotated annually; revoked keys removed from every `authorized_keys`.
- [ ] `ChrootDirectory` owned by `root:root` at `0755` — OpenSSH requirement and §164.312(a)(1) isolation.
- [ ] SFTP audit logs hashed (SHA-256) and written to WORM storage retained 6+ years.
- [ ] PHI masking applied to all application, system, and network log sinks (§164.312(b)).
- [ ] SHA-256 integrity check run post-transfer and pre-parse (§164.312(c)(1)).
- [ ] `known_hosts` pinning enabled; `known_hosts=None` permitted only in sandboxed tests.

## Related

- [Secure File Transfer Protocols for EDI](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/secure-file-transfer-protocols-for-edi/) — the transport architecture (SFTP, AS2, HTTPS/MFT) this configuration implements.
- [Pydantic Models for EDI Schema Validation](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/pydantic-models-for-edi-schema-validation/) — the validation layer a staged, integrity-checked file enters next.
- [Error Categorization & Retry Logic Design](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/error-categorization-retry-logic-design/) — the retry and idempotency taxonomy behind Steps 3–4.

Up next: return to [Secure File Transfer Protocols for EDI](https://www.ediprocessing.org/edi-ingestion-parsing-workflows/secure-file-transfer-protocols-for-edi/) for the surrounding transport model. For authoritative directive semantics see the [OpenSSH sshd_config manual](https://man.openbsd.org/sshd_config), and for the safeguards cited throughout, the [HIPAA Security Rule](https://www.hhs.gov/hipaa/for-professionals/security/laws-regulations/index.html).
