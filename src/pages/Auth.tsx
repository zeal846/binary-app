import { BrandLogo } from "@/components/BrandLogo";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/ThemeToggle";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@/components/ui/input-otp";

import { GuestCodeDialog } from "@/components/GuestCodeDialog";
import { PoweredByShcs } from "@/components/PoweredByShcs";
import { WhatsAppChannelButton } from "@/components/WhatsAppChannelButton";
import { WorldClock } from "@/components/WorldClock";
import { useAuth } from "@/hooks/use-auth";
import { api } from "@/convex/_generated/api";
import { useAction, useConvex, useMutation } from "convex/react";
import {
  ArrowRight,
  AtSign,
  Check,
  CheckCircle2,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  RotateCcw,
  UserPlus,
  UserRound,
  X,
} from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";

interface AuthProps {
  redirectAfterAuth?: string;
}

function resolveRedirectAfterAuth(
  returnTo: string | null,
  fallback = "/dashboard",
) {
  if (returnTo?.startsWith("/") && !returnTo.startsWith("//")) {
    return returnTo;
  }
  return fallback;
}

/** Per-rule password checks for the preferred-password bar at sign-up. */
function passwordChecks(pw: string) {
  return {
    length: pw.length >= 8,
    capital: /[A-Z]/.test(pw),
    number: /\d/.test(pw),
    special: /[^A-Za-z0-9]/.test(pw),
  };
}

const EMAIL_RULES = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The four card views: sign-in, forgot-password email, OTP, new password. */
type AuthStep =
  | "signIn"
  | "forgotEmail"
  | { view: "otp"; email: string }
  | { view: "newPassword"; email: string };

function Auth({ redirectAfterAuth }: AuthProps = {}) {
  const { isLoading: authLoading, isAuthenticated, signIn, signOut } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirect = resolveRedirectAfterAuth(
    searchParams.get("returnTo"),
    redirectAfterAuth,
  );
  const convex = useConvex();
  const createAccount = useMutation(api.auth.register.createAccount);
  const setPassword = useMutation(api.auth.register.setPassword);

  const [step, setStep] = useState<AuthStep>("signIn");
  const [otp, setOtp] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Sign-up (preferred email + preferred password) state.
  const [signUpEmail, setSignUpEmail] = useState("");
  const [signUpPassword, setSignUpPassword] = useState("");
  const [signUpError, setSignUpError] = useState<string | null>(null);
  const [signUpLoading, setSignUpLoading] = useState(false);
  // "Congratulations" popup after the account is created in the backend.
  const [showCongrats, setShowCongrats] = useState(false);
  // What the OTP step is completing — a fresh SIGN-UP (EmailOTP must follow
  // "Sign up" for its completion), a forgot-password reset, or a sign-in
  // verification (email + password validated, OTP is the second factor).
  const [otpPurpose, setOtpPurpose] = useState<"signup" | "forgot" | "signIn">("signup");
  // Continue-as-guest: a FRESH code popup is required before the guest
  // session is allowed (the code is emailed to the operator per click).
  const [guestDialogOpen, setGuestDialogOpen] = useState(false);
  // Hidden passphrase gate — must be entered before the guest button
  // is clickable. The phrase is cryptographically verified server-side.
  const [guestPassphrase, setGuestPassphrase] = useState("");
  const [guestPassphraseOk, setGuestPassphraseOk] = useState(false);
  const [guestPassphraseChecking, setGuestPassphraseChecking] = useState(false);
  const [guestPassphraseError, setGuestPassphraseError] = useState<string | null>(null);
  const verifyGuestPassphraseMutation = useMutation(api.operator.verifyGuestAccessPassphrase);
  const requestGuestPasscodeResetAction = useAction(api.operator.requestGuestPasscodeReset);
  // Forgot code state.
  const [forgotCodeBusy, setForgotCodeBusy] = useState(false);
  const [forgotCodeNotice, setForgotCodeNotice] = useState<string | null>(null);
  // Sign-in (registered email + valid password) state — reset clears both.
  const [signInEmail, setSignInEmail] = useState("");
  const [signInPassword, setSignInPassword] = useState("");
  // Forgot-password flow state.
  const [forgotEmail, setForgotEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  // "Continue as guest" is retained ONLY for the terminal operator — the gate
  // page flags this browser session (sessionStorage) when the operator
  // successfully unlocks with the registered email + passphrase, and clears it
  // on a subscriber unlock. Subscribers never see the guest button.
  const isOperatorGuest =
    typeof sessionStorage !== "undefined" &&
    sessionStorage.getItem("binary-ai-operator") === "1";

  // Auto-redirect only on the plain sign-in card — the forgot-password flow
  // keeps the user on the auth page while they verify ownership + set a new
  // password (OTP verification signs them in under the hood).
  useEffect(() => {
    if (!authLoading && isAuthenticated && step === "signIn") {
      navigate(redirect);
    }
  }, [authLoading, isAuthenticated, navigate, redirect, step]);

  const handleEmailSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    try {
      const email = signInEmail.trim();
      const password = signInPassword;
      // Registered email + valid password → trigger EmailOTP verification
      // before granting access. The `direct-email` provider verifies BOTH
      // server-side; on success we immediately send an OTP as the second
      // factor instead of navigating straight to the terminal.
      const result = await signIn("direct-email", { email, password });
      if (result.signingIn) {
        // Send an email OTP to the validated address.
        await signIn("email-otp", { email });
        setOtpPurpose("signIn");
        setStep({ view: "otp", email });
        setOtp("");
        setIsLoading(false);
      } else {
        setError(
          "Invalid email or password — or this email is not registered. Create an account below.",
        );
        setIsLoading(false);
      }
    } catch (error) {
      console.error("Email sign-in error:", error);
      setError(
        error instanceof Error
          ? error.message
          : "Failed to sign in. Please try again.",
      );
      setIsLoading(false);
    }
  };

  const handleSignUp = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSignUpError(null);
    const email = signUpEmail.trim();
    if (!EMAIL_RULES.test(email)) {
      setSignUpError("Enter a valid preferred email address.");
      return;
    }
    const checks = passwordChecks(signUpPassword);
    if (!Object.values(checks).every(Boolean)) {
      setSignUpError(
        "Password must be at least 8 characters with one capital letter, one number and one special symbol.",
      );
      return;
    }
    setSignUpLoading(true);
    try {
      // The account is created in the backend now — the email becomes
      // registered, so typing it in the login box grants direct access.
      await createAccount({ email, password: signUpPassword });
      // EmailOTP MUST follow "Sign up" for its completion — a verification
      // code is emailed to the address; the account is fully live after the
      // OTP step verifies it (email ownership proven).
      await signIn("email-otp", { email });
      setOtpPurpose("signup");
      setStep({ view: "otp", email });
      setOtp("");
      setSignUpLoading(false);
    } catch (error) {
      console.error("Sign-up error:", error);
      setSignUpError(
        error instanceof Error
          ? error.message
          : "Failed to create account. Please try again.",
      );
      setSignUpLoading(false);
    }
  };

  const handleForgotEmailSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    try {
      const email = forgotEmail.trim();
      const registered = await convex.query(
        api.auth.register.isRegistered,
        { email },
      );
      if (!registered) {
        setError("This email is not registered. Create an account below.");
        setIsLoading(false);
        return;
      }
      // Registered email — verify ownership via OTP before changing the password.
      await signIn("email-otp", { email });
      setOtpPurpose("forgot");
      setStep({ view: "otp", email });
      setIsLoading(false);
    } catch (error) {
      console.error("Forgot-password OTP error:", error);
      setError(
        error instanceof Error
          ? error.message
          : "Failed to send a reset code. Please try again.",
      );
      setIsLoading(false);
    }
  };

  const handleOtpSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    try {
      const formData = new FormData(event.currentTarget);
      await signIn("email-otp", formData);
      // OTP verified — email ownership proven. For a SIGN-UP this completes
      // the EmailOTP step: show the Congratulations popup and return to
      // sign-in. For forgot-password, proceed to the new-password step (the
      // user is authenticated under the hood, but step !== "signIn" so the
      // auto-redirect stays quiet).
      if (
        step !== "signIn" &&
        step !== "forgotEmail" &&
        step.view === "otp"
      ) {
        if (otpPurpose === "signup") {
          setStep("signIn");
          setOtp("");
          setShowCongrats(true);
        } else if (otpPurpose === "signIn") {
          // EmailOTP verified — grant access to the terminal.
          navigate(redirect);
        } else {
          setStep({ view: "newPassword", email: step.email });
        }
      }
      setIsLoading(false);
    } catch (error) {
      console.error("OTP verification error:", error);
      setError("The verification code you entered is incorrect.");
      setIsLoading(false);
      setOtp("");
    }
  };

  const handleNewPasswordSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setError(null);
    const checks = passwordChecks(newPassword);
    if (!Object.values(checks).every(Boolean)) {
      setError(
        "Password must be at least 8 characters with one capital letter, one number and one special symbol.",
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    setIsLoading(true);
    try {
      await setPassword({ password: newPassword });
      // Back to a clean sign-in — the user signs in with their registered email.
      await signOut();
      setNotice("Password updated. Sign in with your registered email.");
      setStep("signIn");
      setForgotEmail("");
      setNewPassword("");
      setConfirmPassword("");
      setIsLoading(false);
    } catch (error) {
      console.error("Set new password error:", error);
      setError(
        error instanceof Error
          ? error.message
          : "Failed to update the password. Please try again.",
      );
      setIsLoading(false);
    }
  };

  const handleReset = () => {
    setSignInEmail("");
    setSignInPassword("");
    setSignUpEmail("");
    setSignUpPassword("");
    setSignUpError(null);
    setError(null);
  };

  /**
   * Terminal-operator-only guest entry — anonymous session straight to the
   * terminal. The fresh-code popup is required FIRST (the code is emailed to
   * the operator every time the guest button is clicked); only a verified
   * code allows the anonymous sign-in.
   */
  /** Verify the hidden passphrase before allowing the guest button. */
  const handleVerifyGuestPassphrase = async () => {
    setGuestPassphraseChecking(true);
    setGuestPassphraseError(null);
    try {
      const res = await verifyGuestPassphraseMutation({ passphrase: guestPassphrase.trim() });
      setGuestPassphraseOk(res.ok);
      if (!res.ok) {
        setGuestPassphraseError("Invalid passphrase.");
      }
    } catch {
      setGuestPassphraseError("Verification failed. Try again.");
      setGuestPassphraseOk(false);
    } finally {
      setGuestPassphraseChecking(false);
    }
  };

  const handleGuest = async () => {
    setError(null);
    try {
      await signIn("anonymous");
      navigate(redirect);
    } catch (error) {
      console.error("Guest sign-in error:", error);
      setError(
        error instanceof Error
          ? error.message
          : "Failed to continue as guest. Try again.",
      );
    }
  };

  /**
   * Forgot code — generates a new reusable passcode and sends a reset
   * link + the new code to the operator's default email addresses + WhatsApp.
   * The link redirects to home; clicking "Continue as guest" after re-entering
   * the passphrase shows the new reusable code.
   */
  const handleForgotCode = async () => {
    setForgotCodeBusy(true);
    setForgotCodeNotice(null);
    try {
      await requestGuestPasscodeResetAction();
      setForgotCodeNotice(
        "A reset link and a new reusable code have been sent to your email addresses and WhatsApp. Click the link to return home, then come back here.",
      );
    } catch (e) {
      setForgotCodeNotice(null);
      setError(
        e instanceof Error ? e.message : "Failed to send the reset link.",
      );
    } finally {
      setForgotCodeBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-screen flex-col overflow-x-clip">
      {/* World clock + WhatsApp channel + theme — sticky so they stay
          visible while scrolling (the WhatsApp logo is on every page for the
          operator AND subscribers). */}
      <div className="sticky top-0 z-20 flex w-full max-w-[calc(100%-1.5rem)] flex-wrap items-center justify-end gap-2 self-end px-4 py-2.5">
        <WhatsAppChannelButton />
        <WorldClock />
        <ThemeToggle />
      </div>

      {/* Auth Content */}
      <div className="flex-1 flex items-center justify-center px-4 pt-2 pb-16 sm:pt-2 sm:pb-10">
        <div className="flex items-center justify-center h-full flex-col w-full max-w-[440px]">
          <Card className="w-full min-w-0 pb-0 border shadow-md">
            {step === "signIn" ? (
              <>
                <CardHeader className="text-center">
                  <button
                    type="button"
                    onClick={() => navigate("/")}
                    aria-label="BINARY AI — back to home"
                    className="mx-auto mb-4 mt-4 flex cursor-pointer flex-col items-center gap-1.5 transition-transform hover:scale-105 active:scale-95"
                  >
                    <BrandLogo
                      tileClassName="size-14"
                      rounded="rounded-xl"
                      iconClassName="size-7"
                      withWordmark
                      stacked
                      wordmarkClassName="text-base"
                    />
                  </button>
                  <CardTitle className="text-xl">Get Started</CardTitle>
                  <CardDescription>
                    Log in with your registered email and password, or create an
                    account below
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {notice && (
                    <div className="mb-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-400">
                      <CheckCircle2 className="mr-1.5 inline h-4 w-4" />
                      {notice}
                    </div>
                  )}
                  {/* Continue as guest — terminal-operator-only (verified on the
                      gate page with the registered email + passphrase). A
                      FRESH code popup is required first: each click emails a
                      fresh code to the operator, and only a verified code
                      allows the anonymous guest session. */}
                  {isOperatorGuest && !isAuthenticated && (
                    <div className="mb-4 space-y-2">
                      {/* Hidden passphrase field — must be entered correctly
                          before the guest button becomes clickable. */}
                      <div className="space-y-1.5">
                        <div className="relative">
                          <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                          <Input
                            type="password"
                            placeholder="Enter access passphrase"
                            className="pl-9 font-mono text-xs"
                            value={guestPassphrase}
                            onChange={(e) => {
                              setGuestPassphrase(e.target.value);
                              setGuestPassphraseOk(false);
                              setGuestPassphraseError(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && guestPassphrase.trim()) {
                                e.preventDefault();
                                handleVerifyGuestPassphrase();
                              }
                            }}
                            disabled={guestPassphraseOk}
                          />
                          {guestPassphraseOk && (
                            <Check className="absolute right-3 top-3 h-4 w-4 text-emerald-400" />
                          )}
                        </div>
                        {!guestPassphraseOk && guestPassphrase.trim() && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="w-full text-xs"
                            onClick={handleVerifyGuestPassphrase}
                            disabled={guestPassphraseChecking}
                          >
                            {guestPassphraseChecking ? (
                              <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
                            ) : (
                              <KeyRound className="mr-1.5 h-3 w-3" />
                            )}
                            Verify passphrase
                          </Button>
                        )}
                        {guestPassphraseError && (
                          <p className="text-center text-[10px] text-red-500">
                            {guestPassphraseError}
                          </p>
                        )}
                      </div>
                      {/* Guest button — only clickable after passphrase is verified */}
                      <Button
                        type="button"
                        variant="outline"
                        className="w-full"
                        onClick={() => setGuestDialogOpen(true)}
                        disabled={!guestPassphraseOk}
                      >
                        <UserRound className="mr-2 h-4 w-4" />
                        Continue as guest
                      </Button>
                      {/* Forgot code — generates a new reusable code and sends a reset link */}
                      <div className="flex flex-col items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleForgotCode()}
                          disabled={forgotCodeBusy || !guestPassphraseOk}
                          className="flex items-center gap-1 text-[11px] font-medium text-primary underline-offset-4 hover:underline disabled:opacity-50"
                        >
                          {forgotCodeBusy ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            <RotateCcw className="size-3" />
                          )}
                          Forgot code
                        </button>
                        {forgotCodeNotice && (
                          <p className="text-center text-[10px] leading-4 text-emerald-400">
                            {forgotCodeNotice}
                          </p>
                        )}
                      </div>
                      <p className="mt-1 text-center text-[10px] leading-4 text-muted-foreground">
                        Terminal-operator session — enter your reusable
                        passcode in the popup to access the terminal.
                      </p>
                    </div>
                  )}

                  <div className="relative">
                    <div className="absolute inset-0 flex items-center">
                      <span className="w-full border-t" />
                    </div>
                    <div className="relative flex justify-center text-xs uppercase">
                      <span className="bg-background px-2 text-muted-foreground">
                        Sign up
                      </span>
                    </div>
                  </div>

                  {/* Sign up — preferred email + preferred password, stored in
                      the backend so the email is registered. EmailOTP follows
                      "Sign up" for its completion: a verification code is
                      emailed to the address and the account is fully live
                      after the OTP step. */}
                  <form onSubmit={handleSignUp} className="mt-3 space-y-2.5">
                    <div className="relative">
                      <AtSign className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        name="signUpEmail"
                        placeholder="Preferred email address"
                        type="email"
                        className="pl-9"
                        value={signUpEmail}
                        onChange={(e) => setSignUpEmail(e.target.value)}
                        disabled={isLoading || signUpLoading}
                        autoComplete="email"
                      />
                    </div>
                    <div className="relative">
                      <KeyRound className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        name="signUpPassword"
                        placeholder="Preferred password (min 8 chars)"
                        type="password"
                        className="pl-9"
                        value={signUpPassword}
                        onChange={(e) => setSignUpPassword(e.target.value)}
                        disabled={isLoading || signUpLoading}
                        autoComplete="new-password"
                      />
                    </div>
                    {/* Live password rules checklist */}
                    {signUpPassword.length > 0 && (
                      <ul className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
                        {(
                          [
                            ["length", "8+ characters"],
                            ["capital", "1 capital letter"],
                            ["number", "1 number"],
                            ["special", "1 special symbol"],
                          ] as const
                        ).map(([key, label]) => {
                          const ok = passwordChecks(signUpPassword)[key];
                          return (
                            <li
                              key={key}
                              className={`flex items-center gap-1 ${
                                ok
                                  ? "text-emerald-400"
                                  : "text-muted-foreground"
                              }`}
                            >
                              {ok ? (
                                <Check className="size-3 shrink-0" />
                              ) : (
                                <X className="size-3 shrink-0" />
                              )}
                              <span className="truncate">{label}</span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {signUpError && (
                      <p className="text-sm text-red-500">{signUpError}</p>
                    )}
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={
                        isLoading ||
                        signUpLoading ||
                        !signUpEmail.trim() ||
                        !signUpPassword
                      }
                    >
                      {signUpLoading ? (
                        <>
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          Creating…
                        </>
                      ) : (
                        <>
                          <UserPlus className="mr-1.5 h-3.5 w-3.5" />
                          Sign up
                        </>
                      )}
                    </Button>
                  </form>

                  <div className="relative mt-4">
                    <div className="absolute inset-0 flex items-center">
                      <span className="w-full border-t" />
                    </div>
                    <div className="relative flex justify-center text-xs uppercase">
                      <span className="bg-background px-2 text-muted-foreground">
                        Sign in
                      </span>
                    </div>
                  </div>

                  {/* Sign in — registered email + valid password grants direct
                      access to the terminal; anything else is rejected. */}
                  <form onSubmit={handleEmailSubmit} className="mt-3 space-y-2.5">
                    <div className="relative">
                      <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        name="email"
                        placeholder="Registered email address"
                        type="email"
                        className="pl-9"
                        value={signInEmail}
                        onChange={(e) => setSignInEmail(e.target.value)}
                        disabled={isLoading}
                        autoComplete="email"
                        required
                      />
                    </div>
                    <div className="relative">
                      <KeyRound className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        name="password"
                        placeholder="Password"
                        type="password"
                        className="pl-9"
                        value={signInPassword}
                        onChange={(e) => setSignInPassword(e.target.value)}
                        disabled={isLoading}
                        autoComplete="current-password"
                        required
                      />
                    </div>
                    {error && (
                      <p className="text-sm text-red-500">{error}</p>
                    )}
                    <div className="grid grid-cols-[auto_1fr_auto] items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          setForgotEmail("");
                          setStep("forgotEmail");
                        }}
                        disabled={isLoading}
                        className="text-xs font-medium text-primary underline-offset-4 transition-colors hover:text-primary/80 hover:underline disabled:opacity-50"
                      >
                        Forgot password
                      </button>
                      <span />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleReset}
                        disabled={isLoading}
                        title="Clear the sign-in fields"
                      >
                        <RotateCcw className="mr-1 h-3 w-3" />
                        Reset
                      </Button>
                    </div>
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={
                        isLoading || !signInEmail.trim() || !signInPassword
                      }
                    >
                      {isLoading ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <ArrowRight className="mr-2 h-4 w-4" />
                      )}
                      Sign in
                    </Button>
                  </form>

                  <p className="mt-4 text-center text-[11px] leading-4 text-muted-foreground">
                    Subscribers enter the terminal with the same email used when
                    subscribing — no guest access.
                  </p>
                </CardContent>
              </>
            ) : step === "forgotEmail" ? (
              <>
                <CardHeader className="text-center mt-4">
                  <CardTitle>Reset your password</CardTitle>
                  <CardDescription>
                    Enter your registered email — we'll send a verification code
                  </CardDescription>
                </CardHeader>
                <form onSubmit={handleForgotEmailSubmit}>
                  <CardContent className="pb-4">
                    <div className="relative">
                      <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        placeholder="Registered email address"
                        type="email"
                        className="pl-9"
                        value={forgotEmail}
                        onChange={(e) => setForgotEmail(e.target.value)}
                        disabled={isLoading}
                        autoComplete="email"
                        required
                      />
                    </div>
                    {error && (
                      <p className="mt-2 text-sm text-red-500">{error}</p>
                    )}
                  </CardContent>
                  <CardFooter className="flex-col gap-2">
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={isLoading || !forgotEmail.trim()}
                    >
                      {isLoading ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Sending…
                        </>
                      ) : (
                        <>
                          Send reset code
                          <ArrowRight className="ml-2 h-4 w-4" />
                        </>
                      )}
                    </Button>
                    <p className="text-center text-[11px] leading-4 text-muted-foreground">
                      Subscribers: sign in with the same email you used when
                      subscribing.
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        setStep("signIn");
                        setError(null);
                      }}
                      disabled={isLoading}
                      className="w-full"
                    >
                      Back to sign in
                    </Button>
                  </CardFooter>
                </form>
              </>
            ) : step.view === "otp" ? (
              <>
                <CardHeader className="text-center mt-4">
                  <CardTitle>Check your email</CardTitle>
                  <CardDescription>
                    We've sent a code to {step.email}
                  </CardDescription>
                </CardHeader>
                <form onSubmit={handleOtpSubmit}>
                  <CardContent className="pb-4">
                    <input type="hidden" name="email" value={step.email} />
                    <input type="hidden" name="code" value={otp} />

                    <div className="flex justify-center">
                      <InputOTP
                        value={otp}
                        onChange={setOtp}
                        maxLength={6}
                        disabled={isLoading}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && otp.length === 6 && !isLoading) {
                            // Find the closest form and submit it
                            const form = (e.target as HTMLElement).closest(
                              "form",
                            );
                            if (form) {
                              form.requestSubmit();
                            }
                          }
                        }}
                      >
                        <InputOTPGroup>
                          {Array.from({ length: 6 }).map((_, index) => (
                            <InputOTPSlot key={index} index={index} />
                          ))}
                        </InputOTPGroup>
                      </InputOTP>
                    </div>
                    {error && (
                      <p className="mt-2 text-sm text-red-500 text-center">
                        {error}
                      </p>
                    )}
                    <p className="text-sm text-muted-foreground text-center mt-4">
                      Didn't receive a code?{" "}
                      <Button
                        variant="link"
                        className="p-0 h-auto"
                        onClick={() => {
                          setOtp("");
                          setError(null);
                          if (otpPurpose === "signIn") {
                            setStep("signIn");
                          } else {
                            setStep("forgotEmail");
                          }
                        }}
                      >
                        Try again
                      </Button>
                    </p>
                  </CardContent>
                  <CardFooter className="flex-col gap-2">
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={isLoading || otp.length !== 6}
                    >
                      {isLoading ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Verifying...
                        </>
                      ) : (
                        <>
                          Verify code
                          <ArrowRight className="ml-2 h-4 w-4" />
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        if (otpPurpose === "signIn") {
                          setStep("signIn");
                        } else {
                          setStep("signIn");
                        }
                        setError(null);
                      }}
                      disabled={isLoading}
                      className="w-full"
                    >
                      Use different email
                    </Button>
                  </CardFooter>
                </form>
              </>
            ) : (
              <>
                <CardHeader className="text-center mt-4">
                  <CardTitle>Set a new password</CardTitle>
                  <CardDescription>
                    Your email is verified — choose a new preferred password
                  </CardDescription>
                </CardHeader>
                <form onSubmit={handleNewPasswordSubmit}>
                  <CardContent className="space-y-2.5 pb-4">
                    <div className="relative">
                      <KeyRound className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        placeholder="New password (min 8 chars)"
                        type="password"
                        className="pl-9"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        disabled={isLoading}
                        autoComplete="new-password"
                      />
                    </div>
                    <div className="relative">
                      <KeyRound className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        placeholder="Confirm new password"
                        type="password"
                        className="pl-9"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        disabled={isLoading}
                        autoComplete="new-password"
                      />
                    </div>
                    {newPassword.length > 0 && (
                      <ul className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
                        {(
                          [
                            ["length", "8+ characters"],
                            ["capital", "1 capital letter"],
                            ["number", "1 number"],
                            ["special", "1 special symbol"],
                          ] as const
                        ).map(([key, label]) => {
                          const ok = passwordChecks(newPassword)[key];
                          return (
                            <li
                              key={key}
                              className={`flex items-center gap-1 ${
                                ok
                                  ? "text-emerald-400"
                                  : "text-muted-foreground"
                              }`}
                            >
                              {ok ? (
                                <Check className="size-3 shrink-0" />
                              ) : (
                                <X className="size-3 shrink-0" />
                              )}
                              <span className="truncate">{label}</span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {error && (
                      <p className="text-sm text-red-500">{error}</p>
                    )}
                  </CardContent>
                  <CardFooter className="flex-col gap-2">
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={isLoading || !newPassword}
                    >
                      {isLoading ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Updating…
                        </>
                      ) : (
                        <>
                          Update password
                          <ArrowRight className="ml-2 h-4 w-4" />
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        setStep("signIn");
                        setError(null);
                      }}
                      disabled={isLoading}
                      className="w-full"
                    >
                      Back to sign in
                    </Button>
                  </CardFooter>
                </form>
              </>
            )}
          </Card>

          {/* Fresh-code popup — "Continue as guest" opens THIS first. Each
              click emails a fresh code to the operator; only a verified code
              allows the anonymous guest session into the terminal. */}
          <GuestCodeDialog
            open={guestDialogOpen}
            onOpenChange={setGuestDialogOpen}
            onVerified={handleGuest}
            contextLabel="continue as guest"
          />

          {/* Congratulations popup — shown right after the account is created */}
          <Dialog open={showCongrats} onOpenChange={setShowCongrats}>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <div className="mx-auto mb-2 flex size-12 items-center justify-center rounded-full bg-emerald-500/15">
                  <CheckCircle2 className="size-7 text-emerald-400" />
                </div>
                <DialogTitle className="text-center text-xl">
                  Congratulations!!!
                </DialogTitle>
                <DialogDescription className="text-center">
                  Your account has been successfully created. Go back and enter
                  your registered email address to sign in.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter className="sm:justify-center">
                <Button
                  onClick={() => {
                    setShowCongrats(false);
                    handleReset();
                  }}
                >
                  Go back to sign in
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <div className="py-4 px-6 text-xs text-center text-muted-foreground bg-muted border-t rounded-b-lg">
        Secured by{" "}
        <span className="font-semibold tracking-wide text-emerald-400/90">
          VPS
        </span>
      </div>
      <PoweredByShcs />
    </div>
  );
}

export default function AuthPage(props: AuthProps) {
  return (
    <Suspense>
      <Auth {...props} />
    </Suspense>
  );
}
