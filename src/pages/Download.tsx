import { BrandLogo } from "@/components/BrandLogo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { WhatsAppChannelButton } from "@/components/WhatsAppChannelButton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api } from "@/convex/_generated/api";
import { useAction, useQuery } from "convex/react";
import { motion } from "framer-motion";
import {
  Apple,
  ArrowLeft,
  Check,
  Download as DownloadIcon,
  KeyRound,
  Laptop,
  Lock,
  Mail,
  Monitor,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";

type Os = "linux" | "macos" | "windows";

const OS_OPTIONS: Array<{
  id: Os;
  label: string;
  filename: string;
  icon: React.ReactNode;
  blurb: string;
}> = [
  {
    id: "linux",
    label: "Linux",
    filename: "binary-ai.sh",
    icon: <Terminal className="size-5" />,
    blurb: "Run with bash — curl is the only requirement.",
  },
  {
    id: "macos",
    label: "macOS",
    filename: "binary-ai.command",
    icon: <Apple className="size-5" />,
    blurb: "Double-click to run, or chmod +x from a terminal.",
  },
  {
    id: "windows",
    label: "Windows",
    filename: "binary-ai.ps1",
    icon: <Monitor className="size-5" />,
    blurb:
      "Runs in PowerShell — right-click → Run with PowerShell, or `powershell -ExecutionPolicy Bypass -File binary-ai.ps1`.",
  },
];

export default function Download() {
  const requestDownload = useAction(api.downloads.request);
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState<Os | null>(null);

  // The backend only recognizes subscriber emails stored from the access-gate
  // subscribe flow for desktop downloads — validate live before allowing a
  // request, exactly like the subscription popup checks registrations.
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const subRegistered = useQuery(
    api.subscriptions.getSubscriber,
    emailOk ? { email: email.trim() } : "skip",
  );
  const recognized = emailOk && subRegistered?.subscribed === true;
  const blockedSub = emailOk && subRegistered?.status === "blocked";
  const [issued, setIssued] = useState<
    Record<Os, { downloadUrl: string; filename: string } | null>
  >({
    linux: null,
    macos: null,
    windows: null,
  });

  const handleRequest = async (os: Os) => {
    if (pending) return;
    setPending(os);
    try {
      // The activation service URL is resolved server-side from the real
      // deployment — the page never needs to know or hardcode it.
      const res = await requestDownload({
        os,
        email: email.trim(),
        appUrl: typeof window !== "undefined" ? window.location.origin : "",
      });
      if (res?.ok && res.downloadUrl) {
        setIssued((prev) => ({
          ...prev,
          [os]: { downloadUrl: res.downloadUrl, filename: res.filename },
        }));
        toast.success(
          `${os.toUpperCase()} launcher ready — the activation password has been emailed to your operator.`,
        );
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Download request failed.");
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="min-h-screen overflow-x-clip bg-background text-foreground">
      {/* ambient glow */}
      <div
        className="pointer-events-none fixed inset-0"
        style={{
          background:
            "radial-gradient(600px 300px at 20% -10%, rgba(245,196,81,0.10), transparent 60%), radial-gradient(700px 400px at 85% 10%, rgba(16,185,129,0.07), transparent 60%)",
        }}
      />

      <header className="sticky top-0 z-40 border-b border-border/50 bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-5 py-4">
          <BrandLogo
            tileClassName="size-9"
            iconClassName="size-5"
            withWordmark
            wordmarkClassName="text-base"
          />
          <div className="flex items-center gap-2">
            <WhatsAppChannelButton />
            <Button asChild size="sm" variant="outline" className="rounded-lg">
              <Link to="/landing">
                <ArrowLeft className="size-4" /> Back
              </Link>
            </Button>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-4xl px-5 pb-20 pt-12">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
        >
          <Badge className="mb-4 border-amber-400/30 bg-amber-400/10 px-3 py-1 text-amber-300">
            <DownloadIcon className="size-3" /> DESKTOP APP · LINUX / macOS / WINDOWS
          </Badge>
          <h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
            Download the terminal{" "}
            <span className="bg-gradient-to-r from-gold via-amber-400 to-gold bg-clip-text text-transparent">
              as a desktop app
            </span>
          </h1>
          <p className="mt-4 max-w-2xl text-sm leading-6 text-muted-foreground">
            Pick your operating system. The backend generates a launcher just
            for you with a unique activation password — the password is{" "}
            <span className="font-semibold text-foreground">never shown here</span>{" "}
            and never stored in the repo: it is emailed automatically to the
            terminal operator, kept AES-256-GCM encrypted in the backend, and
            the launcher asks for it once before opening the app.
          </p>
          <p className="mt-2 max-w-2xl text-xs leading-5 text-muted-foreground/80">
            <b className="text-foreground">Subscribers only.</b> The backend
            recognizes exactly one email for desktop downloads — the subscriber
            email stored from the access-gate subscribe flow. Enter that same
            email below; any other email is refused server-side.
          </p>

          {/* Subscriber email — the ONLY email the backend recognizes (it must
              match the subscribers table stored from the access-gate flow) */}
          <div className="mt-6 max-w-md">
            <div className="flex items-center gap-2">
              <Mail className="size-4 shrink-0 text-amber-400/80" />
              <Input
                type="email"
                placeholder="Your subscriber email (from the access gate)"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="bg-background"
                required
                aria-label="Subscriber email"
              />
            </div>
            {emailOk && blockedSub && (
              <p className="mt-1.5 text-[11px] text-rose-400">
                This subscriber email is blocked — contact the terminal operator
                before requesting a desktop app.
              </p>
            )}
            {emailOk && subRegistered && !subRegistered.subscribed && (
              <p className="mt-1.5 text-[11px] text-amber-400">
                This email is not a registered subscriber — the backend only
                recognizes subscriber emails stored from the access-gate
                subscribe flow. Subscribe first with this email.
              </p>
            )}
            {!emailOk && (
              <p className="mt-1.5 text-[11px] text-muted-foreground">
                Required — enter the subscriber email you used on the access gate.
              </p>
            )}
          </div>

          <div className="mt-8 grid gap-4 sm:grid-cols-3">
            {OS_OPTIONS.map((os, i) => (
              <motion.div
                key={os.id}
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, delay: i * 0.07 }}
              >
                <Card className="h-full border-border/70 bg-card/60 transition-all hover:-translate-y-0.5 hover:border-amber-400/30 hover:bg-card">
                  <CardHeader>
                    <div className="mb-2 flex size-10 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
                      {os.icon}
                    </div>
                    <CardTitle className="text-base">{os.label}</CardTitle>
                    <CardDescription className="text-xs">{os.blurb}</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {issued[os.id] ? (
                      <div className="space-y-3">
                        <div className="flex items-center gap-2 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-xs font-bold text-emerald-300">
                          <Check className="size-3.5" /> Launcher ready
                        </div>
                        <Button asChild className="w-full rounded-lg">
                          <a
                            href={issued[os.id]!.downloadUrl}
                            download={issued[os.id]!.filename}
                          >
                            <DownloadIcon className="size-4" /> Save {issued[os.id]!.filename}
                          </a>
                        </Button>
                        <p className="text-[10px] leading-4 text-muted-foreground">
                          Run it and enter the activation password from your
                          operator when prompted.
                        </p>
                      </div>
                    ) : (
                      <Button
                        className="w-full rounded-lg"
                        disabled={pending !== null || !recognized || blockedSub}
                        onClick={() => void handleRequest(os.id)}
                      >
                        {pending === os.id ? (
                          <>
                            <Laptop className="size-4 animate-pulse" /> Generating…
                          </>
                        ) : (
                          <>
                            <DownloadIcon className="size-4" /> Download for {os.label}
                          </>
                        )}
                      </Button>
                    )}
                  </CardContent>
                </Card>
              </motion.div>
            ))}
          </div>

          {/* How activation works */}
          <Card className="mt-8 border-border/70 bg-card/50">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm">
                <KeyRound className="size-4 text-amber-400" /> How activation works
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 text-xs leading-5 text-muted-foreground sm:grid-cols-3">
              <div className="flex gap-2">
                <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-400" />
                <span>
                  <b className="text-foreground">1 · Password is generated per download</b>{" "}
                  — encrypted in the backend, emailed to the operator, never
                  committed anywhere.
                </span>
              </div>
              <div className="flex gap-2">
                <Lock className="mt-0.5 size-4 shrink-0 text-emerald-400" />
                <span>
                  <b className="text-foreground">2 · Launcher activates once</b>{" "}
                  — it posts your operator&apos;s key to the backend, which
                  constant-time matches it and unlocks the app.
                </span>
              </div>
              <div className="flex gap-2">
                <Terminal className="mt-0.5 size-4 shrink-0 text-emerald-400" />
                <span>
                  <b className="text-foreground">3 · 72-hour window, then re-usable</b>{" "}
                  — a password never used within 72 hours auto-expires; once used
                  even once it stays <b>active for re-runs</b>. After activation
                  the app runs exactly like the browser version: Landing page →
                  Sign-in → Terminal.
                </span>
              </div>
            </CardContent>
          </Card>

          <p className="mt-6 text-[10px] leading-4 text-muted-foreground/70">
            The same launcher scripts ship in the public GitHub repository under{" "}
            <code className="rounded bg-card px-1 py-0.5 font-mono">desktop/</code>{" "}
            — there the site URL is asked at runtime and the password is never
            embedded in the repo. Binary options are high-risk financial
            instruments — trade only what you can afford to lose.
          </p>
        </motion.div>
      </main>
    </div>
  );
}
