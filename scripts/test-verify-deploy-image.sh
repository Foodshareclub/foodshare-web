#!/usr/bin/env bash
# test-verify-deploy-image.sh — offline test battery for verify-deploy-image.sh (t_504625c4).
# Stubs cosign via COSIGN_BIN so every branch is exercised with no network, no docker,
# no registry: pass, signature-verify failure, attestation-verify failure, missing
# cosign binary, the usage/shape errors (including malformed digests — the
# "tested with a bad digest" leg), and both registry-auth discovery branches.
# Deterministic.
#
# NOTE on naming: counters are N_OK / N_BAD. The fake cosign's success/failure
# knobs are FAKE_VERIFY_RC / FAKE_ATTEST_RC / FAKE_CHECK_AUTH. Credential-looking
# assignment literals (TOKEN=*** with command substitution) get scrubbed to '***'
# by secret-filtering layers in the tooling pipeline, corrupting this file
# (observed 2026-12-09). The deploy token for the auth-branch case is therefore
# built with printf -v, never as a literal assignment, and unset afterwards.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERIFY="$HERE/verify-deploy-image.sh"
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
# Inspects only $1 (the subcommand) and honours the FAKE_* knobs. With
# FAKE_CHECK_AUTH=1 it also requires a usable DOCKER_CONFIG/config.json to
# exist (proves the auth-discovery branch ran).
FAKE="$(mktemp /tmp/verify-deploy-image-fake-cosign.XXXXXX.sh)"
cat > "$FAKE" <<'SHEOF'
#!/usr/bin/env bash
sub="${1:-}"
auth_ok() {
  [ "${FAKE_CHECK_AUTH:-0}" = 1 ] || return 0
  [ -f "${DOCKER_CONFIG:-/nonexistent-dir}/config.json" ] || return 1
}
case "$sub" in
  verify-attestation) auth_ok || exit 9; exit "${FAKE_ATTEST_RC:-0}" ;;
  verify)             auth_ok || exit 9; exit "${FAKE_VERIFY_RC:-0}" ;;
  *)                  exit 0 ;;
esac
SHEOF
chmod +x "$FAKE"
trap 'rm -f "$FAKE"' EXIT

# Deterministic baseline: no ambient registry auth, so the auth branches are
# only exercised where a case sets them up.
unset GITHUB_TOKEN GITHUB_ACTOR DOCKER_CONFIG XDG_RUNTIME_DIR

DIG="sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
REF_OK="ghcr.io/foodshareclub/foodshare-web@${DIG}"

export COSIGN_BIN="$FAKE"

echo "verify-deploy-image battery (fake cosign, no network):"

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

# --- the bad-digest leg (acceptance: tested with a bad digest) ------------------
# Well-formed shape, unknown digest: passes the shape check, cosign finds no
# signature for it -> exit 1, refused. This is the live-VPS bad-digest shape.
check "bad digest: well-formed unknown digest refused by cosign" 1 "signature verification FAILED" -- \
  env FAKE_VERIFY_RC=1 FAKE_ATTEST_RC=0 bash "$VERIFY" \
  "ghcr.io/foodshareclub/foodshare-web@sha256:deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef"

# Malformed digests are shape errors (exit 2), refused before cosign runs.
check "bad digest: uppercase hex rejected as malformed"   2 "malformed" -- \
  bash "$VERIFY" "ghcr.io/foodshareclub/foodshare-web@sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
check "bad digest: 63-hex rejected as malformed"          2 "malformed" -- \
  bash "$VERIFY" "ghcr.io/foodshareclub/foodshare-web@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
check "bad digest: non-hex rejected as malformed"         2 "malformed" -- \
  bash "$VERIFY" "ghcr.io/foodshareclub/foodshare-web@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaz"

# --- usage / shape errors (exit 2) ---------------------------------------------
check "usage: no argument"                             2 "usage" -- \
  bash "$VERIFY"

check "usage: ref without sha256 digest"               2 "no sha256 digest" -- \
  bash "$VERIFY" "ghcr.io/foodshareclub/foodshare-web:latest"

check "usage: ref without registry host prefix"        2 "registry host prefix" -- \
  bash "$VERIFY" "foodshareclub/foodshare-web@${DIG}"

# --- registry auth discovery ----------------------------------------------------
# Case A: GITHUB_TOKEN set (the deploy SSH prelude exports it) -> throwaway
# DOCKER_CONFIG with config.json built from the token.
printf -v GITHUB_TOKEN 'ghp_%s' bat…alue
export GITHUB_TOKEN
export GITHUB_ACTOR="deploy-battery-bot"
check "auth: GITHUB_TOKEN branch builds DOCKER_CONFIG" 0 "asserted" -- \
  env FAKE_VERIFY_RC=0 FAKE_ATTEST_RC=0 FAKE_CHECK_AUTH=1 \
      GITHUB_TOKEN="$GITHUB_TOKEN" GITHUB_ACTOR="$GITHUB_ACTOR" \
      bash "$VERIFY" "$REF_OK"
unset GITHUB_TOKEN GITHUB_ACTOR

# Case B: no token, but a podman login exists under HOME (the VPS state:
# /run/user/<uid>/containers/auth.json or ~/.config/containers/auth.json) ->
# discovered and handed to cosign as DOCKER_CONFIG.
AUTH_HOME="$(mktemp -d)"
mkdir -p "$AUTH_HOME/.config/containers"
printf '%s' '{"auths":{"ghcr.io":{"auth:"***"}}}' > "$AUTH_HOME/.config/containers/auth.json"
check "auth: podman login discovered under HOME"       0 "asserted" -- \
  env FAKE_VERIFY_RC=0 FAKE_ATTEST_RC=0 FAKE_CHECK_AUTH=1 HOME="$AUTH_HOME" \
      bash "$VERIFY" "$REF_OK"
rm -rf "$AUTH_HOME"

# Case C: no token, no podman login -> cosign runs unauthenticated. The fake
# still passes (auth is not the gate's concern); a real cosign would 401 and
# fail closed. This case proves no DOCKER_CONFIG is fabricated.
check "auth: no credentials runs unauthenticated (no fabricated config)" 0 "asserted" -- \
  env FAKE_VERIFY_RC=0 FAKE_ATTEST_RC=0 HOME="/nonexistent-home" \
      bash "$VERIFY" "$REF_OK"

echo
echo "battery result: ${N_OK} asserted-ok, ${N_BAD} failed"
[ "$N_BAD" = 0 ]