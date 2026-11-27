import { api } from "@/convex/_generated/api";
import { useAction, useMutation } from "convex/react";
import { useState } from "react";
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
import { Label } from "@/components/ui/label";
import { GuestCodeDialog } from "@/components/GuestCodeDialog";
import {
  Apple,
  Check,
  CheckCircle2,
  Download,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  Monitor,
  ShieldCheck,
  Terminal,
  UserRound,
} from "lucide-react";
import { cn } from "@/lib/utils";

type Os = "linux" | "macos" | "windows";

const OS_OPTIONS: Array<{ id: Os; label: string; icon: React.ReactNode }> = [
  { id: "linux", label: "Linux", icon: <Terminal className="size-4" /> },
  { id: "macos", label: "macOS", icon: <Apple className="size-4" /> },
  { id: "windows", label: "Windows", icon: <Monitor className="size-4" /> },
];

type Issued = {
  filename: string;
  downloadUrl: string;
  emailRegistered: boolean;
  guest: boolean;
} | null;

/**
 * The terminal operator's DESKTOP APPS window (landing page footer). Two
 * fields — exactly as specified:
 *
 *   1. Enter ANY email address freely — NO activation password. The backend
 *      registers that email as a sign-up account for the auth page (the same
 *      email can then be used to sign up on the operator's auth page) and
 *      generates a NO-password launcher that opens the app directly.
 *   2. Continue as guest — NO email, NO activation password. A guest launcher
 *      bound to no email.
 *
 * Subscribers never see this window — the landing page sends subscribers to
 * the subscriber-only /download page instead.
 */
export function OperatorDesktopDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const operatorRequest = useAction(api.downloads.operatorRequest);
  const verifyGuestPassphrase = useMutation(
    api.operator.verifyGuestAccessPassphrase,
  );
  const [os, setOs] = useState<Os>("windows");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<"email" | "guest" | "passphrase" | null>(null);
  const [issued, setIssued] = useState<Issued>(null);
  // Passphrase field — the operator must enter the hidden guest passphrase
  // before the "Continue as guest" button becomes clickable.
  const [passphrase, setPassphrase] = useState("");
  const [passphraseOk, setPassphraseOk] = useState(false);
  const [passphraseError, setPassphraseError] = useState<string | null>(null);
  // "Continue as guest" opens the FRESH-code popup FIRST — only a verified
  // code (emailed to the operator per click) allows the guest launcher to be
  // issued below.
  const [guestCodeOpen, setGuestCodeOpen] = useState(false);

  const handleVerifyPassphrase = async () => {
    if (!passphrase.trim() || busy) return;
    setBusy("passphrase");
    setPassphraseError(null);
    try {
      const res = await verifyGuestPassphrase({
        passphrase: passphrase.trim(),
      });
      setPassphraseOk(res.ok);
      if (!res.ok) {
        setPassphraseError("Invalid passphrase.");
      }
    } catch {
      setPassphraseError("Verification failed.");
    } finally {
      setBusy(null);
    }
  };

  const close = () => {
    onOpenChange(false);
    // Reset passphrase state so re-opening requires re-verification.
    setPassphrase("");
    setPassphraseOk(false);
    setPassphraseError(null);
  };

  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const handleEmailDownload = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!emailOk || busy) return;
    setBusy("email");
    try {
      const res = await operatorRequest({
        os,
        email: email.trim(),
        appUrl:
          typeof window !== "undefined" ? window.location.origin : "",
        guest: false,
      });
      if (res?.ok && res.downloadUrl) {
        setIssued({
          filename: res.filename,
          downloadUrl: res.downloadUrl,
          emailRegistered: res.emailRegistered,
          guest: false,
        });
        toast.success(
          `${os.toUpperCase()} launcher ready — no activation password needed.`,
        );
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Download request failed.");
    } finally {
      setBusy(null);
    }
  };

  /** Field 2 — Continue as guest. The FRESH-code popup must be verified
   *  first (the code is emailed to the operator on every click); only then is
   *  the guest launcher issued and the clickable download shown. */
  const handleGuest = async () => {
    if (busy) return;
    setBusy("guest");
    try {
      const res = await operatorRequest({
        os,
        email: undefined,
        appUrl:
          typeof window !== "undefined" ? window.location.origin : "",
        guest: true,
      });
      if (res?.ok && res.downloadUrl) {
        setIssued({
          filename: res.filename,
          downloadUrl: res.downloadUrl,
          emailRegistered: false,
          guest: true,
        });
        toast.success(
          `${os.toUpperCase()} guest launcher ready — no email, no activation password.`,
        );
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Download request failed.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="mx-auto mb-1 flex size-11 items-center justify-center rounded-xl bg-gradient-to-br from-amber-300 to-amber-500 text-[#1a1405] shadow-lg shadow-amber-500/20">
            <Download className="size-5" />
          </div>
          <DialogTitle className="text-center text-xl">
            Desktop apps — operator
          </DialogTitle>
          <DialogDescription className="text-center">
            Pick your operating system, then choose one of the two fields
            below. <b>No activation password</b> is ever needed in this
            window — the launcher opens the app directly, exactly like the
            browser version: Landing page → Sign-in → Terminal.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-1 pb-1">
          {/* OS picker */}
          <div className="space-y-1.5">
            <Label className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Operating system
            </Label>
            <div className="grid grid-cols-3 gap-1.5">
              {OS_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setOs(opt.id)}
                  disabled={busy !== null}
                  className={cn(
                    "flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-xs font-bold transition-colors disabled:opacity-50",
                    os === opt.id
                      ? "border-amber-400/50 bg-amber-400/10 text-amber-300"
                      : "border-border bg-background text-muted-foreground hover:text-foreground",
                  )}
                >
                  {opt.icon} {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Field 1 — any email address freely, no activation password */}
          <form onSubmit={handleEmailDownload} className="space-y-1.5">
            <Label
              htmlFor="op-dl-email"
              className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground"
            >
              <Mail className="size-3 text-amber-400" /> Field 1 · Any email
              address — freely, no activation password
            </Label>
            <div className="flex items-center gap-2">
              <Input
                id="op-dl-email"
                type="email"
                placeholder="name@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={busy !== null}
                autoComplete="email"
                className="bg-background"
              />
              <Button
                type="submit"
                className="shrink-0 rounded-lg"
                disabled={busy !== null || !emailOk}
              >
                {busy === "email" ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Download className="size-4" />
                )}
                <span className="ml-1.5 hidden sm:inline">
                  Download {os === "windows" ? "for Windows" : `for ${os === "macos" ? "macOS" : "Linux"}`}
                </span>
              </Button>
            </div>
            <p className="text-[10px] leading-4 text-muted-foreground">
              The email is registered in the backend so it can also be used for
              sign-up on the auth page — then it appears in the operator
              console's Sign-up emails (block / unblock / delete / change /
              update).
            </p>
          </form>

          {/* Divider */}
          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <span className="w-full border-t" />
            </div>
            <div className="relative flex justify-center">
              <span className="bg-background px-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                or
              </span>
            </div>
          </div>

          {/* Field 2 — Continue as guest, gated by passphrase */}
          <div className="space-y-1.5">
            <Label className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground">
              <UserRound className="size-3 text-amber-400" /> Field 2 · Continue
              as guest — no activation password
            </Label>
            {/* Passphrase field — hidden from the frontend, verified in the backend */}
            {!passphraseOk && (
              <div className="space-y-1.5">
                <Label
                  htmlFor="op-guest-passphrase"
                  className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground"
                >
                  <KeyRound className="size-3 text-amber-400" /> Enter guest
                  passphrase to unlock
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="op-guest-passphrase"
                    type="password"
                    placeholder="Enter passphrase…"
                    value={passphrase}
                    onChange={(e) => {
                      setPassphrase(e.target.value);
                      setPassphraseError(null);
                    }}
                    disabled={busy !== null}
                    className="bg-background"
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && passphrase.trim()) {
                        void handleVerifyPassphrase();
                      }
                    }}
                  />
                  <Button
                    type="button"
                    className="shrink-0 rounded-lg"
                    disabled={busy !== null || !passphrase.trim()}
                    onClick={() => void handleVerifyPassphrase()}
                  >
                    {busy === "passphrase" ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Lock className="size-4" />
                    )}
                    Verify
                  </Button>
                </div>
                {passphraseError && (
                  <p className="text-[10px] text-rose-400">
                    {passphraseError}
                  </p>
                )}
              </div>
            )}
            {passphraseOk && (
              <p className="flex items-center gap-1 text-[10px] text-emerald-400">
                <CheckCircle2 className="size-3" /> Passphrase verified —
                button unlocked.
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              className="w-full rounded-lg"
              disabled={busy !== null || !passphraseOk}
              onClick={() => setGuestCodeOpen(true)}
            >
              {busy === "guest" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <UserRound className="size-4" />
              )}
              Continue as guest
            </Button>
            <p className="text-[10px] leading-4 text-muted-foreground">
              Enter the hidden passphrase above to unlock this button. Then the
              code popup must be verified, and the guest launcher (bound to no
              email, no activation password) is issued below.
            </p>
          </div>

          {/* Issued launcher */}
          {issued && (
            <div className="space-y-2 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-2.5">
              <p className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-300">
                <CheckCircle2 className="size-3.5" /> {issued.filename} ready
              </p>
              <p className="text-[10px] leading-4 text-muted-foreground">
                {issued.guest ? (
                  <>Guest launcher — no email bound, no activation password.</>
                ) : issued.emailRegistered ? (
                  <>
                    <Check className="mr-1 inline size-3 text-emerald-400" />
                    The email was registered for sign-up on the auth page —
                    use it there to sign up with your preferred password.
                  </>
                ) : (
                  <>The email was already registered — sign in with it on the auth page.</>
                )}
              </p>
              <Button asChild size="sm" className="w-full rounded-lg">
                <a href={issued.downloadUrl} download={issued.filename}>
                  <Download className="size-4" /> Save {issued.filename}
                </a>
              </Button>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2">
          <p className="mr-auto flex items-center gap-1 text-[10px] leading-4 text-muted-foreground">
            <ShieldCheck className="size-3 text-emerald-400" />
            Generated per request · stored in the backend · visible in Desktop
            downloads
          </p>
          <Button type="button" variant="outline" onClick={close}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>

      {/* The fresh-code popup gates the guest flow — verify first, then the
          guest launcher is issued (clickable download buttons appear). */}
      <GuestCodeDialog
        open={guestCodeOpen}
        onOpenChange={setGuestCodeOpen}
        onVerified={handleGuest}
        contextLabel="download a guest desktop app"
      />
    </Dialog>
  );
}
