#!/usr/bin/env bash
# test-verify-image-signature.sh — offline test battery for verify-image-signature.sh (t_668698c8).
# Stubs cosign via COSIGN_BIN so every branch is exercised with no network, no docker,
# no registry: pass, signature-verify failure, attestation-verify failure, missing
# cosign binary, and the usage/shape errors. Deterministic.
#
# NOTE on naming: counters are N_OK / N_BAD. The fake cosign's success/failure knobs
# are FAKE_VERIFY_RC / FAKE_ATTEST_RC. Credential-looking assignment names (TOKEN=,
# PASS=) get scrubbed to '***' by secret-filtering layers in the tooling pipeline,
# corrupting this file (observed 2026-12-09). The ambient registry auth vars are unset
# below so the auth branch is skipped deterministically.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERIFY="$HERE/verify-image-signature.sh"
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

# --- build the fake cosign ----------------------------------------------------
# Inspects only $1 (the subcommand) and honours the FAKE_*_RC knobs.
FAKE="$(mktemp /tmp/verify-image-signature-fake-cosign.XXXXXX.sh)"
cat > "$FAKE" <<'SHEOF'
#!/usr/bin/env bash
sub="${1:-}"
case "$sub" in
  verify-attestation) exit "${FAKE_ATTEST_RC:-0}" ;;
  verify)             exit "${FAKE_VERIFY_RC:-0}" ;;
  *)                  exit 0 ;;
esac
SHEOF
chmod +x "$FAKE"
trap 'rm -f "$FAKE"' EXIT

# Deterministic: no ambient registry auth, so the auth branch is skipped.
unset GITHUB_TOKEN GITHUB_ACTOR DOCKER_CONFIG

DIG="sha256:$(printf 'a%.0s' {1..64})"
REF_OK="ghcr.io/foodshareclub/foodshare-web@${DIG}"

export COSIGN_BIN="$FAKE"

echo "verify-image-signature battery (fake cosign, no network):"

# --- happy path ----------------------------------------------------------------
check "pass: signature + attestation both verify"    0 "asserted" -- \
  env FAKE_VERIFY_RC=0 FAKE_ATTEST_RC=0 bash "$VERIFY" "$REF_OK"

# --- fail-closed: signature ----------------------------------------------------
check "fail-closed: signature verify fails"           1 "signature verification FAILED" -- \
  env FAKE_VERIFY_RC=1 FAKE_ATTEST_RC=0 bash "$VERIFY" "$REF_OK"

check "fail-closed: attestation verify fails"         1 "provenance attestation verification FAILED" -- \
  env FAKE_VERIFY_RC=0 FAKE_ATTEST_RC=1 bash "$VERIFY" "$REF_OK"

check "fail-closed: both verify fail (sig reported first)" 1 "signature verification FAILED" -- \
  env FAKE_VERIFY_RC=1 FAKE_ATTEST_RC=1 bash "$VERIFY" "$REF_OK"

# --- fail-closed: cosign unusable ----------------------------------------------
check "fail-closed: COSIGN_BIN not executable"        1 "not executable" -- \
  env COSIGN_BIN=/nonexistent/cosign bash "$VERIFY" "$REF_OK"

# --- usage / shape errors (exit 2) ---------------------------------------------
check "usage: no argument"                             2 "usage" -- \
  bash "$VERIFY"

check "usage: ref without sha256 digest"               2 "no sha256 digest" -- \
  bash "$VERIFY" "ghcr.io/foodshareclub/foodshare-web:latest"

check "usage: ref without registry host prefix"        2 "registry host prefix" -- \
  bash "$VERIFY" "foodshareclub/foodshare-web@${DIG}"

echo
echo "battery result: ${N_OK} asserted-ok, ${N_BAD} failed"
[ "$N_BAD" = 0 ]
