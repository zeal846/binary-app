import { api } from "@/convex/_generated/api";
import { useAction, useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Send,
  ShieldCheck,
} from "lucide-react";

/**
 * Reusable guest-code popup — shown BEFORE any "Continue as guest" access.
 *
 * The operator enters the hidden passphrase first (on the auth page), then
 * this popup opens displaying the CURRENT REUSABLE one-time code. The operator
 * types the displayed code into the input field and submits to verify.
 *
 * Optional: a "Send to email/WhatsApp" button pushes the same reusable code
 * to the operator's default delivery channels.
 *
 * The code is persistent (no TTL) — it survives until the operator changes it
 * from the terminal console or triggers "Forgot code" (which generates a new
 * one and sends a reset link).
 */
export function GuestCodeDialog({
  open,
  onOpenChange,
  onVerified,
  contextLabel = "continue as guest",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onVerified: () => void | Promise<void>;
  contextLabel?: string;
}) {
  const revealCode = useAction(api.operator.revealGuestPasscode);
  const verifyCode = useMutation(api.operator.verifyGuestAccessPasscode);
  const sendCodeAction = useAction(api.operator.requestOperatorGuestCode);

  const [displayedCode, setDisplayedCode] = useState("");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(true);
  const [sentEmail, setSentEmail] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);
  const fetchedRef = useRef(false);

  // On open: reveal the current reusable code (or generate the first one).
  useEffect(() => {
    if (!open) return;
    if (fetchedRef.current) return;
    fetchedRef.current = true;
    setLoading(true);
    setError(null);
    setCode("");
    setShowCode(true);
    setSentEmail(false);
    void revealCode()
      .then((res) => {
        setDisplayedCode(res.code);
      })
      .catch((e) => {
        setError(
          e instanceof Error ? e.message : "Failed to load the passcode.",
        );
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const close = () => {
    onOpenChange(false);
    setDisplayedCode("");
    setCode("");
    setError(null);
    fetchedRef.current = false;
  };

  const handleVerify = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (code.trim().length < 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await verifyCode({ code: code.trim() });
      if (!res.ok) {
        setError("The code you entered is incorrect. Check and try again.");
        return;
      }
      close();
      await onVerified();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Verification failed. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSendEmail = async () => {
    setSendingEmail(true);
    try {
      await sendCodeAction();
      setSentEmail(true);
      toast.success(
        "The reusable code was sent to your email addresses and WhatsApp.",
      );
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Failed to send the code.",
      );
    } finally {
      setSendingEmail(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <div className="mx-auto mb-1 flex size-11 items-center justify-center rounded-xl bg-gradient-to-br from-amber-300 to-amber-500 text-[#2a1f00] shadow-lg shadow-amber-500/20">
            <ShieldCheck className="size-5" />
          </div>
          <DialogTitle className="text-center text-lg">
            Enter your reusable passcode
          </DialogTitle>
          <DialogDescription className="text-center">
            {loading ? (
              "Loading your passcode…"
            ) : (
              <>
                Your reusable one-time code is shown below. Type it into the
                field and submit to{" "}
                <b className="text-foreground">{contextLabel}</b>.
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        {/* Display the reusable code */}
        {!loading && displayedCode && (
          <div className="mx-1 rounded-lg border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-center">
            <p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-amber-400/80">
              Your reusable code
            </p>
            <div className="flex items-center justify-center gap-2">
              <p className="font-mono text-2xl font-extrabold tracking-[0.35em] text-foreground">
                {showCode
                  ? displayedCode
                  : "•".repeat(displayedCode.length)}
              </p>
              <button
                type="button"
                onClick={() => setShowCode(!showCode)}
                className="rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
                title={showCode ? "Hide code" : "Show code"}
              >
                {showCode ? (
                  <EyeOff className="size-4" />
                ) : (
                  <Eye className="size-4" />
                )}
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleVerify} className="space-y-3 px-1 pb-1">
          <div className="relative">
            <KeyRound className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Type the code above"
              inputMode="numeric"
              maxLength={6}
              className="pl-9 font-mono tracking-[0.3em]"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              disabled={busy || loading}
              autoFocus={!loading && !!displayedCode}
            />
          </div>
          {error && <p className="text-sm text-red-500">{error}</p>}
          <Button
            type="submit"
            className="w-full"
            disabled={busy || loading || code.trim().length < 6}
          >
            {busy ? (
              <Loader2 className="mr-2 size-4 animate-spin" />
            ) : (
              <CheckCircle2 className="mr-2 size-4" />
            )}
            Verify &amp; continue
          </Button>
          <button
            type="button"
            onClick={() => void handleSendEmail()}
            disabled={sendingEmail || loading}
            className="mx-auto flex items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline disabled:opacity-50"
          >
            {sendingEmail ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Send className="size-3" />
            )}
            Send code to email &amp; WhatsApp
          </button>
          {sentEmail && (
            <p className="text-center text-[10px] text-emerald-400">
              ✓ Code sent — check your operator email addresses and WhatsApp.
            </p>
          )}
        </form>

        <DialogFooter className="gap-2">
          <Button type="button" variant="ghost" onClick={close}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Helper used by callers — fire-and-forget toast on send errors. */
export async function requestGuestCodeToast(
  requestCode: () => Promise<{ sent: boolean }>,
) {
  try {
    await requestCode();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : "Failed to send the code.");
  }
}
