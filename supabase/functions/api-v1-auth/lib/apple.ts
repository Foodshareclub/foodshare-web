/**
 * Apple Sign-In Handler
 *
 * Implements custom Apple OAuth verification to avoid redundancy in GoTrue .env.
 * Consumes secrets directly from the Supabase Vault.
 */

import { logger } from "../../_shared/logger.ts";
import { getSecret } from "../../_shared/vault.ts";
import { AppError } from "../../_shared/errors.ts";
import { isDisposableEmailDomain } from "../../_shared/disposable-email.ts";
import { AuthContext } from "./types.ts";
import { enforcePlayIntegrity } from "../../_shared/play-integrity.ts";
import { appleSignInSchema } from "./schemas.ts";
import * as jose from "jose";

/**
 * Handle Apple Sign-In
 */
export async function handleAppleSignIn(
  body: unknown,
  ctx: AuthContext,
): Promise<Response> {
  const { corsHeaders, supabase } = ctx;

  // t_0eb37326: Apple sign-in creates accounts, a signup surface. Declaring
  // Android clients must carry a Play Integrity verdict (fail-closed under
  // enforce; see docs/play-integrity.md).
  await enforcePlayIntegrity(ctx.request.headers, "signup", null);

  // 1. Validate body
  const parsed = appleSignInSchema.parse(body);
  const { identityToken, firstName, lastName } = parsed;

  try {
    // 2. Fetch Apple secrets from Vault
    const appleClientId = await getSecret("GOTRUE_EXTERNAL_APPLE_CLIENT_ID");

    if (!appleClientId) {
      throw new AppError(
        "Apple auth is not configured",
        "AUTH_NOT_CONFIGURED",
        500,
      );
    }

    // 3. Verify Apple Token
    // We fetch Apple's public keys
    const JWKS = jose.createRemoteJWKSet(
      new URL("https://appleid.apple.com/auth/keys"),
    );

    const { payload } = await jose.jwtVerify(identityToken, JWKS, {
      issuer: "https://appleid.apple.com",
      audience: appleClientId,
    });

    const appleSub = payload.sub as string;

    if (!appleSub) {
      throw new AppError(
        "Invalid Apple token: missing sub",
        "INVALID_TOKEN",
        400,
      );
    }

    // The email has to come from the verified token. Falling back to a
    // caller-supplied address let anyone with a valid Apple identity token
    // that carries no email claim sign in as whichever existing account
    // matched the address they sent, because the lookup below falls back to
    // matching on email.
    const claimedEmail = typeof payload.email === "string" ? payload.email : null;
    const emailVerified = payload.email_verified === true ||
      payload.email_verified === "true";

    if (claimedEmail && !emailVerified) {
      throw new AppError(
        "Apple token carries an unverified email claim",
        "INVALID_TOKEN",
        400,
      );
    }

    const appleEmail = claimedEmail;

    logger.info("Apple token verified", { sub: appleSub, hasEmail: Boolean(appleEmail) });

    // 4. Find or Create User in auth.users
    // We use the admin client (which is already in ctx.supabase as it's the Service Role client)

    // Check if user already exists by apple sub (stored in raw_user_meta_data)
    const { data: user, error: _userError } = await supabase.auth.admin
      .listUsers();

    // Optimization: In a real production DB with many users, we should use a custom SQL query
    // to search raw_user_meta_data or use a mapping table.
    // For now, we search existing users.

    let existingUser = (user?.users || []).find((u) =>
      u.user_metadata?.sub === appleSub ||
      (appleEmail !== null && u.email === appleEmail)
    );

    if (!existingUser) {
      if (!appleEmail) {
        // Nothing to key an account on: refusing here is what stops a token
        // without an email claim from being paired with an arbitrary address.
        throw new AppError(
          "Apple token contains no email claim and no account is linked to this Apple ID",
          "INVALID_TOKEN",
          400,
        );
      }

      // T&S playbook P0 (OWASP OAT-019): disposable inboxes let one actor run
      // a registration wave. The auth.users trigger rejects these too; check
      // here so the caller gets a clear error instead of a database exception
      // surfacing as a 500. Only NEW accounts are blocked — an existing
      // account matching the address still signs in.
      if (isDisposableEmailDomain(appleEmail)) {
        throw new AppError(
          "Disposable email domains are not allowed",
          "DISPOSABLE_EMAIL_DOMAIN",
          400,
        );
      }

      logger.info("Creating new user for Apple Sign-In", { email: appleEmail });
      // T&S playbook P0 (velocity): the auth.users velocity trigger keys
      // per-IP and per-device limits on signup_client — the identity every
      // other creation path gets from the Kong gateway. This path creates the
      // account through admin.createUser, so it carries the same metadata: the
      // connection IP and the request's user agent, both captured server-side.
      const appleUserAgent = ctx.request.headers.get("user-agent");
      const { data: newUser, error: createError } = await supabase.auth.admin
        .createUser({
          email: appleEmail,
          email_confirm: true,
          user_metadata: {
            sub: appleSub,
            full_name: firstName && lastName ? `${firstName} ${lastName}` : firstName || "",
            provider: "apple",
            providers: ["apple"],
            signup_client: {
              platform: "app",
              source: "gateway",
              ...(ctx.clientIp ? { ip: ctx.clientIp } : {}),
              ...(appleUserAgent ? { user_agent: appleUserAgent.slice(0, 400) } : {}),
            },
          },
        });

      if (createError) {
        // The velocity trigger's rejection text is the contract between the
        // migration and this handler (signup-velocity parity test pins both
        // sides). Anything else is a real failure and stays a 500.
        if (createError.message?.includes("velocity limit exceeded")) {
          throw new AppError(
            "Too many new accounts from this network or device. Try again later.",
            "SIGNUP_VELOCITY_LIMIT",
            429,
          );
        }
        throw new AppError(
          `Failed to create user: ${createError.message}`,
          "AUTH_CREATE_FAILED",
          500,
        );
      }
      existingUser = newUser.user;
    } else {
      // Update provider if missing
      const providers = existingUser.user_metadata?.providers || [];
      if (!providers.includes("apple")) {
        await supabase.auth.admin.updateUserById(existingUser.id, {
          user_metadata: {
            ...existingUser.user_metadata,
            sub: appleSub,
            providers: [...providers, "apple"],
          },
        });
      }
    }

    if (!existingUser) {
      throw new AppError("User not found or created", "AUTH_FAILED", 500);
    }

    // 5. Generate Supabase Session JWT
    // This is the "Magic" part. We generate a token that looks like a GoTrue token.
    const jwtSecret = await getSecret("JWT_SECRET");
    if (!jwtSecret) {
      throw new AppError("Internal security error", "INTERNAL_ERROR", 500);
    }

    const secret = new TextEncoder().encode(jwtSecret);
    const now = Math.floor(Date.now() / 1000);

    const sessionToken = await new jose.SignJWT({
      aud: "authenticated",
      sub: existingUser.id,
      email: existingUser.email,
      phone: existingUser.phone,
      app_metadata: existingUser.app_metadata ||
        { provider: "email", providers: ["email"] },
      user_metadata: existingUser.user_metadata || {},
      role: "authenticated",
      session_id: crypto.randomUUID(),
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuedAt(now)
      .setExpirationTime(now + 3600 * 24 * 7) // 1 week
      .sign(secret);

    // 6. Return Session response
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          access_token: sessionToken,
          token_type: "bearer",
          expires_in: 3600 * 24 * 7,
          refresh_token: "manual_flow_no_refresh_yet", // We can implement refresh tokens later
          user: {
            id: existingUser.id,
            email: existingUser.email,
            user_metadata: existingUser.user_metadata,
          },
        },
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    logger.error(
      "Apple Sign-In failed",
      error instanceof Error ? error : new Error(String(error)),
    );

    if (error instanceof AppError) {
      return new Response(
        JSON.stringify({ success: false, error: error.message }),
        {
          status: error.statusCode,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    return new Response(
      JSON.stringify({ success: false, error: "Authentication failed" }),
      {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  }
}
