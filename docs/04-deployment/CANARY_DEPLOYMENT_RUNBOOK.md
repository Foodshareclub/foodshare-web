# Metric-Gated Canary — Pre-Promotion Soak for Web Deploys

**Card:** t_52a59be3 (progressive delivery: metric-gated canary for web deploys).
**Scripts:** `scripts/canary-deploy.sh` (the gate) · `scripts/test-canary-deploy.sh`
(offline battery, 24 assertions, no network).
**Wired into:** `.github/workflows/web.yml` → `deploy` job, ahead of
`scripts/deploy-production.sh`, inside the same SSH session.

## What this is

A **pre-promotion soak**, not a traffic splitter. Before `deploy-production.sh`
swaps the digest-pinned stable container, the canary:

1. starts a **second** container (`foodshare-web-canary`) from the *candidate*
   image on loopback `127.0.0.1:3001`,
2. soaks it under concurrent synthetic probes against the **running stable**
   (`127.0.0.1:3000`) for a fixed window,
3. gates on **error-rate** and **p95 latency**, canary-vs-stable,
4. exits **0** on pass (the deploy step then promotes the same digest — the
   brief restart blip is unchanged) or **1** on any breach (the job goes red,
   `deploy-production.sh` is skipped, **stable is never touched**, the canary is
   torn down).

The canary receives **zero real user traffic by construction**: the Cloudflare
tunnel ingress points only at `foodshare-web:3000`, and CF-side ingress mutation
is operator-gated. This is a **risk shift, not a traffic shift** — the candidate
is exercised under load before it is allowed to serve anyone.

## What this is not

- **Not a weighted traffic splitter.** The tunnel ingress is fixed at the
  service name; there is no per-request canary weighting to configure.
- **Not a replacement for `deploy-production.sh`'s snapshot/rollback.** That
  remains the post-promotion backstop (it rolls back a *promoted* release that
  fails its own health gate). The canary adds a **pre-promotion, abandon-only**
  layer: a bad candidate is never promoted in the first place.

## Why loopback probes, not the metrics stack

The gate reads **host-local HTTP probes only** (`/api/ready` + `/food?distance=any`).
That is deliberate:

- Sentry on the host carries a DSN but **no auth token** — no API to pull error
  rates from the box.
- Prometheus publishes **no host port** reachable from the deploy session.
- `metrics.api_requests` is currently **blind** (board card t_3bac2bb9) — it
  does not yet record the request volume/error split this gate needs.

Synthetic loopback probes are the only signal available *on the host, at deploy
time, with no new credentials*. When t_3bac2bb9 lands, the gate can be re-pointed
at real request metrics without changing the deploy wiring.

## Fail-closed semantics

`canary-deploy.sh` exits **1 without promoting** on any of:

| reason | meaning |
| --- | --- |
| `image-ref-not-digest` / `sha-not-40-hex` | candidate shape invalid |
| `image-signature` / `image-signature-gate-missing` | candidate carries no verifiable keyless sigstore signature + SLSA attestation (t_504625c4), or the verification gate is absent — refused before any pull |
| `stable-unit-missing` | stable unit not on disk (cannot derive canary) |
| `registry-login` / `registry-pull` / `revision-mismatch` | candidate image unusable |
| `daemon-reload` / `canary-start` / `canary-not-ready` | canary never came up |
| `sample-shortfall(...)` | too few samples to trust the gate |
| `error-rate(...)` / `error-delta(...)` | candidate erroring above ceiling / above stable |
| `stable-unreachable(...)` | stable died mid-soak (regression or host fault) |
| `p95-ratio(...)` / `p95-abs(...)` | candidate latency climb |
| `gate-compute-error(...)` | the gate itself could not compute (fail closed) |

**The one deliberate pass-through:** if the stable unit is **inactive at start**
there is no baseline to compare against (fresh host / recovery deploy), so the
canary prints `SKIP reason=no-stable-baseline` and exits **0** —
`deploy-production.sh`'s own health gate still guards that promotion. A stable
that was **active and then dies during the soak** *is* fail-closed
(`stable-unreachable`): do not promote.

## Retry semantics in CI

The `deploy` job's SSH step retries transient transport faults (6 attempts,
exponential backoff). A canary **rejection** is not transient: the remote script
maps the gate's exit 1 to sentinel **78**, and the runner treats 78 as *final* —
it does **not** re-soak the same digest. The job fails, stable is untouched.

## Thresholds (env-overridable; defaults are production values)

| var | default | meaning |
| --- | --- | --- |
| `CANARY_READY_TIMEOUT` | 120 | seconds to wait for canary `/api/ready` |
| `CANARY_WARMUP_SECONDS` | 30 | discarded before measuring |
| `CANARY_SOAK_SECONDS` | 300 | measurement window |
| `CANARY_PROBE_INTERVAL` | 5 | seconds between probe rounds |
| `CANARY_MIN_SAMPLES` | 30 | per endpoint/side floor (else shortfall) |
| `CANARY_MAX_ERROR_RATE` | 0.02 | absolute canary error ceiling |
| `CANARY_MAX_ERROR_DELTA` | 0.02 | canary-vs-stable error delta ceiling |
| `CANARY_MAX_P95_RATIO` | 2.0 | canary p95 / stable p95 ceiling |
| `CANARY_MAX_P95_ABS_MS` | 5000 | absolute canary p95 ceiling |

Unit dir resolves `FOODSHARE_CANARY_UNIT_DIR` → `FOODSHARE_WEB_UNIT_DIR` →
`$HOME/.config/containers/systemd` (same resolution as `deploy-production.sh`,
so the two can never disagree on where the stable unit lives). The canary unit
is **derived at runtime from the installed stable unit** (both quadlet
generations): name/port substituted, `autoheal` label and `[Install]` dropped,
`MemoryMax` **preserved** from stable (default 2G if absent — the app runs
~1.06 GB; a smaller canary cap would OOM the soak and false-fail good deploys).
`deploy-production.sh` has **zero diff** from this work.

## Operator runbook

```bash
# Manual gate against the currently-installed stable (read-only to stable):
DEPLOY_IMAGE=ghcr.io/foodshareclub/foodshare-web@sha256:<digest> \
DEPLOY_SHA=<40-hex> bash scripts/canary-deploy.sh

# Tear down a canary left behind by a killed run (idempotent, never touches stable):
bash scripts/canary-deploy.sh --teardown

# Re-run the offline battery (no network, no host mutation):
bash scripts/test-canary-deploy.sh
```

On a gate **rejection** in CI: the run is red, stable is on the previous digest,
and the canary container/unit are already torn down. Investigate the candidate
(the `reason=` line names the breach), fix forward, re-run. Do **not** hand-edit
the stable unit to force a promote — that defeats the gate.

## Verification status (this card)

- `scripts/test-canary-deploy.sh`: **28 asserted-ok, 0 failed, exit 0**
  (offline; stub probe servers + podman/systemctl shims; no host mutation).
- `shellcheck -x` clean on both scripts.
- `web.yml` parses (actionlint); the one added SC2016 is info-level and matches
  the pre-existing intentional single-quote remote-expansion class; actionlint
  is local tooling, not a CI gate.
- **Live/deploy-side acceptance is NOT exercised from this seat** (agents never
  SSH the VPS; the deploy leg is gated behind `lighthouse-budget`, currently red
  on main via t_efcdde5a). The VPS/CI legs are split to a blocked child card.