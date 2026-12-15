"use client";

/**
 * The sign-in and sign-up form.
 *
 * A client component because it owns the form state, the OAuth redirect and the
 * auth store. The metadata lives one file up in `page.tsx`, which is a server
 * component — a `"use client"` page cannot export `generateMetadata` at all.
 *
 * Every visible string here was English in all 21 locales until Phase 25: the
 * headings, the labels, the placeholders, the two `aria-label`s, and the button
 * that changes while it is pending.
 */

import { FloatingOrbs } from "@/components/gpu/FloatingOrbs";
import { GradientBackground } from "@/components/gpu/GradientBackground";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { useAuth } from "@/hooks/useAuth";
import {
  browserSupportsWebAuthn,
  probePasskeyLoginAvailable,
  runPasskeyLogin,
  supportsConditionalMediation,
} from "@/lib/auth/passkey";
import { SIGNUP_HONEYPOT_FIELD } from "@/lib/auth/signup-honeypot";
import { OAUTH_PROVIDERS, hasEnabledProviders } from "@/lib/config/oauth";
import { safeInternalPath } from "@/lib/security/redirect";
import { cn } from "@/lib/utils";
import { motion } from "framer-motion";
import { CheckCircle2, Eye, EyeOff, KeyRound } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type React from "react";
import { useEffect, useRef, useState, useTransition } from "react";

// Inline brand SVGs (avoids react-icons dependency)
const GoogleIcon = () => (
  <svg aria-hidden="true" className="w-5 h-5" viewBox="0 0 24 24">
    <path
      fill="#4285F4"
      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
    />
    <path
      fill="#34A853"
      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
    />
    <path
      fill="#FBBC05"
      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
    />
    <path
      fill="#EA4335"
      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
    />
  </svg>
);

const FacebookIcon = () => (
  <svg aria-hidden="true" className="w-5 h-5 text-blue-600" fill="currentColor" viewBox="0 0 24 24">
    <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />
  </svg>
);

const AppleIcon = () => (
  <svg aria-hidden="true" className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
    <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M13 3.5c.73-.83 1.94-1.46 2.94-1.5.13 1.17-.34 2.35-1.04 3.19-.69.85-1.83 1.51-2.95 1.42-.15-1.15.41-2.35 1.05-3.11z" />
  </svg>
);

/**
 * The query parameter `/auth/callback` sets when an OAuth round trip fails.
 *
 * The route handler has always redirected here with `?error=auth_error` — and
 * nothing has ever read it, so an OAuth failure dropped the reader back onto a
 * clean login form with no explanation of what went wrong. Recognised now, and
 * shown as a translated message rather than as the raw code.
 */
const CALLBACK_ERRORS = new Set(["auth_error", "access_denied", "server_error"]);

export function LoginForm() {
  const t = useTranslations("AuthFlow");
  const tAuth = useTranslations("Auth");
  const router = useRouter();
  const searchParams = useSearchParams();
  const { loginWithPassword, loginWithProvider, register, authError, clearError, isAuth } = useAuth();

  const callbackError = CALLBACK_ERRORS.has(searchParams.get("error") ?? "") ? t("errors.oauthFailed") : null;

  const initialMode = searchParams.get("mode") === "signup" ? "signup" : "login";
  const [mode, setMode] = useState<"login" | "signup">(initialMode);
  const [signupSuccessEmail, setSignupSuccessEmail] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const honeypotRef = useRef<HTMLInputElement>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [isHydrated, setIsHydrated] = useState(false);

  // --- Passkey (WebAuthn) login -------------------------------------------
  // Capability-gated: the affordances render only after the server confirms
  // it can run a ceremony (GoTrue >= 2.189.0 with passkeys enabled). On an
  // older server the probe fails silently and the password form stays the
  // only path — no dead button, no 404 spam in the reader's face.
  const [passkeyAvailable, setPasskeyAvailable] = useState(false);
  const [passkeyPending, setPasskeyPending] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const passkeyProbeDone = useRef(false);
  const passkeyAbort = useRef<AbortController | null>(null);

  // Immediate mediation: where the platform supports conditional UI, the OS
  // passkey prompt appears on page load — no username entry, no click. A
  // dismissed prompt is silent; the password form remains. Runs once per
  // mount, login mode only, so toggling to signup and back never re-prompts.
  useEffect(() => {
    if (!isHydrated || mode !== "login" || passkeyProbeDone.current) return;
    passkeyProbeDone.current = true;
    let active = true;
    const controller = new AbortController();
    passkeyAbort.current = controller;
    void (async () => {
      if (!browserSupportsWebAuthn()) return;
      const available = await probePasskeyLoginAvailable();
      if (!active || !available) return;
      setPasskeyAvailable(true);
      if (!(await supportsConditionalMediation()) || !active) return;
      await runPasskeyLogin({
        mediation: "conditional",
        signal: controller.signal,
      });
      // Dismissal, cancellation and server errors are all silent here — the
      // explicit button below is the surfaced path.
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [isHydrated, mode]);

  const handlePasskeyLogin = async () => {
    // The button is deliberately NOT natively disabled while pending (see the
    // render below), so guard re-entry here instead of via `disabled`.
    if (passkeyPending) return;
    clearError();
    setPasskeyError(null);
    passkeyAbort.current?.abort();
    const controller = new AbortController();
    passkeyAbort.current = controller;
    setPasskeyPending(true);
    const outcome = await runPasskeyLogin({
      mediation: "required",
      signal: controller.signal,
    });
    setPasskeyPending(false);
    if (outcome.success) {
      router.replace(from);
      return;
    }
    // Dismissed/cancelled stay silent; only a server-side failure is shown,
    // as a resolved error code like every other failure on this form.
    if (outcome.reason === "server-error") {
      setPasskeyError("signInFailed");
    }
  };

  // The server-rendered form has no submit handler yet. Without this gate, an
  // early click or Enter performs the browser's native submission and puts the
  // password in the URL. `method="post"` on the form is the fallback for an
  // implicit submission that fires before this effect enables the button.
  useEffect(() => {
    setIsHydrated(true);
  }, []);

  // Get redirect URL from query params
  const from = safeInternalPath(searchParams.get("from"));

  // Keep mode in sync if search params change
  useEffect(() => {
    const requestedMode = searchParams.get("mode");
    if (requestedMode === "signup" || requestedMode === "login") {
      setMode(requestedMode);
    }
  }, [searchParams]);

  // Redirect if already authenticated
  useEffect(() => {
    if (isAuth) {
      router.replace(from);
    }
  }, [isAuth, router, from]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `mode` is the trigger — the body only clears the error, and switching between login/signup must discard the previous mode's error
  useEffect(() => {
    clearError();
  }, [mode, clearError]);

  /**
   * A failed OAuth round trip is a one-shot message.
   *
   * Left in the URL, `?error=auth_error` survives every reload, so a reader who
   * comes back to the tab a week later is told their sign-in failed again. It is
   * replaced with the clean URL once it has been read.
   */
  useEffect(() => {
    if (!callbackError) return;
    router.replace(from);
  }, [callbackError, from, router]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    clearError();

    startTransition(async () => {
      if (mode === "login") {
        const result = await loginWithPassword(email, password);
        if (result.success) {
          router.replace(from);
        }
      } else {
        const result = await register({
          email,
          password,
          firstName,
          lastName,
          honeypot: honeypotRef.current?.value ?? "",
        });
        if (result.success) {
          setSignupSuccessEmail(email);
          setMode("login");
        }
      }
    });
  };

  const handleSocialLogin = async (provider: "google" | "facebook" | "apple") => {
    clearError();
    // Store return URL for after OAuth callback
    if (typeof window !== "undefined") {
      sessionStorage.setItem("auth_return_url", from);
    }
    await loginWithProvider(provider);
  };

  const toggleMode = () => {
    setMode(mode === "login" ? "signup" : "login");
    setSignupSuccessEmail(null);
    clearError();
  };

  return (
    <div className="min-h-screen bg-muted/30 dark:bg-background relative overflow-hidden">
      {/* GPU Background Effects */}
      <GradientBackground />
      <FloatingOrbs opacity={0.6} />

      {/* Fallback dot pattern (visible when GPU unsupported) */}
      <div
        className="absolute top-0 inset-x-0 bottom-0 opacity-[0.03] dark:opacity-[0.02] pointer-events-none"
        style={{
          backgroundImage: "radial-gradient(circle, hsl(var(--brand-primary)) 1px, transparent 1px)",
          backgroundSize: "40px 40px",
        }}
      />

      {/* Header */}
      <div className="sticky top-0 bg-background/95 border-b border-border z-10 backdrop-blur-[10px]">
        <div className="container mx-auto max-w-7xl py-4 px-4">
          <div className="flex justify-between items-center">
            <Link href="/">
              <p className="text-2xl font-bold text-brand cursor-pointer hover:opacity-80 transition-opacity duration-200">
                FoodShare
              </p>
            </Link>
            <p className="text-sm text-muted-foreground">
              {mode === "login" ? t("noAccountPrompt") : t("haveAccountPrompt")}{" "}
              <button
                type="button"
                className="font-semibold text-foreground cursor-pointer underline hover:text-brand inline"
                onClick={toggleMode}
              >
                {mode === "login" ? t("signUp") : t("logIn")}
              </button>
            </p>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="container mx-auto max-w-[480px] py-8 md:py-16 px-4">
        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
          {/* Card */}
          <div className="bg-card rounded-2xl shadow-[0_8px_32px_rgba(0,0,0,0.08)] dark:shadow-[0_8px_32px_rgba(0,0,0,0.3)] p-6 md:p-8 border border-border">
            {/* Welcome Message */}
            <div className="mb-8 text-center">
              <h1 className="text-[32px] font-bold mb-3 text-foreground">
                {mode === "login" ? t("welcomeBack") : t("joinFoodShare")}
              </h1>
              <p className="text-base text-muted-foreground leading-relaxed">
                {mode === "login" ? t("welcomeBackBody") : t("joinFoodShareBody")}
              </p>
            </div>

            {/*
              One live region for both messages.

              `role="alert"` implies `aria-live="assertive"`, which interrupts
              whatever a screen reader is saying. There was no live region at all
              before: an error appeared on screen and nothing announced it, so a
              reader who submitted with the keyboard was told nothing at all.
              One region rather than two, so a failed OAuth redirect followed by a
              failed submission cannot announce twice at once.
            */}
            <div role="alert" aria-atomic="true">
              {signupSuccessEmail && !authError && !callbackError && (
                <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="mb-6">
                  <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 p-4">
                    <div className="flex items-center gap-3">
                      <div className="flex-shrink-0">
                        <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                      </div>
                      <p className="text-sm text-emerald-800 dark:text-emerald-200 font-medium">
                        {t("errors.emailNotConfirmed")}
                      </p>
                    </div>
                  </div>
                </motion.div>
              )}
              {(callbackError || authError || passkeyError) && (
                <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="mb-6">
                  <div className="rounded-xl bg-red-50 border border-red-200 p-4">
                    <div className="flex items-center gap-3">
                      <div className="flex-shrink-0">
                        <svg
                          aria-hidden="true"
                          className="w-5 h-5 text-red-600"
                          fill="currentColor"
                          viewBox="0 0 20 20"
                        >
                          <path
                            fillRule="evenodd"
                            d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z"
                            clipRule="evenodd"
                          />
                        </svg>
                      </div>
                      <p className="text-sm text-red-800">
                        {/* The code, resolved. Never the raw message. */}
                        {callbackError ?? t(`errors.${passkeyError ?? authError ?? "unknown"}`)}
                      </p>
                    </div>
                  </div>
                </motion.div>
              )}
            </div>

            {/* Form */}
            <form onSubmit={handleSubmit} method="post">
              <div className="flex flex-col gap-5">
                {/* Bot trap: a field no human can see, tab to, or autofill.
                    A filled value means an automated filler; the server
                    rejects the submission before creating an account. */}
                {mode === "signup" && (
                  <input
                    ref={honeypotRef}
                    type="text"
                    name={SIGNUP_HONEYPOT_FIELD}
                    tabIndex={-1}
                    autoComplete="off"
                    aria-hidden="true"
                    defaultValue=""
                    className="absolute -start-[9999px] top-0 h-px w-px opacity-0 pointer-events-none"
                  />
                )}

                {/* Name Fields (Signup only) */}
                {mode === "signup" && (
                  <div className="flex gap-4">
                    <div className="flex-1">
                      <label htmlFor="first-name" className="block text-sm font-semibold mb-2 text-foreground/80">
                        {t("firstName")}
                      </label>
                      <Input
                        id="first-name"
                        name="firstName"
                        autoComplete="given-name"
                        autoCapitalize="words"
                        enterKeyHint="next"
                        placeholder={t("firstName")}
                        value={firstName}
                        onChange={(e) => {
                          setFirstName(e.target.value);
                          setSignupSuccessEmail(null);
                        }}
                        required
                        className="h-12 rounded-xl border border-border bg-background hover:border-muted-foreground focus:border-brand focus:ring-2 focus:ring-brand/20 transition-all"
                      />
                    </div>
                    <div className="flex-1">
                      <label htmlFor="last-name" className="block text-sm font-semibold mb-2 text-foreground/80">
                        {t("lastName")}
                      </label>
                      <Input
                        id="last-name"
                        name="lastName"
                        autoComplete="family-name"
                        autoCapitalize="words"
                        enterKeyHint="next"
                        placeholder={t("lastName")}
                        value={lastName}
                        onChange={(e) => {
                          setLastName(e.target.value);
                          setSignupSuccessEmail(null);
                        }}
                        required
                        className="h-12 rounded-xl border border-border bg-background hover:border-muted-foreground focus:border-brand focus:ring-2 focus:ring-brand/20 transition-all"
                      />
                    </div>
                  </div>
                )}

                {/* Email */}
                <div>
                  <label htmlFor="email" className="block text-sm font-semibold mb-2 text-foreground/80">
                    {t("emailAddress")}
                  </label>
                  <Input
                    id="email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    spellCheck={false}
                    autoCapitalize="none"
                    enterKeyHint="next"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setSignupSuccessEmail(null);
                    }}
                    required
                    className="h-12 rounded-xl border border-border bg-background hover:border-muted-foreground focus:border-brand focus:ring-2 focus:ring-brand/20 transition-all"
                  />
                </div>

                {/* Password */}
                <div>
                  <div className="flex justify-between items-center mb-2">
                    <label htmlFor="password" className="text-sm font-semibold text-foreground/80">
                      {t("password")}
                    </label>
                    {mode === "login" && (
                      <Link href="/auth/forgot-password" className="text-sm text-brand font-semibold hover:underline">
                        {t("forgotPassword")}
                      </Link>
                    )}
                  </div>
                  <div className="relative">
                    <Input
                      id="password"
                      name="password"
                      type={showPassword ? "text" : "password"}
                      placeholder={t("enterPassword")}
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setSignupSuccessEmail(null);
                      }}
                      required
                      minLength={mode === "signup" ? 8 : undefined}
                      enterKeyHint="done"
                      autoComplete={mode === "login" ? "current-password" : "new-password"}
                      className="h-12 rounded-xl border border-border bg-background pe-12 hover:border-muted-foreground focus:border-brand focus:ring-2 focus:ring-brand/20 transition-all"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute end-2 top-1/2 -translate-y-1/2 p-2 text-muted-foreground hover:text-foreground"
                      aria-label={showPassword ? t("hidePassword") : t("showPassword")}
                    >
                      {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                    </button>
                  </div>
                </div>

                {/* Submit Button */}
                <Button
                  type="submit"
                  disabled={!isHydrated || isPending}
                  className="w-full h-12 rounded-xl bg-brand hover:bg-brand-hover active:scale-95 text-white font-semibold text-base shadow-xs hover:shadow-sm transition-all cursor-pointer"
                >
                  {isPending
                    ? mode === "login"
                      ? t("loggingIn")
                      : t("creatingAccount")
                    : mode === "login"
                      ? t("logIn")
                      : t("createAccount")}
                </Button>

                {/* Passkey fallback button. Rendered only after the server
                    confirms it can run a ceremony; on browsers without
                    conditional mediation (Safari, Firefox) this is the only
                    passkey path. A real <button type="button">: keyboard- and
                    screen-reader-reachable without extra wiring. */}
                {mode === "login" && passkeyAvailable && (
                  <>
                    {/*
                      Two accessibility choices here, both load-bearing:

                      1. The status region announces the pending state (WCAG
                         4.1.3). It is rendered before any pending content so
                         assistive tech registers it, and reuses `loggingIn` so
                         there is no new untranslated key and nothing that could
                         reveal whose passkey is being offered. Dismissal stays
                         silent (it is not an error); the failure path keeps the
                         assertive region above.

                      2. The button is NOT natively `disabled` while pending. A
                         disabled button is blurred by the browser, so focus
                         would be dumped to <body> the moment the OS prompt
                         opens and never return. `aria-disabled` plus the
                         re-entry guard in handlePasskeyLogin keep it focusable
                         across the prompt (focus survives) while still
                         signalling busy to assistive tech.
                    */}
                    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
                      {passkeyPending ? t("loggingIn") : ""}
                    </div>
                    <Button
                      type="button"
                      onClick={handlePasskeyLogin}
                      aria-disabled={passkeyPending}
                      aria-busy={passkeyPending}
                      variant="outline"
                      className={cn(
                        "w-full h-12 rounded-xl border-border font-semibold text-base bg-background hover:border-foreground hover:bg-muted/50 transition-all cursor-pointer",
                        passkeyPending && "opacity-50",
                      )}
                    >
                      <KeyRound className="me-2 h-5 w-5" aria-hidden="true" />
                      {passkeyPending ? t("loggingIn") : t("passkeyButton")}
                    </Button>
                  </>
                )}
              </div>
            </form>

            {/* Divider */}
            {hasEnabledProviders() && (
              <div className="flex items-center my-8">
                <Separator className="flex-1" />
                <span className="px-4 text-sm text-muted-foreground font-medium">{t("orContinueWith")}</span>
                <Separator className="flex-1" />
              </div>
            )}

            {/* Social Login Buttons */}
            {hasEnabledProviders() && (
              <div className="flex flex-col gap-3">
                {OAUTH_PROVIDERS.google.enabled && (
                  <Button
                    type="button"
                    onClick={() => handleSocialLogin("google")}
                    variant="outline"
                    className="w-full h-14 border-border rounded-xl font-medium text-[15px] bg-background hover:border-foreground hover:bg-muted/50 hover:-translate-y-px hover:shadow-[0_4px_12px_rgba(0,0,0,0.08)] dark:hover:shadow-[0_4px_12px_rgba(0,0,0,0.3)] transition-all"
                  >
                    <span className="me-3">
                      <GoogleIcon />
                    </span>
                    {tAuth("continueWithGoogle")}
                  </Button>
                )}

                {(OAUTH_PROVIDERS.facebook.enabled || OAUTH_PROVIDERS.apple.enabled) && (
                  <div className="flex gap-3">
                    {OAUTH_PROVIDERS.facebook.enabled && (
                      <Button
                        type="button"
                        onClick={() => handleSocialLogin("facebook")}
                        variant="outline"
                        className="flex-1 h-14 border-border rounded-xl font-medium text-[15px] bg-background hover:border-foreground hover:bg-muted/50 hover:-translate-y-px hover:shadow-[0_4px_12px_rgba(0,0,0,0.08)] dark:hover:shadow-[0_4px_12px_rgba(0,0,0,0.3)] transition-all"
                      >
                        <span className="me-2">
                          <FacebookIcon />
                        </span>
                        {tAuth("continueWithFacebook")}
                      </Button>
                    )}

                    {OAUTH_PROVIDERS.apple.enabled && (
                      <Button
                        type="button"
                        onClick={() => handleSocialLogin("apple")}
                        variant="outline"
                        className="flex-1 h-14 border-border rounded-xl font-medium text-[15px] bg-background hover:border-foreground hover:bg-muted/50 hover:-translate-y-px hover:shadow-[0_4px_12px_rgba(0,0,0,0.08)] dark:hover:shadow-[0_4px_12px_rgba(0,0,0,0.3)] transition-all"
                      >
                        <span className="me-2">
                          <AppleIcon />
                        </span>
                        {tAuth("continueWithApple")}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Footer */}
          {/* Two links inside one sentence, so it goes through `t.rich`. The tag
              order and the punctuation around them are the translator's to
              choose — "and" does not sit between two links in every language,
              and interpolating would have welded it there. */}
          <p className="text-[13px] text-muted-foreground text-center mt-6 leading-relaxed">
            {t.rich("legalConsent", {
              terms: (chunks) => (
                <Link href="/terms" className="text-foreground font-semibold underline hover:text-[#FF2D55]">
                  {chunks}
                </Link>
              ),
              privacy: (chunks) => (
                <Link href="/privacy" className="text-foreground font-semibold underline hover:text-[#FF2D55]">
                  {chunks}
                </Link>
              ),
            })}
          </p>
        </motion.div>
      </div>
    </div>
  );
}

export default LoginForm;
