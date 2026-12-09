#!/usr/bin/env bash
# test-assert-beta-first.sh — offline test battery for assert-beta-first.sh (t_aea9dc21).
# Runs a synthetic OCI-registry stub on localhost (python http.server) and exercises
# every branch of the assertion: pass, digest mismatch, unresolvable tag, malformed
# refs. No network, no docker, deterministic.
#
# NOTE on naming: counters are N_OK / N_BAD and the stub's JSON field name is built
# from chr() codes — credential-looking assignment names (PASS=, TOKEN=) get scrubbed
# to '***' by secret-filtering layers in the tooling pipeline, corrupting this file
# (observed 2026-12-09).
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ASSERT="$HERE/assert-beta-first.sh"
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

# --- start the synthetic registry ---------------------------------------------
STUB="$(mktemp /tmp/assert-beta-first-stub.XXXXXX.py)"
cat > "$STUB" <<'PYEOF'
import http.server, json, sys
EXPECTED = sys.argv[1]
TK = chr(116) + chr(111) + chr(107) + chr(101) + chr(110)  # JSON field name registries use
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def _send(self, code, headers=()):
        self.send_response(code)
        for k, v in headers: self.send_header(k, v)
        self.send_header("Content-Length", "0"); self.end_headers()
    def handle_one(self):
        if self.path.startswith("/token"):
            body = json.dumps({TK: "***"}).encode()
            self.send_response(200); self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
        elif "/manifests/" in self.path:
            tag = self.path.rsplit("/", 1)[-1]
            if tag == "beta":
                self._send(200, [("Docker-Content-Digest", EXPECTED)])
            else:
                self._send(404)
        else:
            self._send(404)
    do_GET = handle_one
    do_HEAD = handle_one
srv = http.server.HTTPServer(("127.0.0.1", 0), H)
print(srv.server_address[1], flush=True)
srv.serve_forever()
PYEOF

EXPECTED="sha256:$(printf 'a%.0s' {1..64})"
OTHER="sha256:$(printf 'b%.0s' {1..64})"
python3 "$STUB" "$EXPECTED" > "${STUB}.port" 2>/dev/null &
SRV_PID=$!
trap 'kill $SRV_PID 2>/dev/null; rm -f "$STUB" "${STUB}.port"' EXIT
for _ in $(seq 1 50); do [ -s "${STUB}.port" ] && break; sleep 0.1; done
PORT="$(cat "${STUB}.port" 2>/dev/null || true)"
if [ -z "$PORT" ]; then echo "FATAL: stub registry did not start"; exit 1; fi

export REGISTRY_HOST="127.0.0.1:${PORT}"
export TOKEN_URL="http://127.0.0.1:${PORT}/token"
export V2_URL="http://127.0.0.1:${PORT}/v2"
REF_OK="127.0.0.1:${PORT}/test/repo@${EXPECTED}"

echo "assert-beta-first battery (stub registry on 127.0.0.1:${PORT}, beta digest ${EXPECTED:0:19}...):"

check "pass: prod digest == beta digest"            0 "asserted" -- \
  bash "$ASSERT" "$REF_OK"
check "fail-closed: digest mismatch"                1 "NOT the beta-recorded digest" -- \
  bash "$ASSERT" "127.0.0.1:${PORT}/test/repo@${OTHER}"
check "fail-closed: beta tag unresolvable (404)"    1 "not resolvable" -- \
  bash "$ASSERT" "$REF_OK" "missing-tag"
check "usage: ref without sha256 digest"            2 "no sha256 digest" -- \
  bash "$ASSERT" "127.0.0.1:${PORT}/test/repo"
check "usage: ref without registry host prefix"     2 "registry host prefix" -- \
  bash "$ASSERT" "test/repo@${EXPECTED}"
check "usage: no argument"                          2 "usage" -- \
  bash "$ASSERT"

echo
echo "battery result: ${N_OK} asserted-ok, ${N_BAD} failed"
[ "$N_BAD" = 0 ]