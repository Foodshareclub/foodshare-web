/**
 * Authentication handlers with brute-force protection
 *
 * Thin facade over the per-concern modules in ./auth/ (t_e5fe7e03):
 * protection, email-input, verification-code, resend-code, deep-link,
 * unlink. Import paths and the export surface are unchanged.
 */

export { handleEmailInput } from "./auth/email-input.ts";
export { handleVerificationCode } from "./auth/verification-code.ts";
export { handleResendCode } from "./auth/resend-code.ts";
export { handleDeepLinkToken } from "./auth/deep-link.ts";
export { handleUnlinkCommand } from "./auth/unlink.ts";
