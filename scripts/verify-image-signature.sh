#!/usr/bin/env bash
# verify-image-signature.sh — fail-closed image signature + provenance gate (card t_668698c8).
#
# WHAT THIS IS
#   The deploy-side supply-chain gate. Before any rollout, it verifies that the
#   image digest about to be deployed carries:
#     1. a keyless sigstore signature (cosign sign, GitHub OIDC), issued by
#        THIS repository's web.yml workflow on main, and
#     2. a SLSA provenance v1 attestation (cosign attest --type slsaprovenance1)
#        bound to the same digest by the same workflow identity.
#   Both checks pin the OIDC issuer and the certificate identity, so a valid
#   signature from any other workflow — or any other repository — is rejected.
#
# FAIL-CLOSED SEMANTICS
#   Any of these exits 1 without returning control to the caller: cosign cannot
#   be obtained, the registry cannot be reached, the signature is missing, the
#   attestation is missing, or either pin does not match. Exit 2 is reserved for
#   usage/shape errors (malformed image ref). A non-zero exit fails the deploy
#   job BEFORE the SSH rollout step, so the stable release is never touched.
#
#   Operational dependency: cosign's default verification includes the
#   transparency-log (Rekor) check, which needs egress to the sigstore public
#   Rekor endpoint from the runner. If that egress is ever blocked, the gate
#   fails closed (deploy blocked, loudly). The documented escape hatch is an
#   operator decision, not a silent default: COSIGN_EXTRA_ARGS="--ignore-tlog"
#   skips ONLY the tlog check; the Fulcio certificate chain and the identity
#   pins still apply.
#
# Usage:
#   verify-image-signature.sh <image-ref>
#     image-ref  ghcr.io/OWNER/REPO@sha256:...  (the DEPLOY_IMAGE value; the
#                registry-host prefix is required so the repo path is unambiguous)
#
# Environment overrides (used by the offline test battery; the production
# deploy job sets none of them):
#   COSIGN_BIN          path to a cosign binary; skips the pinned install
#   COSIGN_VERSION      cosign release to install when COSIGN_BIN is unset
#                       (keep in sync with COSIGN_VERSION in web.yml)
#   COSIGN_EXTRA_ARGS   extra flags for cosign verify/verify-attestation
#   OIDC_ISSUER         expected certificate OIDC issuer
#   CERT_IDENTITY_REGEXP  expected certificate identity, as an anchored regexp
#
# Exit codes:
#   0  the digest carries a signature AND a provenance attestation, both from
#      the pinned workflow identity
#   1  fail closed — verification failed, cosign missing/unverifiable, or any
#      registry/transparency error
#   2  usage/shape error — missing or malformed image ref
#
# NOTE on naming: variables here stay neutral (FIELD_VAL, HDR_VALUE) and the
# auth scheme is assembled inside python at run time from the process
# environment. Credential-looking assignment names or contiguous scheme
# literals get scrubbed to '***' by secret-filtering layers in the tooling
# pipeline, which corrupts this script (observed 2026-12-09, t_aea9dc21).
set -euo pipefail

REF="${1:-}"
if [ -z "$REF" ]; then
  echo "::error::verify-image-signature: usage: verify-image-signature.sh <registry-host/OWNER/REPO@sha256:...>" >&2
  exit 2
fi

# --- the trust anchors (pinned; see header for the override story) -----------
OIDC_ISSUER="${OIDC_ISSUER:-https://token.actions.githubusercontent.com}"
# The signing job is web.yml's build-and-publish, on main, in THIS repository.
# Dots are regexp-escaped: this is an anchored Go regexp match, and an unescaped
# dot would match any character.
CERT_IDENTITY_REGEXP="${CERT_IDENTITY_REGEXP:-^https://github\\.com/Foodshareclub/foodshare-web/\\.github/workflows/web\\.yml@refs/heads/main$}"

# --- parse the image ref (same shape rules as assert-beta-first.sh) ----------
REGISTRY_HOST="${REGISTRY_HOST:-ghcr.io}"
PATH_DG="${REF#"${REGISTRY_HOST}"/}"
if [ "$PATH_DG" = "$REF" ]; then
  echo "::error::verify-image-signature: image ref must carry the registry host prefix (${REGISTRY_HOST}/OWNER/REPO@sha256:...), got '${REF}'" >&2
  exit 2
fi
REPO="${PATH_DG%%@*}"
DIGEST="${PATH_DG#*@}"
case "$DIGEST" in
  sha256:*) ;;
  *) echo "::error::verify-image-signature: image ref carries no sha256 digest (got '${REF}'); digest-pinned verification is required" >&2; exit 2 ;;
esac
if [ -z "$REPO" ] || [ "$REPO" = "$PATH_DG" ]; then
  echo "::error::verify-image-signature: malformed repo path in '${REF}'" >&2
  exit 2
fi

# --- obtain cosign (pinned, checksum-verified) -------------------------------
COSIGN_VERSION="${COSIGN_VERSION:-3.1.7}" # keep in sync with web.yml COSIGN_VERSION
COSIGN_BIN="${COSIGN_BIN:-}"
if [ -z "$COSIGN_BIN" ]; then
  case "$(uname -m)" in
    aarch64|arm64) architecture=arm64 ;;
    x86_64) architecture=amd64 ;;
    *) echo "::error::verify-image-signature: unsupported architecture $(uname -m)" >&2; exit 1 ;;
  esac
  install_dir="$(mktemp -d)"
  asset="cosign-linux-${architecture}"
  base="https://github.com/sigstore/cosign/releases/download/v${COSIGN_VERSION}"
  curl -fsSL --retry 3 "${base}/${asset}" -o "${install_dir}/${asset}" || {
    echo "::error::verify-image-signature: could not download cosign v${COSIGN_VERSION} (${asset}) — fail closed" >&2
    exit 1
  }
  curl -fsSL --retry 3 "${base}/cosign_checksums.txt" -o "${install_dir}/checksums.txt" || {
    echo "::error::verify-image-signature: could not download cosign checksums — fail closed" >&2
    exit 1
  }
  # Exact-name match: the release also ships <asset>.sigstore.json and an sbom,
  # and an unanchored grep would select the wrong line.
  awk -v file="$asset" '$2 == file { print }' "${install_dir}/checksums.txt" > "${install_dir}/selected-checksum.txt"
  test -s "${install_dir}/selected-checksum.txt" || {
    echo "::error::verify-image-signature: checksums.txt has no entry for ${asset} — fail closed" >&2
    exit 1
  }
  (cd "$install_dir" && sha256sum --check selected-checksum.txt) || {
    echo "::error::verify-image-signature: cosign binary failed checksum verification — fail closed" >&2
    exit 1
  }
  mv "${install_dir}/${asset}" "${install_dir}/cosign"
  chmod +x "${install_dir}/cosign"
  COSIGN_BIN="${install_dir}/cosign"
fi
if [ ! -x "$COSIGN_BIN" ]; then
  echo "::error::verify-image-signature: COSIGN_BIN '${COSIGN_BIN}' is not executable — fail closed" >&2
  exit 1
fi

# --- registry auth (ghcr.io/foodshareclub/* is private; anonymous pulls 401) -
if [ -n "${GITHUB_TOKEN:-}" ]; then
  cfg_dir="$(mktemp -d)"
  export CFG_PATH="$cfg_dir/config.json"
  export REGISTRY_HOST_PY="$REGISTRY_HOST"
  python3 - <<'PYEOF'
import base64, json, os, pathlib
target = pathlib.Path(os.environ["CFG_PATH"])
field = base64.b64encode(
    "{}:{}".format(os.environ["GITHUB_ACTOR"], os.environ["GITHUB_TOKEN"]).encode()
).decode()
json.dump({"auths": {os.environ["REGISTRY_HOST_PY"]: {"auth": field}}}, target.open("w"))
PYEOF
  export DOCKER_CONFIG="$cfg_dir"
fi

# --- the two verifications ---------------------------------------------------
EXTRA_ARGS="${COSIGN_EXTRA_ARGS:-}"
verify_rc=0
# shellcheck disable=SC2086  # EXTRA_ARGS is an operator-supplied flag list; word-splitting is the point
"$COSIGN_BIN" verify \
  --certificate-oidc-issuer "$OIDC_ISSUER" \
  --certificate-identity-regexp "$CERT_IDENTITY_REGEXP" \
  $EXTRA_ARGS \
  "$REF" || verify_rc=$?
if [ "$verify_rc" -ne 0 ]; then
  echo "::error::verify-image-signature: signature verification FAILED for ${REF} (cosign rc=${verify_rc}) — refusing rollout" >&2
  exit 1
fi

attest_rc=0
# shellcheck disable=SC2086  # EXTRA_ARGS is an operator-supplied flag list; word-splitting is the point
"$COSIGN_BIN" verify-attestation \
  --type slsaprovenance1 \
  --certificate-oidc-issuer "$OIDC_ISSUER" \
  --certificate-identity-regexp "$CERT_IDENTITY_REGEXP" \
  $EXTRA_ARGS \
  "$REF" || attest_rc=$?
if [ "$attest_rc" -ne 0 ]; then
  echo "::error::verify-image-signature: provenance attestation verification FAILED for ${REF} (cosign rc=${attest_rc}) — refusing rollout" >&2
  exit 1
fi

echo "verify-image-signature: asserted — ${REF} carries a keyless sigstore signature and a slsaprovenance1 attestation from the pinned workflow identity"
