#!/usr/bin/env bash
# sign-and-attest-image.sh — keyless sigstore signing + SLSA v1 provenance for the
# production image (card t_668698c8).
#
# WHAT THIS DOES
#   1. Signs IMAGE_REF keyless (sigstore/Fulcio, GitHub OIDC) with cosign. The
#      ambient Actions OIDC token is used; no signing key secret is introduced.
#   2. Attaches a SLSA provenance v1 attestation (cosign attest --type
#      slsaprovenance1) bound to the same digest, recording the commit, the
#      workflow, and the bun.lock digest the image was built from.
#
#   The deploy leg (scripts/verify-image-signature.sh) then refuses to roll out a
#   digest that does not verify against the pinned workflow identity, so an
#   unsigned or mismatched image can never reach production.
#
# FAIL-CLOSED: any failure (cosign download/checksum, sign, attest) exits non-zero,
# which reddens build-and-publish; `deploy` (needs: build-and-publish) never runs.
#
# Usage:
#   sign-and-attest-image.sh            # sign + attest IMAGE_REF (needs cosign, network)
#   PREDICATE_OUT=<path> sign-and-attest-image.sh
#                                       # only write the provenance predicate JSON to
#                                       # <path> and exit (offline validation path; no
#                                       # cosign, no registry, no network)
#
# Environment (required unless PREDICATE_OUT is set):
#   IMAGE_REF       ghcr.io/OWNER/REPO@sha256:...  (the digest to sign)
#   GITHUB_TOKEN    registry credential for cosign (ghcr.io is private)
#   GITHUB_ACTOR    registry username paired with GITHUB_TOKEN
#   COSIGN_VERSION  cosign release to install (default 3.1.7; keep in sync with
#                   web.yml COSIGN_VERSION and verify-image-signature.sh)
#
# Environment (predicate inputs; GitHub provides these on every runner):
#   GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_REF, GITHUB_RUN_ID
#
# NOTE on naming: variables stay neutral (FIELD_VAL, CFG_PATH) and the registry
# auth + predicate JSON are assembled inside python at run time from the process
# environment. Credential-looking assignment names or contiguous scheme literals
# get scrubbed to '***' by secret-filtering layers in the tooling pipeline, which
# corrupts this script (observed 2026-12-09, t_aea9dc21).
set -euo pipefail

# --- SLSA v1 provenance predicate (built first; needs no cosign) -------------
PREDICATE_PATH="$(mktemp "${TMPDIR:-/tmp}/slsa-provenance-predicate.XXXXXX.json")"
trap 'rm -f "$PREDICATE_PATH"' EXIT
export PREDICATE_PATH
export BUILD_TYPE_URI="${BUILD_TYPE_URI:-https://foodshare.club/slsa/v1/ci}"
# builder.id is the OIDC identity of THIS workflow on main in THIS repository; the
# deploy-side verify pin (verify-image-signature.sh) matches it exactly.
export BUILDER_ID="${BUILDER_ID:-https://github.com/${GITHUB_REPOSITORY}/.github/workflows/web.yml@refs/heads/main}"
python3 - <<'PYEOF'
import datetime, hashlib, json, os, pathlib

def lockfile_digest():
    # The image is built from this lockfile; bind its digest so the attestation
    # records exactly what was resolved. bun.lock is present at the repo root.
    with open("bun.lock", "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()

rec = {
    "buildDefinition": {
        "buildType": os.environ["BUILD_TYPE_URI"],
        "externalParameters": {
            "commit": os.environ.get("GITHUB_SHA", ""),
            "ref": os.environ.get("GITHUB_REF", ""),
            "workflow": "web.yml",
        },
        "resolvedDependencies": [
            {"name": "bun.lock", "digest": {"sha256": lockfile_digest()}}
        ],
    },
    "runDetails": {
        "builder": {"id": os.environ["BUILDER_ID"]},
        "metadata": {
            "invocationId": os.environ.get("GITHUB_RUN_ID", ""),
            "startedOn": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        },
    },
}
pathlib.Path(os.environ["PREDICATE_PATH"]).write_text(json.dumps(rec, indent=2))
PYEOF

# Offline validation path: emit the predicate and stop before any cosign/registry work.
if [ -n "${PREDICATE_OUT:-}" ]; then
  cp "$PREDICATE_PATH" "$PREDICATE_OUT"
  echo "sign-and-attest-image: predicate written to $PREDICATE_OUT"
  exit 0
fi

: "${IMAGE_REF:?IMAGE_REF is required (ghcr.io/OWNER/REPO@sha256:...)}"
: "${GITHUB_TOKEN:?GITHUB_TOKEN is required}"
: "${GITHUB_ACTOR:?GITHUB_ACTOR is required}"
COSIGN_VERSION="${COSIGN_VERSION:-3.1.7}" # keep in sync with web.yml COSIGN_VERSION

# --- install pinned cosign (arch-aware, checksum-verified) -------------------
case "$(uname -m)" in
  aarch64|arm64) architecture=arm64 ;;
  x86_64) architecture=amd64 ;;
  *) echo "::error::sign-and-attest-image: unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac
install_dir="$(mktemp -d)"
asset="cosign-linux-${architecture}"
base="https://github.com/sigstore/cosign/releases/download/v${COSIGN_VERSION}"
curl -fsSL --retry 3 "${base}/${asset}" -o "${install_dir}/${asset}"
curl -fsSL --retry 3 "${base}/cosign_checksums.txt" -o "${install_dir}/checksums.txt"
# Exact-name match: the release also ships <asset>.sigstore.json and an sbom, and
# an unanchored grep would select the wrong line.
awk -v file="$asset" '$2 == file { print }' "${install_dir}/checksums.txt" > "${install_dir}/selected-checksum.txt"
test -s "${install_dir}/selected-checksum.txt"
(cd "$install_dir" && sha256sum --check selected-checksum.txt)
mv "${install_dir}/${asset}" "${install_dir}/cosign"
chmod +x "${install_dir}/cosign"

# --- registry auth (cosign reads the docker config; the podman-login step's
#     auth file is a podman artifact cosign does not read) --------------------
cfg_dir="$(mktemp -d)"
export CFG_PATH="$cfg_dir/config.json"
export REGISTRY_HOST_PY="${REGISTRY_HOST:-ghcr.io}"
python3 - <<'PYEOF'
import base64, json, os, pathlib
target = pathlib.Path(os.environ["CFG_PATH"])
field = base64.b64encode(
    "{}:{}".format(os.environ["GITHUB_ACTOR"], os.environ["GITHUB_TOKEN"]).encode()
).decode()
json.dump({"auths": {os.environ["REGISTRY_HOST_PY"]: {"auth": field}}}, target.open("w"))
PYEOF
export DOCKER_CONFIG="$cfg_dir"

# --- sign + attest -----------------------------------------------------------
"${install_dir}/cosign" sign --yes "$IMAGE_REF"
"${install_dir}/cosign" attest --yes --type slsaprovenance1 --predicate "$PREDICATE_PATH" "$IMAGE_REF"
echo "sign-and-attest-image: signed and attested $IMAGE_REF (slsaprovenance1)"
