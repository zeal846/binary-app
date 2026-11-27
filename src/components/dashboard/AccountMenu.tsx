import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { HistoryTable } from "@/components/dashboard/StatsHistory";
import { SupportDialog } from "@/components/dashboard/SupportDialog";
import { api } from "@/convex/_generated/api";
import { BROKERS, CONFIDENCE_GUIDE } from "@/convex/lib/constants";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { listenForInstallPrompt, promptInstall } from "@/lib/install-app";
import { ChevronDown, Github, History, Landmark, LogOut, Volume2, VolumeX } from "lucide-react";
import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  BarChart3,
  BrainCircuit,
  Cpu,
  FileDown,
  Gauge,
  Loader2,
  MessageCircle,
  ShieldAlert,
  Smartphone,
  Sparkles,
} from "lucide-react";
import { useAction } from "convex/react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

// ---------------------------------------------------------------------------
// Account menu — the circle avatar button at the extreme top right. Besides
// sign-out (with the registered email), it carries the live shortcut
// functions: AI settings, Deposit, Withdraw, Open broker, Trading history,
// Statistics, Sound on/off for all, Install the app and Support.
// ---------------------------------------------------------------------------

/** AI settings — the terminal's AI knobs (persisted per user). */
function AiSettingsDialog({
  t,
  open,
  onOpenChange,
}: {
  t: TradingTerminal;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-center gap-2 text-sm">
            <Sparkles className="size-4 text-amber-400" /> AI settings
          </DialogTitle>
          <DialogDescription className="text-[10px]">
            Persisted per user — gates both auto and manual execution.
          </DialogDescription>
        </DialogHeader>

        {/* Live brain + gateway */}
        <div className="rounded-lg border border-border/70 bg-card/70 p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider">
              <BrainCircuit className="size-3.5 text-amber-400" /> Live brain
            </p>
            <button
              type="button"
              onClick={t.toggleLiveBrain}
              className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[9px] font-extrabold uppercase tracking-wider transition-colors ${
                t.liveEnabled
                  ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                  : "border-border bg-card text-muted-foreground hover:bg-accent"
              }`}
            >
              <Cpu className={`size-3 ${t.liveEnabled ? "animate-pulse" : ""}`} />
              {t.liveEnabled ? "On" : "Off"}
            </button>
          </div>
          <p className="mt-1 text-[9px] leading-3.5 text-muted-foreground/80">
            Real neural models (Claude, DeepSeek, ChatGPT, Codex, Vly, Cursor,
            Devin, Gemini…) replace local heuristics in the 19-agent consensus.
          </p>
          <div className="mt-2 flex items-center gap-1 rounded-lg border border-border bg-card p-0.5">
            {(["auto", "vly", "openrouter"] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => t.setGateway(g)}
                className={`flex-1 rounded-md px-2 py-1 text-[9px] font-extrabold uppercase tracking-wider transition-colors ${
                  t.gateway === g
                    ? "bg-amber-500/15 text-amber-300"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {g}
              </button>
            ))}
          </div>
        </div>

        {/* Confidence Consensus Guide */}
        <div className="rounded-lg border border-border/70 bg-card/70 p-3">
          <p className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider">
            <Gauge className="size-3.5 text-amber-400" /> Confidence gate ·{" "}
            {t.confidenceGate}%
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {CONFIDENCE_GUIDE.map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => t.changeConfidenceGate(g)}
                className={`rounded-md border px-2.5 py-1 font-mono text-[10px] font-bold tabular-nums transition-colors ${
                  t.confidenceGate === g
                    ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                    : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                ≥{g}%
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[9px] leading-3.5 text-muted-foreground/80">
            The machine stays on standby until consensus clears this gate — and
            holds setups likely to lose. Remembered per broker × timeframe.
          </p>
        </div>

        {/* Payout guard */}
        <div className="rounded-lg border border-border/70 bg-card/70 p-3">
          <p className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider">
            <ShieldAlert className="size-3.5 text-amber-400" /> Min payout ·{" "}
            {t.minPayout}%
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[60, 70, 80, 90].map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => t.changeMinPayout(v)}
                className={`rounded-md border px-2.5 py-1 font-mono text-[10px] font-bold tabular-nums transition-colors ${
                  t.minPayout === v
                    ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                    : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {v}%
              </button>
            ))}
          </div>
        </div>

        {/* Dissent cap + spike guard */}
        <div className="rounded-lg border border-border/70 bg-card/70 p-3">
          <p className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider">
            <Activity className="size-3.5 text-amber-400" /> Dissent cap ·{" "}
            {t.maxDissent}%
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[20, 30, 40, 50, 60].map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => t.changeMaxDissent(v)}
                className={`rounded-md border px-2.5 py-1 font-mono text-[10px] font-bold tabular-nums transition-colors ${
                  t.maxDissent === v
                    ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                    : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {v}%
              </button>
            ))}
          </div>
          <div className="mt-3 flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold">Volatility spike guard</span>
            <Switch
              checked={t.spikeGuardEnabled}
              onCheckedChange={() => t.toggleSpikeGuard()}
              aria-label="Volatility spike guard"
            />
          </div>
          <p className="mt-1 text-[9px] leading-3.5 text-muted-foreground/80">
            Holds entries while live volatility spikes — the machine waits for
            the noise to settle before risking a trade.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * GitHub sync — operator-only. Pushes the SAME source tree the download
 * export zips to the configured GitHub repository as one fast-forward
 * commit. Self-contained like the Terminal Operator Console: the operator's
 * email + passphrase are entered here (held in component state only, never
 * persisted) and re-verified server-side before anything is pushed.
 */
function GitHubSyncDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const syncSource = useAction(api.githubSync.syncSourceToGitHub);
  const [email, setEmail] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [commitMessage, setCommitMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    ok: boolean;
    message: string;
    commitUrl?: string;
  } | null>(null);

  const handleSync = async () => {
    if (!email.trim() || !passphrase) {
      setResult({ ok: false, message: "Operator email and passphrase are required." });
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      // The same source tree the download export zips — collected in the
      // browser at click time, never from a cached or simulated copy.
      const { collectSourceFiles } = await import("@/lib/source-archive");
      const files = collectSourceFiles();
      const res = await syncSource({
        operatorEmail: email.trim(),
        operatorPassphrase: passphrase,
        files,
        commitMessage: commitMessage.trim() || undefined,
      });
      if (res.ok) {
        setResult({
          ok: true,
          message: `Synced ${res.files} files to ${res.repo}@${res.branch} — commit ${res.commitSha.slice(0, 7)}.`,
          commitUrl: res.commitUrl,
        });
        toast.success(`GitHub sync complete — ${res.files} files pushed.`);
      } else {
        setResult({ ok: false, message: res.error });
      }
    } catch (e) {
      setResult({
        ok: false,
        message: e instanceof Error ? e.message : "GitHub sync failed.",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-center gap-2 text-sm">
            <Github className="size-4 text-sky-400" /> GitHub sync
          </DialogTitle>
          <DialogDescription className="text-[10px]">
            Operator-only — pushes the full source tree to the configured
            repository as one fast-forward commit (nothing on the remote is
            ever overwritten).
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 rounded-lg border border-border/70 bg-card/70 p-3">
          <label className="block text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
            Operator email
          </label>
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Operator email"
            autoComplete="off"
            className="h-8 text-xs"
          />
          <label className="block text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
            Operator passphrase
          </label>
          <Input
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder="Operator passphrase"
            autoComplete="off"
            className="h-8 text-xs"
          />
          <label className="block pt-1 text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
            Commit message (optional)
          </label>
          <Input
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder="Sync from Binary AI operator console"
            className="h-8 text-xs"
          />
          <button
            type="button"
            onClick={() => void handleSync()}
            disabled={busy}
            className="mt-1 flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-400/10 px-3 py-2 text-[10px] font-extrabold uppercase tracking-wider text-sky-300 transition-colors hover:bg-sky-400/20 disabled:opacity-50"
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Github className="size-3.5" />}
            {busy ? "Syncing…" : "Sync source to GitHub"}
          </button>
          <p className="text-[9px] leading-3.5 text-muted-foreground/80">
            Requires GITHUB_TOKEN (repo write scope) and GITHUB_REPO (owner/name)
            in the project keys — the token never leaves the backend.
          </p>
        </div>

        {result && (
          <p
            className={`rounded-lg border px-3 py-2 text-[10px] leading-4 ${
              result.ok
                ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                : "border-rose-400/30 bg-rose-400/10 text-rose-300"
            }`}
          >
            {result.message}{" "}
            {result.commitUrl && (
              <a
                href={result.commitUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                View commit
              </a>
            )}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Trading history — the same persisted table, one shortcut away. */
function HistoryDialog({
  t,
  open,
  onOpenChange,
}: {
  t: TradingTerminal;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto p-0 sm:max-w-2xl">
        <DialogHeader className="border-b border-border/60 px-4 py-3 text-left">
          <DialogTitle className="flex items-center gap-2 text-sm">
            <History className="size-4 text-amber-400" /> Trading history
          </DialogTitle>
          <DialogDescription className="text-[10px]">
            Every settled and open trade the machine has placed — filterable by
            execution mode.
          </DialogDescription>
        </DialogHeader>
        <div className="p-2">
          <HistoryTable t={t} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function AccountMenu({
  t,
  user,
  onSignOut,
  isOperator,
}: {
  t: TradingTerminal;
  user: { name?: string | null; email?: string | null } | null | undefined;
  onSignOut: () => void;
  /**
   * Terminal-operator session (Gate sign-in or "Continue as guest"). The
   * source-control shortcuts (download + GitHub sync) render ONLY for the
   * operator — subscribers and plain sign-ins never see them.
   */
  isOperator?: boolean;
}) {
  const navigate = useNavigate();
  const brokerMeta = BROKERS.find((b) => b.id === t.broker) ?? BROKERS[0];
  const [aiOpen, setAiOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const [githubOpen, setGithubOpen] = useState(false);
  const [sourceBusy, setSourceBusy] = useState(false);
  const [installSupported, setInstallSupported] = useState(false);

  useEffect(
    () => listenForInstallPrompt(window, setInstallSupported),
    [],
  );

  const openUrl = (url: string) =>
    window.open(url, "_blank", "noopener,noreferrer");

  const handleInstall = async () => {
    const result = await promptInstall();
    if (result === "prompted") {
      toast("Installing BINARY AI…");
    } else {
      toast(
        installSupported
          ? "Your browser already dismissed the prompt — use the browser menu → Install app."
          : "One-tap install isn't available here — on mobile use the browser menu → Add to Home Screen.",
      );
    }
  };

  // Operator-only "Download source code" — the real source tree, zipped
  // client-side and saved straight to disk. The archive module is imported
  // lazily, so its inlined source data never weighs on the app bundle.
  const handleDownloadSource = async () => {
    if (sourceBusy) return;
    setSourceBusy(true);
    try {
      const { buildSourceZip, sourceZipFilename } = await import("@/lib/source-archive");
      const { downloadZipFile } = await import("@/lib/zip");
      const { bytes, files } = buildSourceZip();
      downloadZipFile(sourceZipFilename(), bytes);
      toast.success(
        `Source code exported — ${files.length} files, ${(bytes.length / 1024).toFixed(0)} KB.`,
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Source export failed.");
    } finally {
      setSourceBusy(false);
    }
  };

  const initials = (user?.name ?? user?.email ?? "A").slice(0, 2).toUpperCase();

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Account menu"
            title="Account menu"
            className="flex items-center gap-2 rounded-lg border border-border bg-card px-2 py-1.5 transition-colors hover:bg-accent"
          >
            <Avatar className="size-7">
              <AvatarFallback className="bg-amber-500/20 text-[11px] font-bold text-amber-300">
                {initials}
              </AvatarFallback>
            </Avatar>
            <ChevronDown className="size-3.5 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="flex items-start gap-2.5">
            <Avatar className="size-9">
              <AvatarFallback className="bg-amber-500/20 text-xs font-bold text-amber-300">
                {initials}
              </AvatarFallback>
            </Avatar>
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">
                {user?.name ?? "BINARY AI account"}
              </span>
              <span className="block truncate text-[10px] font-normal text-muted-foreground">
                {user?.email ?? "guest session"}
              </span>
              <span className="mt-1 inline-block rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-[8px] font-extrabold uppercase tracking-widest text-emerald-300">
                {brokerMeta.label} · {t.accountType}
              </span>
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />

          <DropdownMenuItem onSelect={() => setAiOpen(true)}>
            <Sparkles className="size-4 text-amber-400" /> AI settings
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openUrl(brokerMeta.depositUrl)}>
            <ArrowDownToLine className="size-4 text-emerald-400" /> Deposit
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openUrl(brokerMeta.withdrawUrl)}>
            <ArrowUpFromLine className="size-4 text-amber-400" /> Withdraw
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openUrl(brokerMeta.portalUrl)}>
            <Landmark className="size-4 text-sky-400" /> Open broker
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setHistoryOpen(true)}>
            <History className="size-4 text-sky-400" /> Trading history
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate("/analytics")}>
            <BarChart3 className="size-4 text-sky-400" /> Statistics
          </DropdownMenuItem>

          {/* Operator-only source controls — hidden for subscribers and
              every non-operator session (server re-verifies on sync). */}
          {isOperator && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="px-2 py-1.5 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                Operator · source control
              </DropdownMenuLabel>
              <DropdownMenuItem
                onSelect={() => void handleDownloadSource()}
                disabled={sourceBusy}
              >
                <FileDown className="size-4 text-emerald-400" /> Download source code
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setGithubOpen(true)}>
                <Github className="size-4 text-sky-400" /> GitHub sync
              </DropdownMenuItem>
            </>
          )}

          <DropdownMenuSeparator />

          <DropdownMenuItem onSelect={onSignOut} className="text-rose-400">
            <LogOut className="size-4" /> Sign out
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => t.toggleAlerts()}>
            {t.alertsEnabled ? (
              <Volume2 className="size-4 text-emerald-400" />
            ) : (
              <VolumeX className="size-4 text-rose-400" />
            )}
            {t.alertsEnabled ? "Sound off" : "Sound on"}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void handleInstall()}>
            <Smartphone className="size-4 text-sky-400" /> Install the app
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setSupportOpen(true)}>
            <MessageCircle className="size-4 text-emerald-400" /> Support
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AiSettingsDialog t={t} open={aiOpen} onOpenChange={setAiOpen} />
      <HistoryDialog t={t} open={historyOpen} onOpenChange={setHistoryOpen} />
      <GitHubSyncDialog open={githubOpen} onOpenChange={setGithubOpen} />
      <SupportDialog open={supportOpen} onOpenChange={setSupportOpen} />
    </>
  );
}
