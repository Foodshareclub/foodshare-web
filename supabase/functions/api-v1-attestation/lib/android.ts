/**
 * Android attestation verification handlers.
 *
 * Google Play Integrity API verification and deprecated SafetyNet fallback.
 * Includes Google OAuth2 token management for API authentication.
 *
 * @module api-v1-attestation/lib/android
 */

import { logger } from "../../_shared/logger.ts";
import type { AccountVerdict, AppVerdict, DeviceVerdict, TrustLevel } from "./types.ts";

// =============================================================================
// Environment Configuration
// =============================================================================

import { decodePlayIntegrityToken } from "../../_shared/play-integrity.ts";

const getAndroidPackageName = () =>
  Deno.env.get("ANDROID_PACKAGE_NAME") || "com.flutterflow.foodshare";

export { getAndroidPackageName };
// =============================================================================
// Play Integrity Verification
// =============================================================================

export async function verifyPlayIntegrity(
  integrityToken: string,
  expectedNonce: string | undefined,
  expectedPackageName: string,
): Promise<{
  verified: boolean;
  trustLevel: TrustLevel;
  riskScore: number;
  message?: string;
  verdicts?: {
    device: DeviceVerdict[];
    app: AppVerdict;
    account: AccountVerdict;
  };
}> {
  if (!integrityToken || integrityToken.length < 100) {
    return {
      verified: false,
      trustLevel: "unknown",
      riskScore: 100,
      message: "Invalid integrity token format",
    };
  }

  const decodeResult = await decodePlayIntegrityToken(integrityToken);

  if (!decodeResult.success || !decodeResult.payload) {
    return {
      verified: false,
      trustLevel: "unknown",
      riskScore: 100,
      message: decodeResult.error || "Token decoding failed",
    };
  }

  const payload = decodeResult.payload;

  if (payload.requestDetails.requestPackageName !== expectedPackageName) {
    return {
      verified: false,
      trustLevel: "suspicious",
      riskScore: 100,
      message: "Package name mismatch",
    };
  }

  if (expectedNonce && payload.requestDetails.nonce !== expectedNonce) {
    return {
      verified: false,
      trustLevel: "suspicious",
      riskScore: 100,
      message: "Nonce mismatch",
    };
  }

  const tokenTimestamp = parseInt(payload.requestDetails.timestampMillis, 10);
  const now = Date.now();
  const maxAge = 10 * 60 * 1000;

  if (now - tokenTimestamp > maxAge) {
    return {
      verified: false,
      trustLevel: "suspicious",
      riskScore: 80,
      message: "Token expired",
    };
  }

  let riskScore = 0;
  const deviceVerdicts = payload.deviceIntegrity.deviceRecognitionVerdict || [];
  const appVerdict = payload.appIntegrity.appRecognitionVerdict;
  const accountVerdict = payload.accountDetails.appLicensingVerdict;

  if (deviceVerdicts.includes("MEETS_STRONG_INTEGRITY")) {
    riskScore += 0;
  } else if (deviceVerdicts.includes("MEETS_DEVICE_INTEGRITY")) {
    riskScore += 10;
  } else if (deviceVerdicts.includes("MEETS_BASIC_INTEGRITY")) {
    riskScore += 30;
  } else if (deviceVerdicts.includes("MEETS_VIRTUAL_INTEGRITY")) {
    riskScore += 50;
  } else {
    riskScore += 70;
  }

  if (appVerdict === "PLAY_RECOGNIZED") {
    riskScore += 0;
  } else if (appVerdict === "UNRECOGNIZED_VERSION") {
    riskScore += 20;
  } else {
    riskScore += 10;
  }

  if (accountVerdict === "LICENSED") {
    riskScore += 0;
  } else if (accountVerdict === "UNLICENSED") {
    riskScore += 15;
  } else {
    riskScore += 5;
  }

  let trustLevel: TrustLevel;
  if (riskScore <= 10) {
    trustLevel = "verified";
  } else if (riskScore <= 30) {
    trustLevel = "trusted";
  } else if (riskScore <= 60) {
    trustLevel = "unknown";
  } else {
    trustLevel = "suspicious";
  }

  const verified = deviceVerdicts.length > 0 && (
    deviceVerdicts.includes("MEETS_BASIC_INTEGRITY") ||
    deviceVerdicts.includes("MEETS_DEVICE_INTEGRITY") ||
    deviceVerdicts.includes("MEETS_STRONG_INTEGRITY") ||
    deviceVerdicts.includes("MEETS_VIRTUAL_INTEGRITY")
  );

  logger.info("Play Integrity verified", {
    verified,
    device: deviceVerdicts,
    app: appVerdict,
    account: accountVerdict,
    risk: riskScore,
  });

  return {
    verified,
    trustLevel,
    riskScore,
    verdicts: {
      device: deviceVerdicts,
      app: appVerdict,
      account: accountVerdict,
    },
  };
}

// =============================================================================
// SafetyNet Verification (Retired)
// =============================================================================

/**
 * SafetyNet attestation, retired.
 *
 * The previous implementation split the attestation on `.`, decoded the
 * payload and read `ctsProfileMatch` / `basicIntegrity` out of it **without
 * ever looking at the signature**. Because the payload is ordinary
 * base64url JSON, anyone could mint `{"ctsProfileMatch":true,
 * "basicIntegrity":true}` and be handed a verified Android device — the same
 * self-service bypass as the DeviceCheck path.
 *
 * Fixing that properly is possible in principle: the token is an ES256 JWS
 * over a chain rooted in Google's hardware attestation CA, which is exactly
 * the shape `fs-verify` already validates. It is not worth doing, because
 * Google retired the SafetyNet Attestation API and required migration to
 * Play Integrity by June 2024. Verifying tokens from an API that has stopped
 * issuing them would be security theatre, and keeping a verifier alive for a
 * retired protocol is how this bug class reappeared in the first place.
 *
 * The route and schema stay so existing clients receive an actionable
 * verdict instead of a schema rejection; the verdict is always a refusal.
 *
 * @param _attestation - Unused. Kept so the call site reads as before.
 */
export async function verifySafetyNet(
  _attestation: string,
): Promise<{
  verified: boolean;
  trustLevel: TrustLevel;
  riskScore: number;
  message?: string;
}> {
  logger.warn("SafetyNet attestation declined: API retired by Google");
  return {
    verified: false,
    trustLevel: "unknown",
    riskScore: 100,
    message: 'SafetyNet attestation is no longer supported. Send `type: "integrity"` ' +
      "(Play Integrity) instead.",
  };
}
