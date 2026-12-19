#!/usr/bin/env bash
# canary-deploy.sh — metric-gated canary soak for web deploys (card t_52a59be3).
#
# WHAT THIS IS
#   A pre-promotion soak. Before deploy-production.sh swaps the digest-pinned
#   stable container, this script starts a SECOND container (foodshare-web-canary)
#   from the candidate image on loopback port 3001, soaks it under concurrent
#   synthetic probes against the running stable (port 3000), and gates on
#   error-rate + p95 latency. Gate pass -> exit 0 (the deploy step then promotes
#   the same digest, brief restart blip unchanged). Gate fail -> exit 1 (the job
#   goes red, the deploy step is skipped, stable is NEVER touched, canary is torn
#   down). The canary receives ZERO real user traffic by construction: the
#   Cloudflare tunnel ingress points only at foodshare-web:3000, so this is a
#   risk shift, not a traffic shift — stated plainly in the runbook.
#
# WHAT THIS IS NOT
#   Not a weighted traffic splitter (the tunnel ingress is fixed at the service
#   name and CF-side mutation is operator-gated). Not a replacement for
#   deploy-production.sh's snapshot/rollback (that remains the post-promotion
#   backstop; this adds a pre-promotion abandon-only layer).
#
# FAIL-CLOSED SEMANTICS
#   Any of these exits 1 without promoting: candidate digest/SHA shape invalid,
#   stable unit missing/unreadable on disk, registry pull or revision mismatch,
#   canary not ready within CANARY_READY_TIMEOUT, sample shortfall, canary
#   error-rate/p95 breach, stable unreachable mid-soak, or any gate computation
#   error. The one deliberate pass-through: if the stable unit is INACTIVE at
#   start there is no baseline to compare against (fresh host / recovery deploy),
#   so the canary is skipped and exit 0 — deploy-production.sh's own health gate
#   still guards that promotion. A stable that was active and then dies during
#   the soak IS fail-closed (canary regression or stable fault — do not promote).
#
# TEST SEAMS (used by scripts/test-canary-deploy.sh; never set in production)
#   CANARY_PODMAN_BIN / CANARY_SYSTEMCTL_BIN / CANARY_CURL_BIN  binary overrides
#   FOODSHARE_CANARY_UNIT_DIR  unit dir override (falls back to
#                              FOODSHARE_WEB_UNIT_DIR, then the quadlet default —
#                              same resolution as deploy-production.sh)
#   CANARY_PORT / CANARY_STABLE_PORT  loopback probe ports (default 3001 / 3000)
#   CANARY_*  every threshold/window knob below
#
# Exit codes: 0 = gate pass (or no-baseline skip), 1 = fail closed, 2 = usage.
set -euo pipefail

# --- configuration (env-overridable; defaults are the production values) -------
CANARY_READY_TIMEOUT="${CANARY_READY_TIMEOUT:-120}"
CANARY_WARMUP_SECONDS="${CANARY_WARMUP_SECONDS:-30}"
CANARY_SOAK_SECONDS="${CANARY_SOAK_SECONDS:-300}"
CANARY_PROBE_INTERVAL="${CANARY_PROBE_INTERVAL:-5}"
CANARY_MIN_SAMPLES="${CANARY_MIN_SAMPLES:-30}"
CANARY_MAX_ERROR_RATE="${CANARY_MAX_ERROR_RATE:-0.02}"
CANARY_MAX_ERROR_DELTA="${CANARY_MAX_ERROR_DELTA:-0.02}"
CANARY_MAX_P95_RATIO="${CANARY_MAX_P95_RATIO:-2.0}"
CANARY_MAX_P95_ABS_MS="${CANARY_MAX_P95_ABS_MS:-5000}"

CANARY_UNIT="${CANARY_UNIT:-foodshare-web-canary}"
STABLE_UNIT="${CANARY_STABLE_UNIT:-foodshare-web}"
CANARY_PORT="${CANARY_PORT:-3001}"
CANARY_STABLE_PORT="${CANARY_STABLE_PORT:-3000}"
CONTAINER_PORT=3000
READY_PATH="/api/ready"
FOOD_PATH="/food?distance=any"
CANARY_PROBE_MAX_TIME="${CANARY_PROBE_MAX_TIME:-10}"

PODMAN="${CANARY_PODMAN_BIN:-podman}"
SYSTEMCTL="${CANARY_SYSTEMCTL_BIN:-systemctl}"
CURL="${CANARY_CURL_BIN:-curl}"
UNIT_DIR="${FOODSHARE_CANARY_UNIT_DIR:-${FOODSHARE_WEB_UNIT_DIR:-${HOME}/.config/containers/systemd}}"

CANARY_UNIT_FILE="$UNIT_DIR/$CANARY_UNIT.container"
CANARY_DROPIN_DIR="$UNIT_DIR/$CANARY_UNIT.container.d"
CANARY_DROPIN_FILE="$CANARY_DROPIN_DIR/50-image.conf"
STABLE_UNIT_FILE="$UNIT_DIR/$STABLE_UNIT.container"

CANARY_BASE="http://127.0.0.1:${CANARY_PORT}"
STABLE_BASE="http://127.0.0.1:${CANARY_STABLE_PORT}"

fail() { echo "canary-gate: FAIL reason=$1" >&2; exit 1; }
usage() { echo "usage: canary-deploy.sh [--teardown]" >&2; exit 2; }

# --- teardown (trap; idempotent; NEVER touches the stable unit) ---------------
teardown() {
  "$SYSTEMCTL" --user stop "$CANARY_UNIT" >/dev/null 2>&1 || true
  "$PODMAN" rm -f "$CANARY_UNIT" >/dev/null 2>&1 || true
  rm -rf "$CANARY_DROPIN_DIR" >/dev/null 2>&1 || true
  rm -f "$CANARY_UNIT_FILE" >/dev/null 2>&1 || true
  "$SYSTEMCTL" --user daemon-reload >/dev/null 2>&1 || true
}

if [ "${1:-}" = "--teardown" ]; then
  teardown
  echo "canary-gate: teardown complete for $CANARY_UNIT"
  exit 0
fi
[ $# -eq 0 ] || usage

# --- input validation (fail closed on shape) ----------------------------------
DEPLOY_IMAGE="${DEPLOY_IMAGE:-}"
DEPLOY_SHA="${DEPLOY_SHA:-}"
[ -n "$DEPLOY_IMAGE" ] || { echo "DEPLOY_IMAGE is required" >&2; exit 2; }
[ -n "$DEPLOY_SHA" ] || { echo "DEPLOY_SHA is required" >&2; exit 2; }
case "$DEPLOY_IMAGE" in
  ghcr.io/foodshareclub/foodshare-web@sha256:*) ;;
  *) fail "image-ref-not-digest" ;;
esac
case "$DEPLOY_SHA" in
  *[!a-f0-9]*|'') fail "sha-not-40-hex" ;;
esac
[ "${#DEPLOY_SHA}" = 40 ] || fail "sha-not-40-hex"

# --- stable baseline preconditions -------------------------------------------
# Stable unit must exist and be readable on disk (we derive the canary from it).
[ -f "$STABLE_UNIT_FILE" ] && [ -r "$STABLE_UNIT_FILE" ] || fail "stable-unit-missing"

# Bootstrap / recovery case: stable not active => no baseline => skip canary.
if ! "$SYSTEMCTL" --user is-active --quiet "$STABLE_UNIT" >/dev/null 2>&1; then
  echo "canary-gate: SKIP reason=no-stable-baseline (${STABLE_UNIT} not active); deploy-production.sh health gate still guards promotion"
  exit 0
fi

# Arm teardown before any canary artifact is created.
trap teardown EXIT

# --- reset phase (idempotent; self-heals a killed previous run) ---------------
"$SYSTEMCTL" --user stop "$CANARY_UNIT" >/dev/null 2>&1 || true
"$PODMAN" rm -f "$CANARY_UNIT" >/dev/null 2>&1 || true
rm -rf "$CANARY_DROPIN_DIR" >/dev/null 2>&1 || true
rm -f "$CANARY_UNIT_FILE" >/dev/null 2>&1 || true

# --- derive the canary unit from the installed stable unit --------------------
# Strict substitutions, then grep-verify each took (fail closed if not). MemoryMax
# is PRESERVED from the stable unit (the app runs ~1.06GB; a smaller canary cap
# would OOM the soak and false-fail good deploys), defaulting to 2G if absent.
# The [Install] section is dropped so the canary can never be enabled.
python3 - "$STABLE_UNIT_FILE" "$CANARY_UNIT_FILE" "$CANARY_UNIT" "$CANARY_PORT" "$CONTAINER_PORT" <<'PY'
import sys
src, dst, cname, cport, kport = sys.argv[1:6]
lines = open(src).read().splitlines()
out, section = [], None
for line in lines:
    if line.startswith('['):
        section = line.strip()
        if section == '[Install]':
            continue  # drop the whole [Install] section
        out.append(line)
        continue
    if section == '[Install]':
        continue
    if section == '[Unit]' and line.startswith('Description='):
        out.append('Description=FoodShare Web Canary (metric gate)')
        continue
    if section == '[Container]':
        if line.startswith('ContainerName='):
            out.append(f'ContainerName={cname}')
            continue
        if line.startswith('PublishPort='):
            out.append(f'PublishPort=127.0.0.1:{cport}:{kport}')
            continue
        if line.startswith('Label=autoheal'):
            continue  # autoheal must not restart the transient canary
    out.append(line)
text = '\n'.join(out)
# Ensure a [Service] MemoryMax exists (preserve stable's; default 2G).
if '[Service]' in text:
    svc = text.split('[Service]', 1)[1]
    if 'MemoryMax=' not in svc:
        text = text.replace('[Service]\n', '[Service]\nMemoryMax=2G\n', 1)
else:
    text += '\n[Service]\nMemoryMax=2G\n'
open(dst, 'w').write(text + '\n')
PY

# grep-verify the derivation took
grep -qx "ContainerName=$CANARY_UNIT" "$CANARY_UNIT_FILE" || fail "derive-container-name"
grep -qx "PublishPort=127.0.0.1:$CANARY_PORT:$CONTAINER_PORT" "$CANARY_UNIT_FILE" || fail "derive-publish-port"
! grep -q '^Label=autoheal' "$CANARY_UNIT_FILE" || fail "derive-autoheal-not-dropped"
grep -q '^Network=' "$CANARY_UNIT_FILE" || fail "derive-network-missing"
grep -q '^MemoryMax=' "$CANARY_UNIT_FILE" || fail "derive-memorymax-missing"
! grep -q '^\[Install\]' "$CANARY_UNIT_FILE" || fail "derive-install-not-dropped"

# --- install the canary unit + digest drop-in ---------------------------------
mkdir -p "$CANARY_DROPIN_DIR"
printf '[Container]\nImage=%s\n' "$DEPLOY_IMAGE" > "$CANARY_DROPIN_FILE"
chmod 600 "$CANARY_DROPIN_FILE"

# --- registry: login, pull, verify the candidate revision ---------------------
# Deploy-time artifact verification (t_504625c4): the candidate must carry a
# keyless sigstore signature + SLSA provenance attestation from the pinned
# workflow identity before it is pulled or run here. Fail closed. The bin is
# overridable for the offline battery (CANARY_VERIFY_IMAGE_BIN), never in prod.
VERIFY_IMAGE="${CANARY_VERIFY_IMAGE_BIN:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/verify-deploy-image.sh}"
if [ ! -x "$VERIFY_IMAGE" ]; then
  echo "verify-deploy-image.sh is missing or not executable at $VERIFY_IMAGE" >&2
  fail "image-signature-gate-missing"
fi
if ! "$VERIFY_IMAGE" "$DEPLOY_IMAGE"; then
  fail "image-signature"
fi

if [ -n "${GITHUB_TOKEN:-}" ] && [ -n "${GITHUB_ACTOR:-}" ]; then
  printf '%s' "$GITHUB_TOKEN" | "$PODMAN" login ghcr.io --username "$GITHUB_ACTOR" --password-stdin >/dev/null 2>&1 || fail "registry-login"
fi
"$PODMAN" pull "$DEPLOY_IMAGE" >/dev/null 2>&1 || fail "registry-pull"
revision="$("$PODMAN" image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$DEPLOY_IMAGE" 2>/dev/null || true)"
[ "$revision" = "$DEPLOY_SHA" ] || fail "revision-mismatch"

# --- start the canary ----------------------------------------------------------
"$SYSTEMCTL" --user daemon-reload >/dev/null 2>&1 || fail "daemon-reload"
"$SYSTEMCTL" --user start "$CANARY_UNIT" >/dev/null 2>&1 || fail "canary-start"

# --- ready gate (poll canary /api/ready; fail closed on timeout) ---------------
ready=0
for _ in $(seq 1 "$CANARY_READY_TIMEOUT"); do
  code="$("$CURL" -s -o /dev/null -w '%{http_code}' --max-time 5 "$CANARY_BASE$READY_PATH" 2>/dev/null || echo 000)"
  case "$code" in 2*|3*) ready=1; break ;; esac
  sleep 1
done
[ "$ready" = 1 ] || fail "canary-not-ready"

# --- soak: warmup discarded, then measure canary vs concurrent stable ----------
SAMPLES="$(mktemp)"
trap 'teardown; rm -f "$SAMPLES"' EXIT

if [ "$CANARY_WARMUP_SECONDS" -gt 0 ]; then
  sleep "$CANARY_WARMUP_SECONDS"
fi

probe_one() { # <url> -> "<http_code> <time_total>"; never fails the script
  local url="$1" out
  out="$("$CURL" -s -o /dev/null -w '%{http_code} %{time_total}' --max-time "$CANARY_PROBE_MAX_TIME" "$url" 2>/dev/null)" || true
  [ -n "$out" ] || out="000 $CANARY_PROBE_MAX_TIME"
  printf '%s\n' "$out"
}

soak_deadline=$(( $(date +%s) + CANARY_SOAK_SECONDS ))
while [ "$(date +%s)" -lt "$soak_deadline" ]; do
  for side in canary stable; do
    base="$CANARY_BASE"; [ "$side" = stable ] && base="$STABLE_BASE"
    for path in "$READY_PATH" "$FOOD_PATH"; do
      read -r code ttotal < <(probe_one "$base$path")
      printf '%s\t%s\t%s\t%s\n' "$side" "$path" "$code" "$ttotal" >> "$SAMPLES"
    done
  done
  sleep "$CANARY_PROBE_INTERVAL"
done

# --- gate evaluation (fail closed on any anomaly; emits one summary line) ------
gate_rc=0
CANARY_MAX_ERROR_RATE="$CANARY_MAX_ERROR_RATE" \
CANARY_MAX_ERROR_DELTA="$CANARY_MAX_ERROR_DELTA" \
CANARY_MAX_P95_RATIO="$CANARY_MAX_P95_RATIO" \
CANARY_MAX_P95_ABS_MS="$CANARY_MAX_P95_ABS_MS" \
CANARY_MIN_SAMPLES="$CANARY_MIN_SAMPLES" \
python3 - "$SAMPLES" <<'PY' || gate_rc=$?
import math, os, sys
samples_file = sys.argv[1]
max_err = float(os.environ['CANARY_MAX_ERROR_RATE'])
max_delta = float(os.environ['CANARY_MAX_ERROR_DELTA'])
max_ratio = float(os.environ['CANARY_MAX_P95_RATIO'])
max_abs = float(os.environ['CANARY_MAX_P95_ABS_MS'])
min_samples = int(os.environ['CANARY_MIN_SAMPLES'])

def is_ok(code):
    return code[:1] in ('2', '3')

def p95(vals):
    if not vals:
        return float('inf')
    s = sorted(vals)
    idx = max(0, math.ceil(0.95 * len(s)) - 1)
    return s[idx]

rows = []
try:
    for line in open(samples_file):
        line = line.rstrip('\n')
        if not line:
            continue
        side, path, code, t = line.split('\t')
        rows.append((side, path, code, float(t)))
except Exception as e:  # fail closed on any parse error
    print(f"canary-gate: FAIL reason=gate-compute-error ({e})", file=sys.stderr)
    sys.exit(1)

endpoints = sorted({p for _, p, _, _ in rows})
reasons = []
canary_err_rate = stable_err_rate = 0.0
canary_p95 = stable_p95 = 0.0
total = 0
for ep in endpoints:
    c = [r for r in rows if r[0] == 'canary' and r[1] == ep]
    s = [r for r in rows if r[0] == 'stable' and r[1] == ep]
    total += len(c) + len(s)
    if len(c) < min_samples or len(s) < min_samples:
        reasons.append(f"sample-shortfall({ep}:canary={len(c)},stable={len(s)}<{min_samples})")
        continue
    c_err = sum(1 for r in c if not is_ok(r[2]))
    s_err = sum(1 for r in s if not is_ok(r[2]))
    c_rate, s_rate = c_err / len(c), s_err / len(s)
    c_lat = [r[3] for r in c if is_ok(r[2])]
    s_lat = [r[3] for r in s if is_ok(r[2])]
    c_p95, s_p95 = p95(c_lat) * 1000.0, p95(s_lat) * 1000.0
    canary_err_rate = max(canary_err_rate, c_rate)
    stable_err_rate = max(stable_err_rate, s_rate)
    canary_p95 = max(canary_p95, c_p95)
    stable_p95 = max(stable_p95, s_p95)
    if c_rate > max_err:
        reasons.append(f"error-rate({ep}:{c_rate:.3f}>{max_err})")
    if c_rate > s_rate + max_delta:
        reasons.append(f"error-delta({ep}:{c_rate:.3f}>{s_rate + max_delta:.3f})")
    if s_rate >= 0.5:
        reasons.append(f"stable-unreachable({ep}:{s_rate:.3f})")
    if s_p95 > 0 and c_p95 > max_ratio * s_p95:
        reasons.append(f"p95-ratio({ep}:{c_p95:.0f}>{max_ratio * s_p95:.0f}ms)")
    if c_p95 > max_abs:
        reasons.append(f"p95-abs({ep}:{c_p95:.0f}>{max_abs}ms)")

summary = (f"canary-gate: {'PASS' if not reasons else 'FAIL'} "
           f"canary_err={canary_err_rate:.3f} stable_err={stable_err_rate:.3f} "
           f"canary_p95_ms={canary_p95:.0f} stable_p95_ms={stable_p95:.0f} samples={total}")
if reasons:
    summary += " reasons=" + ",".join(reasons)
print(summary)
sys.exit(1 if reasons else 0)
PY

gate_exit=$gate_rc
# teardown runs via trap; propagate the gate verdict.
[ "$gate_exit" = 0 ] || exit 1
exit 0
