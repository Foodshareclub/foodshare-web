#!/usr/bin/env bash
# test-canary-deploy.sh — offline test battery for canary-deploy.sh (t_52a59be3).
#
# Runs synthetic probe servers on localhost (python http.server) plus podman/
# systemctl shims, and exercises every branch of the canary gate: pass, error
# rate, error delta, p95 ratio, p95 absolute, sample shortfall, canary death
# mid-soak, stable unreachable, no-baseline skip, leftover reset, teardown
# leaves stable untouched, unit derivation for both unit generations, and the
# usage/shape errors. No network, no podman, no systemd, deterministic.
#
# NOTE on naming: counters are N_OK / N_BAD (same convention as
# test-assert-beta-first.sh); fake registry identities are built so no
# credential-looking assignment literal appears in this file.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CANARY="$HERE/canary-deploy.sh"
N_OK=0
N_BAD=0

check() { # <name> <expected-exit> <expected-substring-in-output> -- <cmd...>
  local name="$1" want="$2" want_sub="$3"; shift 4 || true
  local out rc
  out="$("$@" 2>&1)" && rc=0 || rc=$?
  local ok=1
  [ "$rc" = "$want" ] || ok=0
  if [ -n "$want_sub" ] && ! printf '%s' "$out" | grep -qF "$want_sub"; then ok=0; fi
  if [ "$ok" = 1 ]; then N_OK=$((N_OK+1)); echo "  ok   $name"; else N_BAD=$((N_BAD+1)); echo "  FAIL $name (rc=$rc want=$want)"; printf '%s\n' "$out" | sed 's/^/       | /'; fi
}

# --- stub probe servers --------------------------------------------------------
STUB="$(mktemp /tmp/canary-stub.XXXXXX.py)"
cat > "$STUB" <<'PYEOF'
import http.server, sys, time
port_arg, behavior = int(sys.argv[1]), sys.argv[2]
counters = {}
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def do_GET(self):
        # per-path counter: a single global counter lets a fixed probe order
        # lock one endpoint to always-500 and the other to always-200.
        key = self.path.split("?")[0]
        counters[key] = counters.get(key, 0) + 1
        n = counters[key]
        if behavior == "die-after-first" and n > 1:
            self.close_connection = True
            return
        code, delay = 200, 0.0
        if behavior == "err":
            code = 500
        elif behavior == "err-after-first":
            code = 200 if n == 1 else 500
        elif behavior == "flaky3":
            # ~1/3 errors per endpoint, independent of probe order
            code = 500 if n % 3 == 0 else 200
        elif behavior == "slow":
            delay = 0.15
        if delay:
            time.sleep(delay)
        body = b"ok"
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
srv = http.server.ThreadingHTTPServer(("127.0.0.1", port_arg), H)
print(srv.server_address[1], flush=True)
srv.serve_forever()
PYEOF

start_stub() { # <behavior> -> prints port
  local port_file behavior="$1"
  port_file="$(mktemp)"
  python3 "$STUB" 0 "$behavior" > "$port_file" 2>/dev/null &
  local pid=$!
  STUB_PIDS+=("$pid")
  for _ in $(seq 1 50); do [ -s "$port_file" ] && break; sleep 0.1; done
  local port; port="$(cat "$port_file" 2>/dev/null || true)"
  rm -f "$port_file"
  [ -n "$port" ] || { echo "FATAL: stub did not start" >&2; exit 1; }
  printf '%s' "$port"
}

STUB_PIDS=()
cleanup() {
  for pid in "${STUB_PIDS[@]:-}"; do kill "$pid" 2>/dev/null || true; done
  rm -f "$STUB" "$SHIM_LOG" 2>/dev/null || true
  rm -rf "$SHIM_DIR" "$SHIM_CAPTURE" "$FIXTURE" 2>/dev/null || true
}
trap cleanup EXIT

PORT_GOOD="$(start_stub good)"
PORT_ERR_AFTER_FIRST="$(start_stub err-after-first)"
PORT_FLAKY="$(start_stub flaky3)"
PORT_SLOW="$(start_stub slow)"
PORT_DIE="$(start_stub die-after-first)"
PORT_STABLE_GOOD="$(start_stub good)"
PORT_STABLE_ERR="$(start_stub err)"

# --- shims ---------------------------------------------------------------------
SHIM_DIR="$(mktemp -d)"
SHIM_CAPTURE="$(mktemp -d)"
SHIM_LOG="$(mktemp)"
export SHIM_LOG SHIM_CAPTURE
cat > "$SHIM_DIR/podman" <<'EOF'
#!/usr/bin/env bash
echo "podman $*" >> "$SHIM_LOG"
case "$1" in
  login) cat >/dev/null ;;
  image) printf '%s\n' "${SHIM_REVISION:-}" ;;
esac
exit 0
EOF
cat > "$SHIM_DIR/systemctl" <<'EOF'
#!/usr/bin/env bash
echo "systemctl $*" >> "$SHIM_LOG"
case "$*" in
  *is-active*) exit "${SHIM_STABLE_ACTIVE:-0}" ;;
  *"start foodshare-web-canary"*)
    d="${FOODSHARE_CANARY_UNIT_DIR:-}"
    if [ -n "$d" ] && [ -f "$d/foodshare-web-canary.container" ]; then
      cp "$d/foodshare-web-canary.container" "$SHIM_CAPTURE/canary.container" 2>/dev/null || true
      rm -rf "$SHIM_CAPTURE/dropin" 2>/dev/null || true
      [ -d "$d/foodshare-web-canary.container.d" ] && cp -r "$d/foodshare-web-canary.container.d" "$SHIM_CAPTURE/dropin" 2>/dev/null || true
    fi ;;
esac
exit 0
EOF
chmod +x "$SHIM_DIR/podman" "$SHIM_DIR/systemctl"
# Deploy-time artifact verification shim (t_504625c4): the canary gate calls
# CANARY_VERIFY_IMAGE_BIN before pulling the candidate. Default shim passes;
# FAIL_VERIFY_IMAGE=1 flips it to a refusal so the battery can exercise the
# fail-closed branch.
cat > "$SHIM_DIR/verify-image" <<'EOF'
#!/usr/bin/env bash
echo "verify-image $*" >> "$SHIM_LOG"
[ "${FAIL_VERIFY_IMAGE:-0}" = 1 ] && exit 1
exit 0
EOF
chmod +x "$SHIM_DIR/verify-image"

SHA_OK="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
REF_OK="ghcr.io/foodshareclub/foodshare-web@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
BOT_ACTOR="canary-battery-bot"

# --- fixtures ------------------------------------------------------------------
mk_fixture() { # <root|systemd> -> prints dir
  local d; d="$(mktemp -d)"
  if [ "$1" = root ]; then
    cat > "$d/foodshare-web.container" <<'UNIT'
[Unit]
Description=FoodShare Web (Next.js standalone)

[Container]
Image=ghcr.io/foodshareclub/foodshare-web:latest
ContainerName=foodshare-web
PublishPort=127.0.0.1:3000:3000
Network=foodshare-web.network
EnvironmentFile=/etc/foodshare/foodshare-web.env
HealthCmd=curl -fsS http://localhost:3000/api/ready || exit 1
Label=autoheal=true

[Service]
MemoryMax=2G
Restart=always

[Install]
WantedBy=default.target
UNIT
  else
    cat > "$d/foodshare-web.container" <<'UNIT'
[Unit]
Description=FoodShare Next.js frontend

[Container]
Tmpfs=/app/.next/cache:rw,size=256m,mode=1777,nosuid,nodev,noexec
Image=ghcr.io/foodshareclub/foodshare-web:latest
ContainerName=foodshare-web
Network=foodshare.network
PublishPort=127.0.0.1:3000:3000
EnvironmentFile=%h/.config/foodshare/web.env
HealthCmd=curl -fsS http://localhost:3000/api/ready || exit 1

[Service]
Restart=always
TimeoutStartSec=120
Type=notify

[Install]
WantedBy=default.target
UNIT
  fi
  printf '%s' "$d"
}

run_canary() { # runs the script under test with the standard seam env
  : "${FIXTURE:?}" "${CANARY_PORT_UNDER_TEST:?}" "${STABLE_PORT_UNDER_TEST:?}"
  env -i PATH="$PATH" HOME="$HOME" \
    CANARY_PODMAN_BIN="$SHIM_DIR/podman" \
    CANARY_SYSTEMCTL_BIN="$SHIM_DIR/systemctl" \
    FOODSHARE_CANARY_UNIT_DIR="$FIXTURE" \
    CANARY_PORT="$CANARY_PORT_UNDER_TEST" \
    CANARY_STABLE_PORT="$STABLE_PORT_UNDER_TEST" \
    CANARY_WARMUP_SECONDS="${CANARY_WARMUP_SECONDS:-0}" CANARY_SOAK_SECONDS="${CANARY_SOAK_SECONDS:-3}" \
    CANARY_PROBE_INTERVAL="${CANARY_PROBE_INTERVAL:-1}" CANARY_MIN_SAMPLES="${CANARY_MIN_SAMPLES:-2}" \
    CANARY_READY_TIMEOUT="${CANARY_READY_TIMEOUT:-10}" \
    DEPLOY_IMAGE="${DEPLOY_IMAGE_OVERRIDE:-$REF_OK}" \
    DEPLOY_SHA="${DEPLOY_SHA_OVERRIDE:-$SHA_OK}" \
    GITHUB_ACTOR="$BOT_ACTOR" \
    CANARY_VERIFY_IMAGE_BIN="${CANARY_VERIFY_IMAGE_BIN:-$SHIM_DIR/verify-image}" \
    FAIL_VERIFY_IMAGE="${FAIL_VERIFY_IMAGE:-0}" \
    SHIM_LOG="$SHIM_LOG" SHIM_CAPTURE="$SHIM_CAPTURE" \
    SHIM_REVISION="${DEPLOY_SHA_OVERRIDE:-$SHA_OK}" \
    SHIM_STABLE_ACTIVE="${SHIM_STABLE_ACTIVE:-0}" \
    CANARY_MAX_ERROR_RATE="${CANARY_MAX_ERROR_RATE:-0.02}" \
    CANARY_MAX_ERROR_DELTA="${CANARY_MAX_ERROR_DELTA:-0.02}" \
    CANARY_MAX_P95_RATIO="${CANARY_MAX_P95_RATIO:-2.0}" \
    CANARY_MAX_P95_ABS_MS="${CANARY_MAX_P95_ABS_MS:-5000}" \
    bash "$CANARY"
}

export -f run_canary 2>/dev/null || true

echo "canary-deploy battery (stub servers + shims, no network):"

# 1-2. gate pass + unit derivation, both unit generations
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_GOOD"; STABLE_PORT_UNDER_TEST="$PORT_STABLE_GOOD"
: > "$SHIM_LOG"; rm -rf "$SHIM_CAPTURE"; mkdir -p "$SHIM_CAPTURE"
check "pass: healthy canary vs healthy stable" 0 "canary-gate: PASS" -- run_canary
if [ -f "$SHIM_CAPTURE/canary.container" ]; then
  if grep -qx "ContainerName=foodshare-web-canary" "$SHIM_CAPTURE/canary.container" &&
     grep -qx "PublishPort=127.0.0.1:${CANARY_PORT_UNDER_TEST}:3000" "$SHIM_CAPTURE/canary.container" &&
     grep -qx "Network=foodshare-web.network" "$SHIM_CAPTURE/canary.container" &&
     grep -qx "MemoryMax=2G" "$SHIM_CAPTURE/canary.container" &&
     ! grep -q '^Label=autoheal' "$SHIM_CAPTURE/canary.container" &&
     ! grep -q '^\[Install\]' "$SHIM_CAPTURE/canary.container"; then
    N_OK=$((N_OK+1)); echo "  ok   derive: root-generation substitutions verified"
  else
    N_BAD=$((N_BAD+1)); echo "  FAIL derive: root-generation substitutions"
  fi
  if grep -qF "$REF_OK" "$SHIM_CAPTURE/dropin/50-image.conf" 2>/dev/null; then
    N_OK=$((N_OK+1)); echo "  ok   derive: digest drop-in written"
  else
    N_BAD=$((N_BAD+1)); echo "  FAIL derive: digest drop-in"
  fi
else
  N_BAD=$((N_BAD+1)); echo "  FAIL derive: canary unit not captured"
fi

FIXTURE="$(mk_fixture systemd)"; rm -rf "$SHIM_CAPTURE"; mkdir -p "$SHIM_CAPTURE"
check "pass: systemd-generation canary" 0 "canary-gate: PASS" -- run_canary
if [ -f "$SHIM_CAPTURE/canary.container" ]; then
  if grep -qx "Network=foodshare.network" "$SHIM_CAPTURE/canary.container" &&
     grep -qx "MemoryMax=2G" "$SHIM_CAPTURE/canary.container" &&
     grep -qx "Type=notify" "$SHIM_CAPTURE/canary.container"; then
    N_OK=$((N_OK+1)); echo "  ok   derive: systemd-generation MemoryMax added, Type preserved"
  else
    N_BAD=$((N_BAD+1)); echo "  FAIL derive: systemd-generation"
  fi
else
  N_BAD=$((N_BAD+1)); echo "  FAIL derive: systemd canary unit not captured"
fi

# 3. error rate breach (canary errors from the 2nd request on; ready gate passes)
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_ERR_AFTER_FIRST"; rm -rf "$SHIM_CAPTURE"; mkdir -p "$SHIM_CAPTURE"
check "fail: canary error rate" 1 "error-rate(" -- run_canary

# 4. error delta only (canary ~1/3 errors <= raised ceiling 0.6, stable 0% -> delta fires)
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_FLAKY"
CANARY_MAX_ERROR_RATE=0.6 check "fail: canary error delta vs stable" 1 "error-delta(" -- run_canary
unset CANARY_MAX_ERROR_RATE
# delta-only proof: with the ceiling raised above the canary rate, error-rate must NOT appear
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_FLAKY"
out="$(CANARY_MAX_ERROR_RATE=0.6 run_canary 2>&1)"; rc=$?
unset CANARY_MAX_ERROR_RATE
if printf '%s' "$out" | grep -qF "error-delta(" && ! printf '%s' "$out" | grep -qF "error-rate("; then
  N_OK=$((N_OK+1)); echo "  ok   delta-only: error-delta present, error-rate absent"
else N_BAD=$((N_BAD+1)); echo "  FAIL delta-only isolation"; printf '%s\n' "$out" | sed 's/^/       | /'; fi

# 5. p95 ratio breach (canary slow, ratio ceiling tightened)
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_SLOW"
CANARY_MAX_P95_RATIO=0.5 check "fail: canary p95 ratio" 1 "p95-ratio(" -- run_canary
unset CANARY_MAX_P95_RATIO

# 6. p95 absolute breach (ratio ceiling loosened so only abs fires)
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_SLOW"
CANARY_MAX_P95_RATIO=1000 CANARY_MAX_P95_ABS_MS=50 check "fail: canary p95 absolute" 1 "p95-abs(" -- run_canary
unset CANARY_MAX_P95_RATIO CANARY_MAX_P95_ABS_MS

# 7. sample shortfall
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_GOOD"
CANARY_MIN_SAMPLES=100 check "fail-closed: sample shortfall" 1 "sample-shortfall(" -- run_canary
unset CANARY_MIN_SAMPLES

# 8. canary dies after the ready gate
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_DIE"
check "fail: canary unreachable mid-soak" 1 "error-rate(" -- run_canary

# 9. stable unreachable mid-soak
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_GOOD"; STABLE_PORT_UNDER_TEST="$PORT_STABLE_ERR"
check "fail-closed: stable unreachable" 1 "stable-unreachable(" -- run_canary
STABLE_PORT_UNDER_TEST="$PORT_STABLE_GOOD"

# 10. no stable baseline -> skip, pass through, nothing created
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_GOOD"; : > "$SHIM_LOG"
SHIM_STABLE_ACTIVE=1 check "skip: no stable baseline (fresh/recovery host)" 0 "SKIP reason=no-stable-baseline" -- run_canary
if grep -q "pull" "$SHIM_LOG" || [ -f "$FIXTURE/foodshare-web-canary.container" ]; then
  N_BAD=$((N_BAD+1)); echo "  FAIL skip: canary artifacts created despite skip"
else N_OK=$((N_OK+1)); echo "  ok   skip: no canary artifacts created"; fi
SHIM_STABLE_ACTIVE=0

# 11. leftover canary from a killed run is reset
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_GOOD"
printf '[Container]\nContainerName=foodshare-web-canary\n' > "$FIXTURE/foodshare-web-canary.container"
mkdir -p "$FIXTURE/foodshare-web-canary.container.d"; echo stale > "$FIXTURE/foodshare-web-canary.container.d/50-image.conf"
: > "$SHIM_LOG"; rm -rf "$SHIM_CAPTURE"; mkdir -p "$SHIM_CAPTURE"
check "reset: leftover canary cleaned before soak" 0 "canary-gate: PASS" -- run_canary
if grep -q "systemctl --user stop foodshare-web-canary" "$SHIM_LOG" && grep -q "podman rm -f foodshare-web-canary" "$SHIM_LOG"; then
  N_OK=$((N_OK+1)); echo "  ok   reset: stop+rm invoked for leftover canary"
else N_BAD=$((N_BAD+1)); echo "  FAIL reset: no stop/rm for leftover canary"; fi

# 12. teardown on failure never touches the stable unit
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_ERR_AFTER_FIRST"
cp "$FIXTURE/foodshare-web.container" /tmp/canary-stable-backup.$$
: > "$SHIM_LOG"; rm -rf "$SHIM_CAPTURE"; mkdir -p "$SHIM_CAPTURE"
check "teardown: failing gate exits 1" 1 "canary-gate: FAIL" -- run_canary
if grep -E '(stop|restart|rm -f) foodshare-web( |$)' "$SHIM_LOG" | grep -qv canary; then
  N_BAD=$((N_BAD+1)); echo "  FAIL teardown: stable unit was touched"
else N_OK=$((N_OK+1)); echo "  ok   teardown: stable unit untouched"; fi
if diff -q "$FIXTURE/foodshare-web.container" /tmp/canary-stable-backup.$$ >/dev/null 2>&1; then
  N_OK=$((N_OK+1)); echo "  ok   teardown: stable unit file byte-identical"
else N_BAD=$((N_BAD+1)); echo "  FAIL teardown: stable unit file changed"; fi
rm -f /tmp/canary-stable-backup.$$
if [ -f "$FIXTURE/foodshare-web-canary.container" ]; then
  N_BAD=$((N_BAD+1)); echo "  FAIL teardown: canary unit file left behind"
else
  N_OK=$((N_OK+1)); echo "  ok   teardown: canary unit file removed"
fi

# 12b. deploy-time artifact verification (t_504625c4): unsigned candidate
# refused before any pull; missing gate binary refused too.
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_GOOD"; : > "$SHIM_LOG"; rm -rf "$SHIM_CAPTURE"; mkdir -p "$SHIM_CAPTURE"
FAIL_VERIFY_IMAGE=1 check "fail-closed: unsigned candidate refused" 1 "reason=image-signature" -- run_canary
if grep -q "pull" "$SHIM_LOG"; then
  N_BAD=$((N_BAD+1)); echo "  FAIL sig-gate: candidate pulled despite refusal"
else N_OK=$((N_OK+1)); echo "  ok   sig-gate: no pull after refusal"; fi
if grep -q "verify-image" "$SHIM_LOG"; then
  N_OK=$((N_OK+1)); echo "  ok   sig-gate: gate invoked with the candidate ref"
else N_BAD=$((N_BAD+1)); echo "  FAIL sig-gate: gate not invoked"; fi
FAIL_VERIFY_IMAGE=0
CANARY_VERIFY_IMAGE_BIN="/nonexistent/verify-deploy-image.sh" check "fail-closed: missing gate binary refused" 1 "image-signature-gate-missing" -- run_canary
CANARY_VERIFY_IMAGE_BIN=""

# 13-15. usage and shape errors
FIXTURE="$(mk_fixture root)"; CANARY_PORT_UNDER_TEST="$PORT_GOOD"
check "usage: missing DEPLOY_IMAGE" 2 "DEPLOY_IMAGE is required" -- env -i PATH="$PATH" HOME="$HOME" FOODSHARE_CANARY_UNIT_DIR="$FIXTURE" DEPLOY_SHA="$SHA_OK" bash "$CANARY"
DEPLOY_IMAGE_OVERRIDE="ghcr.io/foodshareclub/foodshare-web:latest" check "shape: image ref without digest" 1 "image-ref-not-digest" -- run_canary
DEPLOY_IMAGE_OVERRIDE="$REF_OK"
DEPLOY_SHA_OVERRIDE="not-a-sha" check "shape: DEPLOY_SHA not 40-hex" 1 "sha-not-40-hex" -- run_canary
DEPLOY_SHA_OVERRIDE="$SHA_OK"

echo
echo "battery result: ${N_OK} asserted-ok, ${N_BAD} failed"
[ "$N_BAD" = 0 ]
