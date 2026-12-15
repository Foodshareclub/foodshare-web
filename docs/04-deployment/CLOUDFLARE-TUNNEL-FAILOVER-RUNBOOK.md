# Cloudflare Tunnel Failover — Decision and Drill Runbook

**Companion to:** `CLOUDFLARE-TUNNEL-OUTAGE-RUNBOOK.md` (full-outage diagnosis and
recovery). This runbook covers the degraded shapes between "healthy" and "full
outage": flapping, one tunnel down, one hostname down, a missing route, a
stale record. The outage runbook recovers a dead tunnel; this one says which
failure shape is live and what to do about it.

**Tooling:** `foodshare-backend/scripts/tunnel-failover.ts` — read-only probe of
every public hostname, classification into the verdicts below, and an ordered
failover plan with owners. It never mutates; the repairs live in
`cloudflare-tunnel.ts` (tunnel routes) and `fix-cloudflare.sh` (zone records),
and the record re-point is operator-gated (no vault token carries DNS:Edit).

```bash
# From any seat with network egress (read-only):
bun scripts/tunnel-failover.ts --watcher-log ~/.hermes/logs/foodshare-outage-watch.log
# exit 0 = no action, 1 = plan has steps, 2 = a probe was unclassifiable
```

## 1. Topology — what can fail over to what

Both tunnels run in one Cloudflare account; **both connectors run on the one
serving host** (backend 100.92.38.119). There is no second host: a host-level
fault takes both tunnels with it, so "failover" here means connector recovery,
route/record repair, and an operator-gated record re-point — never traffic
shifting.

| Tunnel | Connector (host) | Hostnames |
| --- | --- | --- |
| backend (`67dec0e5-…`) | compose `cloudflared` service, root podman | api, auth, db, storage, analytics, studio `.foodshare.club` |
| frontend (`b33866dc-…`) | `foodshare-cloudflared-web` quadlet, organic rootless podman | apex, www, web `.foodshare.club` |

The shipped apps hardcode `https://api.foodshare.club` and `https://foodshare.club`
(`FoodShareApp.swift`, `APIClient.swift`), so any tunnel outage is a P0 app
outage, not just a website outage.

## 2. Detection

Three independent lanes, in the order they fire:

1. **Outage watcher** (Mac, every 3 min): `~/.hermes/scripts/foodshare-outage-watch.py`
   probes api health/full + web ready/home; log `~/.hermes/logs/foodshare-outage-watch.log`
   (`open:`/`recovered:` bracket each window), state `~/.hermes/state/foodshare-outage-watch.json`.
   It owns P0 card creation — do not duplicate its notices.
2. **`cloudflare-check` workflow** (backend repo, every push to main + dispatch):
   probes the six backend-tunnel hostnames from the org's X64 runner — a
   different network, a different point of presence. Retries transient 5xx and
   gives the estate ~2 minutes after a deploy restart before failing.
3. **`tunnel-failover.ts` probe** (on demand): the full nine-hostname sweep with
   the verdict table below.

## 3. Verdicts and the failover plan

| Verdict | Signature | Meaning | First action | Owner |
| --- | --- | --- | --- | --- |
| `healthy` | service answered (2xx/3xx/4xx-with-body) | tunnel + route + origin path work | none | — |
| `tunnel-down` | 530 / 1033 from the edge | the connector is not there | whole tunnel down → origin check first (both connectors share one host); one hostname → record-then-routes check | estate-runner / agent |
| `route-missing` | empty 404 (tunnel catch-all) | tunnel up, route absent | `cloudflare-tunnel.ts` report → `--apply` | operator (no Tunnel:Edit in vault) |
| `origin-unreachable` | 521 / 502 / 503 / 504 | edge reached, origin path broken | check the service behind the tunnel (Kong / foodshare-web), then the outage runbook | estate-runner |
| `lan-tainted` | 302 → safebrowse.io | the LAN's reputation filter, not the estate's edge | no production claim from this host; independent network (two-lane rule) | agent |
| `service-error` | other 5xx with a body | the service itself erred | not a failover; triage the function/route | agent |
| `unknown` | transport failure | says nothing about the estate | re-probe from an independent network before acting | agent |

Plan order is deliberate: a both-tunnels-down reading is a **host fault first**
(restarting connectors into a dead origin changes nothing), then connector
recovery for the tunnel that is down, then per-hostname record-then-routes
checks, then the operator-gated repairs.

## 4. Measured flapping baseline

From the outage watcher log, 2026-11-27 → 2026-12-13 (38 open/recovered pairs):

- median recovery **6.2 min**; 24/38 under 10 min; 33/38 under 30 min
- by target: api_full 18, web_home 17, api_health 15, web_ready 10
- tail outliers **546 min** (2026-12-04, web_ready+web_home) and **441 min**
  (2026-12-03, api_health+api_full) — a different class: multi-hour outages,
  not flaps. They belong to the outage runbook, not this baseline.

**Escalation rule:** a flap whose recovery window exceeds ~30 min (33/38 of
the baseline recovered inside it) is no longer flapping — switch to
`CLOUDFLARE-TUNNEL-OUTAGE-RUNBOOK.md`. Three or more opens inside 24 h is
flapping by frequency; `tunnel-failover.ts --watcher-log` reports it.

## 5. Drill procedure (t_81a9280f, t_bc78d6f9)

The decision layer is tested hermetically: `bun test scripts/tunnel-failover.test.ts`
(19 tests) exercises every verdict and every plan shape — whole-tunnel-down,
host-fault-first, partial-down, route-missing, tainted-LAN, unclassifiable —
with no production contact. A live drill adds:

1. **Pre-check:** runner liveness (`gh api repos/Foodshareclub/foodshare-backend/actions/runners`
   — 0 registered means the VPS legs cannot run; split them to a child card).
2. **Fixture leg (agent, no production contact):** run the plan against each
   failure shape via the test fixtures; record the plan output.
3. **Connector leg (estate-runner only — agents never SSH the VPS):** restart
   one connector (`podman compose restart cloudflared` for backend;
   `systemctl --user restart foodshare-cloudflared-web` for frontend) during a
   low-traffic window; measure the recovery window with the watcher log; the
   hostname set of that tunnel should answer 530 for the restart duration and
   recover. Record RTO.
4. **Readback:** `tunnel-failover.ts` after recovery — all hostnames healthy,
   exit 0.
5. **Record on the drill card:** RTO per leg, verdicts observed, any plan step
   that mis-routed (a defect on `tunnel-failover.ts`, filed as its own card).

Never drill both tunnels down simultaneously outside a scheduled game day:
the estate has no second host, so a both-tunnels-down drill is a real outage
of the production app.

## 6. Operator-gated actions

- **DNS record re-point** (delete-then-add, atomic per surface): needs DNS:Edit
  — no vault token carries it (`references/cf-tunnel-flip.md` in the estate
  skills). Operator mints or uses the dashboard.
- **Tunnel route write** (`cloudflare-tunnel.ts --apply`): needs Tunnel:Edit —
  same gate.
- The `cloudflare_tunnel_token` file is a tunnel **run** token, not an API
  token (verify returns 6003); do not assume a token's name matches its
  capability.

## 7. Findings log

Dated findings from probe runs. Newest first; each carries the date, the
evidence, and the disposition.

### 2026-12-15 — `web.foodshare.club` is a stale A record, not a tunnel CNAME

`tunnel-failover.ts` probe (Mac, LAN): `web.foodshare.club` resolves to
`130.61.130.172` (A record, no CNAME); port 80 answers `308 → https` from
Caddy; port 443 fails the TLS handshake (`tlsv1 alert internal error`). The
estate topology says web should be a proxied CNAME to the frontend tunnel
(the stranded-A-record flip of the 2026-10-04 incident). The hostname is
served by neither tunnel — verdict `unknown` (unclassifiable), which is the
correct refusal: a LAN view cannot carry a production claim for it.

Disposition: fix is a DNS re-point (operator-gated, §6); the flip planning
lives on card t_b06a1b28. Recorded here so the next probe run does not
re-derive it. All other eight hostnames probed healthy the same run
(api/auth/db 401-no-key = Kong answering; storage 200; analytics/studio 302
to the Access login; apex + www 200).
