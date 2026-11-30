# A02 GitHub data-branch transport

Status: implementation in progress; offline contract tests are the first acceptance layer. Credential-backed access to `r32-data` must be verified from the Windows runtime before claiming end-to-end transport.

## Branch and path contract

- Code: `a02-clean`
- Data: `r32-data`
- Data root: repository root
- Canonical read allowlist: the seven paths in `A02-INTERFACE-CONTRACT.md`
- Local A02 write ownership: `catalog/candidates.json` and `portfolio/holdings.json`
- Dot ownership: Dot 1–4 write only their own `signals/dot-N.json`; Dot 5 writes only `reports/dot-5-scorecard.json`

The local transport deliberately rejects writes to Dot-owned files. It does not initialize, replace or impersonate Dot feeds.

## Authentication

Set `A02_GITHUB_TOKEN` in the Windows process environment. The token must have the minimum repository Contents read/write permission needed for `r32-data`. The token is never written to files or included in errors.

## Read and write verification

- Reads are restricted to the canonical path allowlist and use the explicit `r32-data` ref.
- Local writes are restricted to the two locally owned paths.
- Creating a missing file is create-only; an existing file requires its exact current blob SHA.
- Writes are not blindly retried. Ambiguous outcomes require readback before another attempt.
- After a write, the transport fetches the path again and verifies exact UTF-8 content, blob SHA and SHA-256.
- Transient GET/network errors use bounded exponential backoff. Write conflicts are surfaced; there is no force-push.

## Windows read-only smoke test

From the `a02` directory, set `A02_GITHUB_TOKEN` in the current PowerShell session and run:

```powershell
node scripts/check-github-data-transport.mjs
```

The script reads the `r32-data` branch HEAD and probes all seven allowlisted paths. It never writes. A `MISSING` result is expected before Etappe C initializes the files; authentication, permission or API errors produce `FAILED`.

## Current limitations

The offline tests prove request policy and response handling with mocked GitHub responses. The Windows read-only smoke test proves the operator's token can access the branch and read the allowlisted paths. Neither alone proves a real write/readback. A credential-backed write/readback acceptance test remains required before declaring the transport fully operational.
