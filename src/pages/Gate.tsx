import { BrandLogo } from "@/components/BrandLogo";
import { HowToVideo } from "@/components/gate/HowToVideo";
import { PoweredByShcs } from "@/components/PoweredByShcs";
import { ThemeToggle } from "@/components/ThemeToggle";
import { WhatsAppChannelButton } from "@/components/WhatsAppChannelButton";
import { WorldClock } from "@/components/WorldClock";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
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
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { markGateUnlocked } from "@/lib/gate-session";
import { useAction, useMutation, useQuery } from "convex/react";
import {
  ArrowRight,
  AtSign,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  FileUp,
  KeyRound,
  Loader2,
  LocateFixed,
  Lock,
  Mail,
  MapPin,
  MessageSquareText,
  Paperclip,
  Play,
  ShieldCheck,
  Sparkles,
  Upload,
  UserRound,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";

/**
 * Gate page — appears BEFORE the landing page. (module refresh marker) Two locked dashboards share
 * this screen: the TERMINAL OPERATOR (email + passphrase, validated against
 * the backend) and the SUBSCRIBER (subscribing email + unique pass code).
 * Both unlock the same landing page. The thumbnail's SUBSCRIBE NOW button
 * opens the subscription popup that issues each subscriber's pass code and
 * delivers the request to the terminal operator's email. A successful
 * operator unlock flags this browser session (so the auth page can offer
 * "Continue as guest" — operator-only), while a subscriber unlock clears it.
 * Subscriber pass codes are valid for 72 hours after issue. Below the
 * dashboards sits the shared Terminal Operator Console (see
 * A short video with a humanistic avatar explains how to subscribe and gain
 * access. The Terminal Operator Console does NOT appear on this page — it only
 * appears on the terminal page of the terminal operator (never on a
 * subscriber's terminal page), where the operator manages stored pass codes —
 * block / unblock / change / send — with search + a delivery audit log.
 */
export default function Gate() {
  const navigate = useNavigate();

  const ensureOperator = useMutation(api.operator.ensureOperator);
  const validateOperator = useMutation(api.operator.validateOperator);
  // Email-sending functions run as Convex ACTIONS (mutations cannot send mail).
  const requestOperatorPassCode = useAction(api.operator.requestOperatorPassCode);
  const revealOperatorPassphrase = useMutation(api.operator.revealOperatorPassphrase);
  const changeOperatorPassphrase = useMutation(api.operator.changeOperatorPassphrase);
  const validateSubscriber = useMutation(api.subscriptions.validateSubscriber);
  const submitSubscription = useAction(api.subscriptions.submitSubscription);
  const generateUploadUrl = useMutation(api.subscriptions.generateUploadUrl);
  const submitSendPasscode = useAction(api.sendPasscode.submitSendPasscode);

  // Terminal operator dashboard.
  const [opEmail, setOpEmail] = useState("");
  const [opPassphrase, setOpPassphrase] = useState("");
  const [opShowPass, setOpShowPass] = useState(false);
  const [opLoading, setOpLoading] = useState(false);
  const [opError, setOpError] = useState<string | null>(null);

  // Forgot-passphrase (dynamic pass code) popup dialog.
  const [forgotPassOpen, setForgotPassOpen] = useState(false);
  const [codeSending, setCodeSending] = useState(false);
  const [codeStatus, setCodeStatus] = useState<string | null>(null);
  const [opCode, setOpCode] = useState("");
  const [revealed, setRevealed] = useState<string | null>(null);
  const [changeMode, setChangeMode] = useState(false);
  const [newOpPass, setNewOpPass] = useState("");
  const [confirmOpPass, setConfirmOpPass] = useState("");
  const [opCodeBusy, setOpCodeBusy] = useState(false);
  const [opCodeError, setOpCodeError] = useState<string | null>(null);
  // Step: after code is verified, reveal/change are clickable but NOT effective
  // until the operator verifies with the second default passphrase.
  const [codeVerified, setCodeVerified] = useState(false);
  const [secondPassInput, setSecondPassInput] = useState("");
  const [secondPassVerified, setSecondPassVerified] = useState(false);
  const [secondPassBusy, setSecondPassBusy] = useState(false);
  const [secondPassError, setSecondPassError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<"reveal" | "change" | null>(null);
  const verifySecondPassphrase = useMutation(api.operator.verifyOperatorSecondPassphrase);

  // Subscriber dashboard.
  const [subEmail, setSubEmail] = useState("");
  const [subCode, setSubCode] = useState("");
  const [subLoading, setSubLoading] = useState(false);
  const [subError, setSubError] = useState<string | null>(null);
  // Subscriber EmailOTP step — after passcode validation, an OTP is sent.
  const [subOtpPhase, setSubOtpPhase] = useState(false);
  const [subOtp, setSubOtp] = useState("");
  const [subOtpSending, setSubOtpSending] = useState(false);
  const [subOtpVerifying, setSubOtpVerifying] = useState(false);
  const [subOtpError, setSubOtpError] = useState<string | null>(null);
  const sendSubscriberOtp = useMutation(api.subscriptions.sendSubscriberOtp);
  const verifySubscriberOtp = useMutation(api.subscriptions.verifySubscriberOtp);

  // Subscribe popup (from the thumbnail).
  const [subscribeOpen, setSubscribeOpen] = useState(false);
  const [subForm, setSubForm] = useState({
    fullName: "",
    email: "",
    location: "",
    subject: "",
    message: "",
  });
  // Payment-confirmation file (required for the "Send a passcode" flow).
  const [subAttachment, setSubAttachment] = useState<{ file: File } | null>(
    null,
  );
  const [subFormLoading, setSubFormLoading] = useState(false);
  const [subFormError, setSubFormError] = useState<string | null>(null);
  // The backend deliberately returns only `passCodeIssued` — the plaintext
  // code never reaches the browser, so it cannot be copied from anywhere.
  const [subResult, setSubResult] = useState<{
    flow: "request" | "send" | "other";
    passCodeIssued: boolean;
  } | null>(null);
  // Location auto-detect helper state.
  const [locating, setLocating] = useState(false);
  const [locError, setLocError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // "Send a passcode" is the PAYMENT path for an ALREADY-REGISTERED email —
  // the backend only reviews receipts for real subscribers, so the popup
  // checks registration live and keeps Submit disabled for unregistered
  // emails ("Other issues" accepts any email, registered or not).
  const sendFlowEmail =
    subForm.subject === "Send a passcode" &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(subForm.email.trim())
      ? subForm.email.trim()
      : null;
  const subRegistered = useQuery(
    api.subscriptions.getSubscriber,
    sendFlowEmail ? { email: sendFlowEmail } : "skip",
  );

  // Idempotently seed the terminal operator row (default email + encrypted
  // passphrase live in the backend — never on the client).
  useEffect(() => {
    ensureOperator().catch(() => undefined);
  }, [ensureOperator]);

  const handleOperatorUnlock = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setOpError(null);
    setOpLoading(true);
    try {
      const res = await validateOperator({
        email: opEmail,
        passphrase: opPassphrase,
      });
      if (res.ok) {
        // Flag this browser session as operator-verified — the auth page uses
        // it to offer "Continue as guest" (terminal-operator-only access).
        sessionStorage.setItem("binary-ai-operator", "1");
        // Stamp the gate unlock so the landing page guard lets this session in.
        markGateUnlocked();
        navigate("/landing");
      } else {
        setOpError("Invalid terminal operator email or passphrase.");
        setOpLoading(false);
      }
    } catch (error) {
      setOpError(
        error instanceof Error ? error.message : "Failed to verify. Try again.",
      );
      setOpLoading(false);
    }
  };

  const handleRequestCode = async () => {
    setCodeSending(true);
    setCodeStatus(null);
    setOpCodeError(null);
    try {
      await requestOperatorPassCode();
      setCodeStatus(
        "A dynamic pass code was sent to the terminal operator emails (primary + secondary). It expires in 15 minutes.",
      );
    } catch (error) {
      setCodeStatus(null);
      setOpCodeError(
        error instanceof Error ? error.message : "Failed to send the pass code.",
      );
    } finally {
      setCodeSending(false);
    }
  };

  const handleReveal = async () => {
    if (!opCode.trim()) return;
    // Reached only AFTER step 2 proves the second default passphrase
    // server-side — no state re-check here: `secondPassVerified` would still
    // be stale inside that same event and would dead-end the dialog.
    setOpCodeBusy(true);
    setOpCodeError(null);
    try {
      const res = await revealOperatorPassphrase({ code: opCode.trim() });
      setRevealed(res.passphrase);
    } catch (error) {
      setRevealed(null);
      setOpCodeError(
        error instanceof Error ? error.message : "Invalid or expired pass code.",
      );
    } finally {
      setOpCodeBusy(false);
    }
  };

  const handleChangePassphrase = async () => {
    if (!opCode.trim()) return;
    // If second passphrase not yet verified, prompt for it first
    if (!secondPassVerified) {
      setPendingAction("change");
      return;
    }
    setOpCodeError(null);
    if (newOpPass.length < 8) {
      setOpCodeError("Passphrase must be at least 8 characters.");
      return;
    }
    if (newOpPass !== confirmOpPass) {
      setOpCodeError("Passphrases do not match.");
      return;
    }
    setOpCodeBusy(true);
    try {
      await changeOperatorPassphrase({
        code: opCode.trim(),
        newPassphrase: newOpPass,
      });
      setRevealed(null);
      setChangeMode(false);
      setNewOpPass("");
      setConfirmOpPass("");
      setOpCode("");
      setOpCodeError(null);
      // Return to step 1 — the success status only renders there, and with
      // both steps still marked complete the dialog would show no step at all.
      setCodeVerified(false);
      setSecondPassVerified(false);
      setSecondPassInput("");
      setSecondPassError(null);
      setCodeStatus("Passphrase updated. Use the new passphrase to unlock the terminal.");
    } catch (error) {
      setOpCodeError(
        error instanceof Error ? error.message : "Invalid or expired pass code.",
      );
    } finally {
      setOpCodeBusy(false);
    }
  };

  /**
   * Verify the second default passphrase (the hidden guest passphrase stored
   * in the backend). Only after this verification does the pending reveal/change
   * action become effective.
   */
  const handleVerifySecondPass = async (action: "reveal" | "change") => {
    if (!secondPassInput.trim()) return;
    setSecondPassBusy(true);
    setSecondPassError(null);
    try {
      const res = await verifySecondPassphrase({
        passphrase: secondPassInput.trim(),
      });
      if (res.ok) {
        setSecondPassVerified(true);
        setSecondPassError(null);
        // Execute the action THIS button asked for. It is passed explicitly
        // because reading `pendingAction` from state here would see the value
        // from before this event — the dialog would end with no step rendered.
        if (action === "reveal") {
          await handleReveal();
        } else {
          setChangeMode(true);
        }
        setPendingAction(null);
      } else {
        setSecondPassError("Invalid second passphrase. Please try again.");
      }
    } catch (error) {
      setSecondPassError(
        error instanceof Error ? error.message : "Verification failed.",
      );
    } finally {
      setSecondPassBusy(false);
    }
  };

  const handleSubscriberUnlock = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setSubError(null);
    setSubLoading(true);
    try {
      // Step 1: Validate pass code
      const res = await validateSubscriber({
        email: subEmail,
        code: subCode,
      });
      if (res.blocked) {
        setSubError(
          "This pass code has been blocked by the terminal operator. Contact support to restore access.",
        );
        setSubLoading(false);
        return;
      }
      if (res.expired) {
        setSubError(
          "This pass code has expired. Codes are only valid for 72 hours after they are issued — ask the terminal operator to issue a new one.",
        );
        setSubLoading(false);
        return;
      }
      if (!res.ok) {
        setSubError(
          "No matching subscription for this email + pass code. Subscribe below to get a pass code.",
        );
        setSubLoading(false);
        return;
      }
      // Pass code validated — send EmailOTP as second factor before landing.
      setSubOtpPhase(true);
      setSubOtp("");
      setSubOtpError(null);
      setSubOtpSending(true);
      try {
        await sendSubscriberOtp({ email: subEmail.trim() });
      } catch {
        setSubOtpError("Failed to send verification code. Please try again.");
      } finally {
        setSubOtpSending(false);
      }
    } catch (error) {
      setSubError(
        error instanceof Error ? error.message : "Failed to verify. Try again.",
      );
      setSubLoading(false);
    }
  };

  /**
   * Auto-detect the subscriber's location — browser geolocation, then a free
   * reverse-geocode lookup to turn coordinates into "City, Region, Country".
   * Falls back to a friendly manual-entry hint when unavailable/denied.
   */
  const handleDetectLocation = () => {
    setLocating(true);
    setLocError(null);
    if (!("geolocation" in navigator)) {
      setLocError(
        "Location detection isn't supported by this browser — type your location manually.",
      );
      setLocating(false);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        try {
          const res = await fetch(
            `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${position.coords.latitude}&longitude=${position.coords.longitude}&localityLanguage=en`,
          );
          if (!res.ok) throw new Error("geocode failed");
          const data = (await res.json()) as {
            city?: string;
            locality?: string;
            principalSubdivision?: string;
            countryName?: string;
          };
          const parts = [
            data.city ?? data.locality,
            data.principalSubdivision,
            data.countryName,
          ].filter(Boolean);
          setSubForm((f) => ({
            ...f,
            location: parts.join(", ") || "Unknown location",
          }));
        } catch {
          setLocError(
            "Could not resolve your location automatically — type it manually.",
          );
        } finally {
          setLocating(false);
        }
      },
      () => {
        setLocError(
          "Location access was denied — type your location manually.",
        );
        setLocating(false);
      },
      { timeout: 10_000 },
    );
  };

  /** Keep the selected payment-confirmation file (PNG/JPG/PDF/…). */
  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setSubAttachment(file ? { file } : null);
    // Reset the input value so re-selecting the same file re-fires the change.
    event.target.value = "";
  };

  const handleSubscribeSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setSubFormError(null);
    setSubFormLoading(true);
    const subject = subForm.subject.trim();
    try {
      if (subject === "Send a passcode") {
        // The submit button only enables once a payment receipt is attached.
        if (!subAttachment) {
          throw new Error(
            "Upload a payment-confirmation file (PNG/JPG/PDF) before sending a pass code.",
          );
        }
        // Upload the receipt to Convex storage, then hand the storage id to
        // the submitSendPasscode action (the operator gets it as an inline
        // attachment; no pass code is issued until they confirm the payment).
        // Convex's one-time upload URL accepts POST and answers with the
        // storage id in the JSON body.
        const uploadUrl = await generateUploadUrl();
        const upload = await fetch(uploadUrl, {
          method: "POST",
          headers: {
            "Content-Type":
              subAttachment.file.type || "application/octet-stream",
          },
          body: subAttachment.file,
        });
        if (!upload.ok) {
          throw new Error("Failed to upload the payment confirmation. Try again.");
        }
        const { storageId } = (await upload.json()) as { storageId?: string };
        if (!storageId) {
          throw new Error("Failed to upload the payment confirmation. Try again.");
        }
        await submitSendPasscode({
          fullName: subForm.fullName,
          email: subForm.email,
          location: subForm.location,
          message: subForm.message,
          attachmentStorageId: storageId as Id<"_storage">,
          attachmentName: subAttachment.file.name,
          attachmentType: subAttachment.file.type || "application/octet-stream",
        });
        setSubResult({ flow: "send", passCodeIssued: false });
      } else {
        const res = await submitSubscription({
          fullName: subForm.fullName,
          email: subForm.email,
          location: subForm.location,
          subject,
          message: subForm.message,
        });
        setSubResult({
          flow: subject === "Other issues" ? "other" : "request",
          passCodeIssued: res.passCodeIssued,
        });
      }
    } catch (error) {
      setSubFormError(
        error instanceof Error ? error.message : "Failed to subscribe. Try again.",
      );
    } finally {
      setSubFormLoading(false);
    }
  };

  const closeSubscribe = () => {
    setSubscribeOpen(false);
    setSubResult(null);
    setSubFormError(null);
    setSubAttachment(null);
    setLocError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  return (
    <div className="min-h-screen overflow-x-clip bg-background text-foreground">
      {/* ambient glow */}
      <div
        className="pointer-events-none fixed inset-0"
        style={{
          background:
            "radial-gradient(600px 300px at 15% -10%, rgba(245,196,81,0.10), transparent 60%), radial-gradient(700px 400px at 90% 5%, rgba(124,58,237,0.10), transparent 60%)",
        }}
      />

      {/* Header — sticky so the world clock + date stay visible while scrolling */}
      <header className="sticky top-0 z-40 border-b border-border/50 bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-4">
          <BrandLogo
            tileClassName="size-9"
            iconClassName="size-5"
            withWordmark
            wordmarkClassName="text-base"
          />
          <div className="flex items-center gap-2">
            <WorldClock className="hidden sm:flex" />
            <WhatsAppChannelButton />
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-6xl px-5 pb-16">
        {/* Hero + thumbnail */}
        <section className="grid items-center gap-10 pb-14 pt-12 lg:grid-cols-2">
          <div>
            <Badge className="mb-4 border-amber-400/30 bg-amber-400/10 px-3 py-1 text-amber-300">
              <Sparkles className="size-3" /> OPERATOR · SUBSCRIBER ACCESS GATE
            </Badge>
            <h1 className="text-4xl font-extrabold leading-[1.08] tracking-tight sm:text-5xl">
              Unlock the{" "}
              <span className="bg-gradient-to-r from-gold via-amber-400 to-gold bg-clip-text text-transparent">
                BINARY AI
              </span>{" "}
              terminal
            </h1>
            <p className="mt-5 max-w-lg text-base leading-7 text-muted-foreground">
              This page sits before the landing page. The terminal operator
              unlocks it with the registered email + passphrase; subscribers
              unlock it with the unique pass code issued to their subscribing
              email. Everything is verified server-side.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="size-3.5 text-amber-400" /> Operator passphrase AES-256-GCM encrypted
              </span>
              <span className="flex items-center gap-1.5">
                <KeyRound className="size-3.5 text-amber-400" /> One pass code per email
              </span>
              <span className="flex items-center gap-1.5">
                <Mail className="size-3.5 text-amber-400" /> Codes expire after 72 hours
              </span>
            </div>
          </div>
          <Thumbnail onSubscribe={() => setSubscribeOpen(true)} />
        </section>

        {/* Dashboards */}
        <section className="grid gap-6 md:grid-cols-2">
          {/* Terminal operator dashboard */}
          <Card className="relative overflow-hidden border-border/70">
            <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-400 via-amber-500 to-rose-400" />
            <CardHeader className="text-center">
              <div className="mx-auto mb-1 flex size-12 items-center justify-center rounded-xl bg-gradient-to-br from-amber-300 to-amber-500 text-[#1a1405] shadow-lg shadow-amber-500/20">
                <ShieldCheck className="size-6" />
              </div>
              <BrandLogo
                tileClassName="hidden"
                withWordmark
                stacked
                wordmarkClassName="text-base"
              />
              <CardTitle className="mt-2 text-lg">Terminal Operator</CardTitle>
              <CardDescription>
                Restricted access — enter the registered operator email
                (primary or secondary) + the same passphrase to unlock the
                landing page.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={handleOperatorUnlock} className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="op-email">Operator email</Label>
                  <div className="relative">
                    <AtSign className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="op-email"
                      type="email"
                      placeholder="Terminal operator email"
                      className="pl-9"
                      value={opEmail}
                      onChange={(e) => setOpEmail(e.target.value)}
                      autoComplete="username"
                      disabled={opLoading}
                      required
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-passphrase">Passphrase</Label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="op-passphrase"
                      type={opShowPass ? "text" : "password"}
                      placeholder="Terminal operator passphrase"
                      className="pl-9 pr-9"
                      value={opPassphrase}
                      onChange={(e) => setOpPassphrase(e.target.value)}
                      autoComplete="current-password"
                      disabled={opLoading}
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setOpShowPass((v) => !v)}
                      aria-label={opShowPass ? "Hide passphrase" : "Show passphrase"}
                      className="absolute right-2 top-2 rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {opShowPass ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>
                {opError && <p className="text-sm text-red-500">{opError}</p>}
                <Button
                  type="submit"
                  className="w-full"
                  disabled={opLoading || !opEmail.trim() || !opPassphrase}
                >
                  {opLoading ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <ArrowRight className="mr-2 h-4 w-4" />
                  )}
                  Unlock terminal
                </Button>
              </form>

              <div className="border-t border-border/60 pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setForgotPassOpen(true);
                    setCodeStatus(null);
                    setOpCodeError(null);
                    setOpCode("");
                    setRevealed(null);
                    setChangeMode(false);
                    setNewOpPass("");
                    setConfirmOpPass("");
                    setCodeVerified(false);
                    setSecondPassVerified(false);
                    setSecondPassInput("");
                    setSecondPassError(null);
                    setPendingAction(null);
                  }}
                  className="text-xs font-medium text-primary underline-offset-4 transition-colors hover:underline"
                >
                  Forgot passphrase? Get a dynamic pass code
                </button>
              </div>
            </CardContent>
          </Card>

          {/* Subscriber dashboard */}
          <Card className="relative overflow-hidden border-border/70">
            <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-400 via-emerald-500 to-sky-400" />
            <CardHeader className="text-center">
              <div className="mx-auto mb-1 flex size-12 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-300 to-emerald-500 text-[#06281a] shadow-lg shadow-emerald-500/20">
                <UserRound className="size-6" />
              </div>
              <BrandLogo
                tileClassName="hidden"
                withWordmark
                stacked
                wordmarkClassName="text-base"
              />
              <CardTitle className="mt-2 text-lg">Subscriber</CardTitle>
              <CardDescription>
                Already subscribed? Enter the email you subscribed with + the
                unique pass code you received to unlock the landing page. Codes
                are valid for 72 hours after they are issued.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubscriberUnlock} className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="sub-email">Subscribing email address</Label>
                  <div className="relative">
                    <AtSign className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="sub-email"
                      type="email"
                      placeholder="Email used for subscribing"
                      className="pl-9"
                      value={subEmail}
                      onChange={(e) => setSubEmail(e.target.value)}
                      autoComplete="email"
                      disabled={subLoading}
                      required
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sub-code">Pass code</Label>
                  <div className="relative">
                    <KeyRound className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="sub-code"
                      placeholder="Your unique pass code"
                      className="pl-9 font-mono tracking-widest"
                      value={subCode}
                      onChange={(e) => setSubCode(e.target.value)}
                      autoComplete="one-time-code"
                      disabled={subLoading}
                      required
                    />
                  </div>
                </div>

                {subError && <p className="text-sm text-red-500">{subError}</p>}
                <Button
                  type="submit"
                  className="w-full"
                  disabled={subLoading || !subEmail.trim() || !subCode.trim()}
                >
                  {subLoading ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <ArrowRight className="mr-2 h-4 w-4" />
                  )}
                  Unlock landing
                </Button>
                <p className="pt-1 text-center text-[11px] text-muted-foreground">
                  Don&apos;t have a pass code yet? Tap{" "}
                  <button
                    type="button"
                    onClick={() => setSubscribeOpen(true)}
                    className="font-bold text-primary underline-offset-4 hover:underline"
                  >
                    SUBSCRIBE NOW
                  </button>{" "}
                  on the thumbnail.
                </p>
              </form>
            </CardContent>
          </Card>
        </section>

        {/* How-to video — a humanistic avatar explains how to subscribe and
            gain access to the landing page. The terminal operator console does
            NOT appear here: it only appears on the terminal page of the
            terminal operator (never on a subscriber's terminal page). */}
        <section className="mt-6">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="mb-1 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.2em] text-amber-400">
                <Play className="size-3.5" /> Watch · 40 seconds
              </p>
              <h2 className="text-2xl font-extrabold tracking-tight">
                How to subscribe &amp; gain access
              </h2>
              <p className="mt-1.5 max-w-xl text-sm leading-6 text-muted-foreground">
                A quick walkthrough of the subscription window, the unique pass
                code, and how to unlock the landing page.
              </p>
            </div>
          </div>
          <HowToVideo />
        </section>
      </main>

      {/* Footer */}
      <footer className="relative z-10 border-t border-border/50">
        <div className="mx-auto max-w-6xl px-5 py-4 text-center text-xs text-muted-foreground">
          BINARY AI · Gold OTC binary terminal — operator & subscriber access
          gate
        </div>
        <div className="py-4 px-6 text-xs text-center text-muted-foreground bg-muted border-t rounded-b-lg">
          Secured by{" "}
          <span className="font-semibold tracking-wide text-emerald-400/90">
            VPS
          </span>
        </div>
        <PoweredByShcs />
      </footer>

      {/* Subscribe popup (from the thumbnail) */}
      <Dialog open={subscribeOpen} onOpenChange={closeSubscribe}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
          {subResult ? (
            <>
              <DialogHeader>
                <div
                  className={
                    subResult.flow === "request"
                      ? "mx-auto mb-2 flex size-14 items-center justify-center rounded-full bg-cyan-500/15 shadow-[0_0_28px_rgba(34,211,238,0.4)] ring-1 ring-cyan-400/50"
                      : "mx-auto mb-2 flex size-12 items-center justify-center rounded-full bg-emerald-500/15"
                  }
                >
                  {subResult.flow === "request" ? (
                    <CheckCircle2 className="size-8 text-cyan-100" />
                  ) : subResult.flow === "send" ? (
                    <FileUp className="size-7 text-emerald-400" />
                  ) : (
                    <Mail className="size-7 text-emerald-400" />
                  )}
                </div>
                <DialogTitle className="text-center text-xl">
                  {subResult.flow === "request"
                    ? "Subscription received!"
                    : subResult.flow === "send"
                      ? "Payment receipt received!"
                      : "Message sent to the terminal operator"}
                </DialogTitle>
                <DialogDescription className="text-center">
                  {subResult.flow === "request" && (
                    <>
                      Your request was delivered to the terminal operator&apos;s
                      email. Your unique pass code is kept hidden and secured
                      cryptographically — it is only revealed once your payment
                      is confirmed in the backend or delivered by the terminal
                      operator. Use it within{" "}
                      <span className="font-semibold text-foreground">
                        72 hours
                      </span>
                      .
                    </>
                  )}
                  {subResult.flow === "send" && (
                    <>
                      Your payment confirmation was delivered to the terminal
                      operator and stored in the backend. Your unique pass code
                      is only issued after the operator{" "}
                      <span className="font-semibold text-foreground">
                        confirms your payment
                      </span>{" "}
                      — it will then be emailed directly to your address.
                    </>
                  )}
                  {subResult.flow === "other" && (
                    <>
                      Your message was delivered to the terminal operator&apos;s
                      email. No pass code is generated for this request.
                    </>
                  )}
                </DialogDescription>
              </DialogHeader>
              {subResult.flow === "request" && (
                <div className="px-6 pb-2 text-center">
                  {/* The code is NEVER displayed — masked, non-selectable and
                      non-copyable. It is only delivered to the terminal
                      operator's email and revealed to the subscriber after the
                      operator confirms payment in the backend. */}
                  <div
                    aria-label="Pass code hidden until payment is confirmed"
                    className="mx-auto flex max-w-[220px] select-none items-center justify-center rounded-md border border-border bg-muted/50 px-3 py-2.5 font-mono text-2xl font-extrabold tracking-[0.35em] text-muted-foreground"
                  >
                    ••••••
                  </div>
                  <p className="mt-3 text-xs leading-5 text-muted-foreground">
                    Use this email + pass code in the{" "}
                    <span className="font-semibold text-foreground">
                      Subscriber dashboard
                    </span>{" "}
                    to unlock the landing page — and sign up on the auth page
                    with the{" "}
                    <span className="font-semibold text-foreground">
                      same email
                    </span>
                    . The code expires after 72 hours; the terminal operator
                    can issue a fresh one at any time. Your pass code is hidden
                    here and cannot be copied — it is only delivered to the
                    terminal operator&apos;s email and revealed after your
                    payment is confirmed in the backend.
                  </p>
                </div>
              )}
              {subResult.flow === "send" && (
                <div className="px-6 pb-2 text-center text-xs leading-5 text-muted-foreground">
                  <p>
                    Once the terminal operator confirms the payment in the
                    backend, the trigger sends your unique pass code directly
                    to{" "}
                    <span className="font-semibold text-foreground">
                      {subForm.email}
                    </span>
                    . Unlock the landing page with that email + pass code.
                  </p>
                </div>
              )}
              <DialogFooter className="sm:justify-center">
                <Button
                  onClick={closeSubscribe}
                  className="bg-amber-400 px-8 text-zinc-950 hover:bg-amber-300"
                >
                  Got it
                </Button>
              </DialogFooter>
            </>
          ) : (
            <form onSubmit={handleSubscribeSubmit}>
              <DialogHeader>
                <DialogTitle className="text-center text-xl">
                  Subscribe to the BINARY AI terminal
                </DialogTitle>
                <DialogDescription className="text-center">
                  Fill in your details below and pick a subject. &quot;Request
                  a passcode&quot; issues your unique code (kept hidden and
                  cryptographically secured — revealed only after your payment
                  is confirmed in the backend or by the terminal operator);
                  &quot;Send a passcode&quot; requires a payment-confirmation
                  upload and only issues the code after the operator confirms
                  it in the backend; &quot;Other issues&quot; just sends your
                  message to the terminal operator.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3 px-6 pb-2">
                <div className="space-y-1.5">
                  <Label htmlFor="sub-fullName">Full name</Label>
                  <div className="relative">
                    <UserRound className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="sub-fullName"
                      placeholder="Your full name"
                      className="pl-9"
                      value={subForm.fullName}
                      onChange={(e) =>
                        setSubForm({ ...subForm, fullName: e.target.value })
                      }
                      required
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sub-email-form">Email address</Label>
                  <div className="relative">
                    <AtSign className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="sub-email-form"
                      type="email"
                      placeholder="name@example.com"
                      className="pl-9"
                      value={subForm.email}
                      onChange={(e) =>
                        setSubForm({ ...subForm, email: e.target.value })
                      }
                      autoComplete="email"
                      required
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sub-location">Location</Label>
                  <div className="relative">
                    <MapPin className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="sub-location"
                      placeholder="City / country"
                      className="pl-9 pr-24"
                      value={subForm.location}
                      onChange={(e) =>
                        setSubForm({ ...subForm, location: e.target.value })
                      }
                      required
                    />
                    {/* Auto-detect helper — geolocation + free reverse geocode. */}
                    <button
                      type="button"
                      onClick={handleDetectLocation}
                      disabled={locating}
                      className="absolute right-2 top-1.5 flex items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-2 py-1 text-[10px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {locating ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <LocateFixed className="size-3" />
                      )}
                      {locating ? "Detecting…" : "Auto-detect"}
                    </button>
                  </div>
                  {locError && (
                    <p className="text-[11px] text-red-400">{locError}</p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sub-subject">Subject line</Label>
                  <div className="relative">
                    <MessageSquareText className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <select
                      id="sub-subject"
                      data-testid="sub-subject"
                      className="h-10 w-full appearance-none rounded-md border border-input bg-background pl-9 pr-9 text-sm text-foreground shadow-sm outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring"
                      value={subForm.subject}
                      onChange={(e) =>
                        setSubForm({ ...subForm, subject: e.target.value })
                      }
                      required
                    >
                      <option value="" disabled>
                        Select a subject
                      </option>
                      <option value="Request a passcode">
                        Request a passcode
                      </option>
                      <option value="Send a passcode">Send a passcode</option>
                      <option value="Other issues">Other issues</option>
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-muted-foreground" />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sub-message">Message</Label>
                  <Textarea
                    id="sub-message"
                    placeholder="Tell us about your subscription interest…"
                    className="min-h-20"
                    value={subForm.message}
                    onChange={(e) =>
                      setSubForm({ ...subForm, message: e.target.value })
                    }
                    required
                  />
                </div>
                {subFormError && (
                  <p className="text-sm text-red-500">{subFormError}</p>
                )}
              </div>
              <DialogFooter className="gap-2 pt-1 sm:justify-between">
                <Button
                  type="button"
                  variant="outline"
                  onClick={closeSubscribe}
                  disabled={subFormLoading}
                  data-testid="subscribe-close"
                >
                  Close
                </Button>
                <div className="flex items-center gap-2">
                  {/* Payment-confirmation upload — sits between Close and Submit. */}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".png,.jpg,.jpeg,.pdf,image/png,image/jpeg,application/pdf"
                    className="hidden"
                    onChange={handleFileChange}
                    data-testid="subscribe-file"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={subFormLoading}
                    aria-label="Upload payment confirmation"
                    title="Upload a payment-confirmation file (PNG / JPG / PDF)"
                    className={subAttachment ? "border-emerald-500/60 text-emerald-400" : undefined}
                  >
                    {subAttachment ? (
                      <Paperclip className="h-4 w-4" />
                    ) : (
                      <Upload className="h-4 w-4" />
                    )}
                  </Button>
                  <Button
                    type="submit"
                    disabled={
                      subFormLoading ||
                      !subForm.fullName.trim() ||
                      !subForm.email.trim() ||
                      !subForm.location.trim() ||
                      !subForm.subject.trim() ||
                      !subForm.message.trim() ||
                      (subForm.subject === "Send a passcode" &&
                        subAttachment === null) ||
                      // The payment path requires an ALREADY-REGISTERED email.
                      (subForm.subject === "Send a passcode" &&
                        subRegistered?.subscribed !== true)
                    }
                  >
                    {subFormLoading ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <Check className="mr-2 h-4 w-4" />
                    )}
                    Submit
                  </Button>
                </div>
              </DialogFooter>
              {subAttachment && (
                <p className="flex items-center justify-center gap-1.5 px-6 pt-2 text-[11px] text-muted-foreground">
                  <Paperclip className="size-3 text-emerald-400" />
                  {subAttachment.file.name} ·{" "}
                  {(subAttachment.file.size / 1024).toFixed(0)} KB
                  <button
                    type="button"
                    onClick={() => setSubAttachment(null)}
                    aria-label="Remove file"
                    className="text-red-400 transition-colors hover:text-red-300"
                  >
                    <X className="size-3.5" />
                  </button>
                </p>
              )}
              {subForm.subject === "Send a passcode" && !subAttachment && (
                <p className="px-6 pt-2 text-center text-[11px] text-amber-400">
                  Upload a payment-confirmation file (PNG / JPG / PDF) — the
                  Submit button stays disabled until it is attached.
                </p>
              )}
              {subForm.subject === "Send a passcode" &&
                sendFlowEmail &&
                subRegistered &&
                !subRegistered.subscribed && (
                  <p className="px-6 pt-2 text-center text-[11px] text-rose-400">
                    This email is not registered yet — subscribe with
                    &quot;Request a passcode&quot; first, or pick
                    &quot;Other issues&quot; for a general message to the
                    terminal operator.
                  </p>
                )}
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Forgot-passphrase popup — multi-step dialog */}
      <Dialog open={forgotPassOpen} onOpenChange={setForgotPassOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="size-5 text-amber-400" />
              Forgot passphrase
            </DialogTitle>
            <DialogDescription>
              A dynamic pass code will be emailed to the stored operator email
              addresses. Enter it below to reveal or change the passphrase.
            </DialogDescription>
          </DialogHeader>

          {/* Step 1 — request code */}
          {!codeVerified && (
            <div className="space-y-3">
              <Button
                type="button"
                variant="outline"
                className="w-full"
                onClick={handleRequestCode}
                disabled={codeSending}
              >
                {codeSending ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Mail className="mr-1.5 h-3.5 w-3.5" />
                )}
                Email me a pass code
              </Button>
              {codeStatus && (
                <p className="text-xs leading-5 text-emerald-400">
                  <CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />
                  {codeStatus}
                </p>
              )}
              <Input
                placeholder="6-digit pass code"
                inputMode="numeric"
                maxLength={6}
                value={opCode}
                onChange={(e) => setOpCode(e.target.value)}
                disabled={opCodeBusy}
              />
              <Button
                type="button"
                className="w-full"
                onClick={async () => {
                  if (!opCode.trim()) return;
                  setOpCodeBusy(true);
                  setOpCodeError(null);
                  try {
                    // Verify the code is valid (by attempting reveal with it)
                    const res = await revealOperatorPassphrase({ code: opCode.trim() });
                    // Code is valid — store passphrase temporarily, mark verified
                    setCodeVerified(true);
                    setOpCodeError(null);
                    // We use the revealed passphrase only for internal verification
                    void res;
                  } catch (error) {
                    setOpCodeError(
                      error instanceof Error ? error.message : "Invalid or expired pass code.",
                    );
                  } finally {
                    setOpCodeBusy(false);
                  }
                }}
                disabled={opCodeBusy || opCode.trim().length === 0}
              >
                {opCodeBusy ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Check className="mr-2 h-4 w-4" />
                )}
                Verify code
              </Button>
              {opCodeError && (
                <p className="text-xs text-red-500">{opCodeError}</p>
              )}
            </div>
          )}

          {/* Step 2 — code verified, reveal/change clickable but need second passphrase */}
          {codeVerified && !secondPassVerified && (
            <div className="space-y-3">
              <div className="rounded-lg border border-amber-400/30 bg-amber-400/5 p-3">
                <p className="text-[11px] leading-5 text-amber-300">
                  <CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />
                  Code verified! Now verify the second default passphrase to
                  activate reveal or change.
                </p>
              </div>
              <div className="space-y-2">
                <Label className="text-[10px] uppercase tracking-wider text-muted-foreground">
                  Second passphrase (stored in backend)
                </Label>
                <div className="relative">
                  <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    type="password"
                    placeholder="Enter the second default passphrase"
                    className="pl-9"
                    value={secondPassInput}
                    onChange={(e) => setSecondPassInput(e.target.value)}
                    disabled={secondPassBusy}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setPendingAction("reveal");
                    void handleVerifySecondPass("reveal");
                  }}
                  disabled={secondPassBusy || !secondPassInput.trim()}
                >
                  {secondPassBusy && pendingAction === "reveal" ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Eye className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Reveal passphrase
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setPendingAction("change");
                    void handleVerifySecondPass("change");
                  }}
                  disabled={secondPassBusy || !secondPassInput.trim()}
                >
                  {secondPassBusy && pendingAction === "change" ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Change passphrase
                </Button>
              </div>
              {secondPassError && (
                <p className="text-xs text-red-500">{secondPassError}</p>
              )}
            </div>
          )}

          {/* Step 3a — revealed passphrase */}
          {secondPassVerified && revealed && !changeMode && (
            <div className="space-y-3">
              <div className="rounded-lg border border-emerald-400/30 bg-emerald-400/5 p-3">
                <p className="text-[11px] leading-5 text-emerald-300">
                  <CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />
                  Passphrase revealed successfully.
                </p>
              </div>
              <div className="space-y-1">
                <Label className="text-[10px] uppercase tracking-wider text-muted-foreground">
                  Current passphrase
                </Label>
                <Input
                  readOnly
                  value={revealed}
                  className="font-mono text-xs"
                  onFocus={(e) => e.currentTarget.select()}
                />
              </div>
            </div>
          )}

          {/* Step 3b — change passphrase form */}
          {secondPassVerified && changeMode && (
            <div className="space-y-3">
              <div className="rounded-lg border border-emerald-400/30 bg-emerald-400/5 p-3">
                <p className="text-[11px] leading-5 text-emerald-300">
                  <CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />
                  Second passphrase verified. You may now change the passphrase.
                </p>
              </div>
              <div className="space-y-2">
                <Input
                  type="password"
                  placeholder="New passphrase (min 8 chars)"
                  value={newOpPass}
                  onChange={(e) => setNewOpPass(e.target.value)}
                />
                <Input
                  type="password"
                  placeholder="Confirm new passphrase"
                  value={confirmOpPass}
                  onChange={(e) => setConfirmOpPass(e.target.value)}
                />
                <Button
                  type="button"
                  size="sm"
                  className="w-full"
                  onClick={handleChangePassphrase}
                  disabled={opCodeBusy}
                >
                  {opCodeBusy ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Save new passphrase
                </Button>
              </div>
              {opCodeError && (
                <p className="text-xs text-red-500">{opCodeError}</p>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

    </div>
  );
}

/**
 * The uploaded thumbnail, recreated: white left panel with the ONLINE /
 * BINARY / TRADING wordmark + a black SUBSCRIBE NOW pill, and a dark
 * purple + orange geometric right panel with the pointing figure. The
 * SUBSCRIBE NOW button is live — it opens the subscription popup.
 */
function Thumbnail({ onSubscribe }: { onSubscribe: () => void }) {
  return (
    <div
      data-testid="gate-thumbnail"
      className="group relative aspect-[16/10] w-full overflow-hidden rounded-2xl border border-border/60 shadow-2xl shadow-black/40 transition-shadow hover:shadow-amber-500/10"
    >
      <div className="flex h-full w-full">
        {/* Left — white artwork panel */}
        <div className="relative flex-1 bg-white p-4 sm:p-6">
          {/* dot pattern (top centre) */}
          <div className="absolute left-1/2 top-3 grid -translate-x-1/2 grid-cols-5 gap-1">
            {Array.from({ length: 10 }).map((_, i) => (
              <span
                key={i}
                className="size-1.5 rounded-[2px] bg-neutral-900/70"
              />
            ))}
          </div>
          {/* SUBSCRIBE NOW pill — live button */}
          <button
            type="button"
            onClick={onSubscribe}
            aria-label="Open subscribe form"
            className="absolute left-4 top-3 flex items-center gap-2 rounded-full bg-neutral-950 px-3.5 py-1.5 text-[10px] font-extrabold uppercase tracking-wide text-white shadow-lg transition-transform hover:scale-105 active:scale-95 sm:left-5 sm:top-4 sm:text-xs"
          >
            <span className="grid size-4 place-items-center rounded-full bg-red-600">
              <Play className="size-2.5 fill-white text-white" />
            </span>
            SUBSCRIBE NOW
          </button>
          {/* wordmark */}
          <div className="flex h-full flex-col justify-center pl-0.5 pt-8">
            <span className="text-2xl font-black leading-none tracking-tight text-sky-500 sm:text-4xl">
              ONLINE
            </span>
            <span className="text-2xl font-black leading-none tracking-tight text-rose-600 sm:text-4xl">
              BINARY
            </span>
            <span className="text-2xl font-black leading-none tracking-tight text-indigo-600 sm:text-4xl">
              TRADING
            </span>
            <span className="mt-2.5 text-[8px] font-bold uppercase tracking-[0.22em] text-neutral-500 sm:text-[10px]">
              Gold OTC · Multi-agent AI
            </span>
          </div>
        </div>

        {/* Right — dark purple + orange geometric panel with the figure */}
        <div className="relative flex-1 overflow-hidden bg-[#2e1065]">
          <div className="absolute inset-0">
            <div className="absolute -right-8 -top-8 size-32 rotate-12 rounded-[1.5rem] bg-[#7c3aed] opacity-80 sm:size-44" />
            <div className="absolute right-10 top-16 size-20 rotate-45 rounded-lg bg-[#9a3412] opacity-90 sm:right-16 sm:top-24 sm:size-24" />
            <div className="absolute -bottom-10 right-0 size-40 rounded-[2rem] bg-[#5b21b6] sm:size-52" />
            <div className="absolute bottom-12 right-8 size-14 rotate-12 rounded-md bg-[#ea580c] sm:right-14" />
          </div>
          {/* pointing figure silhouette */}
          <svg
            viewBox="0 0 220 280"
            className="absolute bottom-0 right-3 h-[88%] w-auto text-neutral-900 drop-shadow-2xl sm:right-6"
            aria-hidden="true"
          >
            <g fill="currentColor">
              <circle cx="126" cy="44" r="26" />
              <path d="M96 84 C96 62 156 62 156 84 L168 196 C168 208 154 218 142 218 L108 218 C96 218 82 208 82 196 Z" />
              <path d="M102 116 L40 98 C34 96 30 102 33 107 L38 119 C41 124 46 126 51 124 L96 130 Z" />
              <circle cx="35" cy="103" r="8" />
              <path d="M148 112 L190 158 C194 163 200 159 199 153 L193 142 L166 108 Z" />
              <rect x="100" y="218" width="18" height="46" rx="9" />
              <rect x="130" y="218" width="18" height="46" rx="9" />
            </g>
          </svg>
        </div>
      </div>
    </div>
  );
}
