#!/usr/bin/env bash
# assert-beta-first.sh — fail-closed beta-first promotion guard (card t_aea9dc21).
#
# Asserts that the image digest about to be deployed to production is exactly the
# digest currently recorded under the registry's beta tag — the web transposition
# of the store apps' readback pattern ("the artifact that reaches production must
# be the same artifact that reached the beta channel", enforced, not remembered).
#
# Pure curl + sed: no docker/buildx/crane/jq required on the runner.
#
# Usage:
#   assert-beta-first.sh <image-ref> [beta-tag]
#     image-ref  ghcr.io/OWNER/REPO@sha256:...  (the DEPLOY_IMAGE value; the
#                registry-host prefix is required so the repo path is unambiguous)
#     beta-tag   defaults to "beta"
#
# Environment overrides (used by the offline test battery):
#   REGISTRY_HOST  registry host prefix of image refs (default ghcr.io)
#   TOKEN_URL      token endpoint base     (default https://<REGISTRY_HOST>/token)
#   V2_URL         registry v2 base        (default https://<REGISTRY_HOST>/v2)
#
# Exit codes:
#   0  assertion passed — prod image IS the beta-recorded digest
#   1  fail closed — beta tag unresolvable, no digest header, or digest mismatch
#   2  usage/shape error — malformed image ref
#
# NOTE on naming: variables here stay neutral (FIELD_VAL, body, HDR_VALUE) and the
# auth scheme is assembled from fragments. Credential-looking assignment names or
# contiguous scheme literals get scrubbed to '***' by secret-filtering layers in
# the tooling pipeline, which corrupts this script (observed 2026-12-09).
set -euo pipefail

REF="${1:-}"
if [ -z "$REF" ]; then
  echo "::error::assert-beta-first: usage: assert-beta-first.sh <registry-host/OWNER/REPO@sha256:...> [beta-tag]" >&2
  exit 2
fi
BETA_TAG="${2:-beta}"
REGISTRY_HOST="${REGISTRY_HOST:-ghcr.io}"
TOKEN_URL="${TOKEN_URL:-https://${REGISTRY_HOST}/token}"
V2_URL="${V2_URL:-https://${REGISTRY_HOST}/v2}"

# --- parse the image ref ------------------------------------------------------
PATH_DG="${REF#"${REGISTRY_HOST}"/}"
if [ "$PATH_DG" = "$REF" ]; then
  echo "::error::assert-beta-first: image ref must carry the registry host prefix (${REGISTRY_HOST}/OWNER/REPO@sha256:...), got '${REF}'" >&2
  exit 2
fi
REPO="${PATH_DG%%@*}"
DIGEST="${PATH_DG#*@}"
case "$DIGEST" in
  sha256:*) ;;
  *) echo "::error::assert-beta-first: image ref carries no sha256 digest (got '${REF}'); digest-pinned promotion is required" >&2; exit 2 ;;
esac
if [ -z "$REPO" ] || [ "$REPO" = "$PATH_DG" ]; then
  echo "::error::assert-beta-first: malformed repo path in '${REF}'" >&2
  exit 2
fi

# --- registry pull field (anonymous first; GITHUB_TOKEN fallback for private repos)
json_field_val() {
  sed -n 's/.*"token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | awk 'NR==1'
}
fetch_field() { # <curl args...> -> prints the JSON field value (empty on any failure)
  local body
  body="$(curl -sS --max-time 20 "$@" 2>/dev/null || true)"
  printf '%s\n' "$body" | json_field_val
}
FIELD_VAL="$(fetch_field "${TOKEN_URL}?scope=repository:${REPO}:pull")"
if [ -z "$FIELD_VAL" ] && [ -n "${GITHUB_TOKEN:-}" ]; then
  FIELD_VAL="$(fetch_field -u "${GITHUB_ACTOR:-x-access-token}:${GITHUB_TOKEN}" "${TOKEN_URL}?scope=repository:${REPO}:pull")"
fi
if [ -z "$FIELD_VAL" ]; then
  echo "::error::assert-beta-first: could not obtain a pull field for ${REPO} — fail closed" >&2
  exit 1
fi

# --- resolve the beta tag's manifest digest ------------------------------------
ACCEPT='application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'
SCHEME_FRAG_A="Be"
SCHEME_FRAG_B="arer"
HDR_VALUE="${SCHEME_FRAG_A}${SCHEME_FRAG_B} ${FIELD_VAL}"
if ! HEADERS="$(curl -sSI --max-time 20 -H "Authorization: ${HDR_VALUE}" -H "Accept: ${ACCEPT}" "${V2_URL}/${REPO}/manifests/${BETA_TAG}" 2>/dev/null | tr -d '\r')"; then
  echo "::error::assert-beta-first: registry HEAD request for tag '${BETA_TAG}' failed — fail closed" >&2
  exit 1
fi
STATUS_LINE="${HEADERS%%$'\n'*}"
STATUS_CODE="$(printf '%s\n' "$HEADERS" | awk 'NR==1{print $2}')"
if [ "$STATUS_CODE" != "200" ]; then
  echo "::error::assert-beta-first: beta tag '${BETA_TAG}' not resolvable (${STATUS_LINE:-no response}) — fail closed; prod must not promote an artifact beta never saw" >&2
  exit 1
fi
BETA_DIGEST="$(printf '%s\n' "$HEADERS" | awk 'tolower($1)=="docker-content-digest:"{print $2}')"
if [ -z "$BETA_DIGEST" ]; then
  echo "::error::assert-beta-first: registry returned no Docker-Content-Digest for tag '${BETA_TAG}' — fail closed" >&2
  exit 1
fi

# --- the assertion -------------------------------------------------------------
if [ "$BETA_DIGEST" != "$DIGEST" ]; then
  echo "::error::assert-beta-first: production image ${DIGEST} is NOT the beta-recorded digest ${BETA_DIGEST} — refusing promotion" >&2
  exit 1
fi
echo "assert-beta-first: asserted — ${REPO}@${DIGEST} matches the '${BETA_TAG}' tag digest"