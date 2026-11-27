import { api } from "@/convex/_generated/api";
import { BROKERS } from "@/convex/lib/constants";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import {
  buildOverlayUserscript,
  OVERLAY_SCRIPT_FILENAME,
} from "@/lib/overlay-script";
import { httpOrigin, maskToken } from "@/lib/bridge-format";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  ChevronDown,
  ClipboardPaste,
  Code2,
  Copy,
  Download,
  Eye,
  EyeOff,
  ExternalLink,
  KeyRound,
  Loader2,
  MousePointerClick,
  RefreshCw,
  ShieldCheck,
  Wrench,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import {
  autoOpenUserscriptEditor,
  detectUserscriptManagers,
} from "@/lib/userscript-manager";

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      return true;
    } catch {
      return false;
    }
  }
}

function SmallCopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      disabled={!text}
      onClick={async () => {
        const ok = await copyText(text);
        if (ok) {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }
      }}
      title="Copy"
      className="flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1.5 text-[9px] font-bold uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
    >
      {copied ? <Check className="size-3 text-emerald-400" /> : <Copy className="size-3" />}
      {copied ? "Copied" : label}
    </button>
  );
}

/**
 * Overlay Bridge · Broker Userscript
 *
 * Generates a fully self-contained Violentmonkey userscript (the "overlay
 * script") that runs on the BROWSER where the broker cabinet is open. It
 * renders a small floating HUD on Pocket Option / Quotex / IQ Option /
 * InstaForex / Exnova / Deriv / Headway that:
 *
 *   · mirrors the terminal's demo/live balances, AI signal, open trade and
 *     latest routed ticket for that broker (polls GET /overlay-state)
 *   · reads the balance shown on the cabinet (best effort) and syncs the real
 *     number into the terminal with one click (POST /balance-sync)
 *
 * The script embeds the user's per-user bridge token at generation time —
 * rotating the token invalidates every installed copy. Everything runs in a
 * shadow root, so the broker page is never disrupted.
 */
export function OverlayScriptPanel({ t }: { t: TradingTerminal }) {
  const tokenInfo = useQuery(api.trading.balanceBridge.getToken);
  const rotate = useMutation(api.trading.balanceBridge.rotateBridgeToken);

  const [open, setOpen] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [pendingToken, setPendingToken] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [autoBusy, setAutoBusy] = useState(false);

  // Installed userscript managers detected in THIS browser — refreshed every
  // time the dropdown opens (an extension can be installed at any moment).
  const [managers, setManagers] = useState(() =>
    detectUserscriptManagers(window),
  );
  const token = pendingToken ?? tokenInfo?.token ?? null;
  const hasToken = !!token;

  const origin = httpOrigin(import.meta.env.VITE_CONVEX_URL as string | undefined);
  const script = token
    ? buildOverlayUserscript({ token, origin })
    : null;

  const handleRotate = async () => {
    if (rotating) return;
    setRotating(true);
    try {
      const res = await rotate();
      setPendingToken(res.token);
      setRevealed(true);
      toast.success(
        hasToken
          ? "Bridge token rotated — old copies of the overlay script are dead; re-copy it in Violentmonkey."
          : "Bridge token generated — the overlay script is ready to copy.",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to generate token.");
    } finally {
      setRotating(false);
    }
  };

  const handleDownload = () => {
    if (!script) return;
    const blob = new Blob([script], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = OVERLAY_SCRIPT_FILENAME;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast(`Downloaded ${OVERLAY_SCRIPT_FILENAME}`);
  };

  /**
   * Auto copy & paste — copy the script to the clipboard, then push it into
   * the first installed userscript manager that can receive it:
   *  · Violentmonkey (legacy External API) → opens its editor with the code
   *    ALREADY pasted — the user just presses Ctrl/Cmd+S.
   *  · Tampermonkey / Violentmonkey without the open API → the script is
   *    copied and the user pastes it into the manager's new-script editor.
   *  · No manager → copied; the user is pointed at step 1 (install VM).
   */
  const handleAutoInstall = async () => {
    if (!script) return;
    setAutoBusy(true);
    try {
      const fresh = detectUserscriptManagers(window);
      setManagers(fresh);
      const copied = await copyText(script);
      const opened = autoOpenUserscriptEditor(
        window,
        OVERLAY_SCRIPT_FILENAME,
        script,
      );
      if (opened) {
        toast.success(
          "Script copied + opened in Violentmonkey's editor — press Ctrl/Cmd+S to save it.",
        );
      } else if (fresh.detected.includes("violentmonkey")) {
        toast(
          copied
            ? "Script copied — open Violentmonkey → New script → Ctrl+V to paste."
            : "Open Violentmonkey → New script → paste the script (clipboard was blocked).",
        );
      } else if (fresh.detected.includes("tampermonkey")) {
        toast(
          copied
            ? "Script copied — open Tampermonkey → Create a new script → Ctrl+V to paste."
            : "Open Tampermonkey → Create a new script → paste the script (clipboard was blocked).",
        );
      } else if (fresh.detected.includes("scriptvault")) {
        toast(
          copied
            ? "Script copied — open ScriptVault → New script → Ctrl+V to paste."
            : "Open ScriptVault → New script → paste the script (clipboard was blocked).",
        );
      } else {
        // No manager detected on this page — this is normal because
        // userscript managers only expose detection APIs on pages where a
        // matching script is active. The script is always copied to
        // clipboard so the user can paste it into any manager.
        toast(
          copied
            ? "Script copied! Open Violentmonkey / Tampermonkey / ScriptVault → New script → Ctrl+V to paste."
            : "Script copied — open your userscript manager → New script → paste it (clipboard was blocked).",
        );
      }
    } finally {
      setAutoBusy(false);
    }
  };

  return (
    <div className="overflow-hidden rounded-xl border border-violet-400/20 bg-violet-400/[0.03]">
      {/* Header — always visible */}
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          // Detection runs in the event handler (not an effect): an extension
          // can be installed at any moment, so refresh on every open.
          if (next) setManagers(detectUserscriptManagers(window));
        }}
        className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-violet-400/5"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-violet-500/10 text-violet-300">
          <Code2 className="size-4" />
        </span>
        <span className="min-w-0">
          <span className="block text-[11px] font-extrabold uppercase tracking-wider">
            Overlay Bridge · Broker Userscript
          </span>
          <span className="block text-[9px] text-muted-foreground">
            Violentmonkey overlay on the broker cabinet — balances · signals · tickets
          </span>
        </span>
        <span
          className={`ml-auto flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[8px] font-extrabold uppercase tracking-widest ${
            hasToken
              ? "border-violet-400/30 bg-violet-400/10 text-violet-300"
              : "border-border bg-card text-muted-foreground"
          }`}
        >
          <span
            className={`size-1.5 rounded-full ${
              hasToken ? "bg-violet-400" : "bg-zinc-500"
            }`}
          />
          {hasToken ? "SCRIPT READY" : "NEEDS TOKEN"}
        </span>
        <ChevronDown
          className={`size-4 shrink-0 text-muted-foreground transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
          >
            <div className="flex flex-col gap-2.5 border-t border-border/60 p-3.5">
              <p className="text-[10px] leading-4 text-muted-foreground">
                The terminal already keeps demo/live balances in lock-step via
                the Balance Bridge — this turns any connected broker&apos;s
                browser into a second overlay: paste the generated script into{" "}
                <span className="font-bold text-foreground">Violentmonkey</span>{" "}
                on the browser where the cabinet is open, and the broker page
                gets a floating HUD with the terminal&apos;s live balances,
                AI signal, open trade and routed tickets — plus a one-click{" "}
                <span className="font-bold text-foreground">Sync</span> that
                pushes the real balance from the cabinet straight into the
                terminal ledger.
              </p>

              {/* 1 · Install Violentmonkey */}
              <div className="rounded-lg border border-border/60 bg-background p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                    1 · Install Violentmonkey
                  </p>
                  <a
                    href="https://violentmonkey.github.io/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex shrink-0 items-center gap-1 rounded-md border border-violet-400/30 bg-violet-400/10 px-2 py-1 text-[9px] font-extrabold uppercase tracking-wider text-violet-300 transition-colors hover:bg-violet-400/20"
                  >
                    violentmonkey.github.io
                    <ExternalLink className="size-3" />
                  </a>
                </div>
                <p className="mt-1.5 text-[9px] leading-3.5 text-muted-foreground/70">
                  A userscript manager for your browser (works in Chrome,
                  Firefox, Edge, Brave and Opera). Tampermonkey works too —
                  the script uses only standard APIs plus an optional GM
                  fallback. Install it once; the overlay then runs on every
                  broker page automatically.
                </p>
              </div>

              {/* 2 · Bridge token */}
              <div className="rounded-lg border border-border/60 bg-background p-3">
                <p className="text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                  2 · Bridge token (embedded into the script)
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-card px-2 py-1.5 font-mono text-[10px] text-violet-300">
                    {hasToken
                      ? revealed
                        ? token
                        : maskToken(token!)
                      : "— no token yet —"}
                  </code>
                  <button
                    type="button"
                    disabled={!hasToken}
                    onClick={() => setRevealed((v) => !v)}
                    title={revealed ? "Hide token" : "Reveal token"}
                    className="flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1.5 text-[9px] font-bold uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {revealed ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
                    {revealed ? "Hide" : "Reveal"}
                  </button>
                  <SmallCopyButton text={token ?? ""} label="Copy" />
                  <button
                    type="button"
                    onClick={handleRotate}
                    disabled={rotating}
                    className="flex shrink-0 items-center gap-1 rounded-md border border-amber-400/30 bg-amber-400/10 px-2 py-1.5 text-[9px] font-extrabold uppercase tracking-wider text-amber-300 transition-colors hover:bg-amber-400/20 disabled:opacity-50"
                  >
                    {rotating ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : hasToken ? (
                      <RefreshCw className="size-3" />
                    ) : (
                      <KeyRound className="size-3" />
                    )}
                    {hasToken ? "Rotate" : "Generate token"}
                  </button>
                </div>
                <p className="mt-1.5 text-[9px] leading-3.5 text-muted-foreground/70">
                  The token is baked into the script below at generation time —
                  rotating it invalidates every already-installed copy, so
                  re-copy and re-save after a rotation.
                </p>
              </div>

              {/* 3 · Copy the overlay script */}
              <div className="rounded-lg border border-border/60 bg-background p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                    3 · Copy the overlay script
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <SmallCopyButton text={script ?? ""} label="Copy script" />
                    <button
                      type="button"
                      disabled={!script || autoBusy}
                      onClick={handleAutoInstall}
                      title="Copy the script and push it into an installed userscript manager — Violentmonkey opens its editor with the script pre-pasted; Tampermonkey gets the script copied with paste instructions."
                      className="flex shrink-0 items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-400/10 px-2 py-1.5 text-[9px] font-extrabold uppercase tracking-wider text-emerald-300 transition-colors hover:border-emerald-400/70 hover:bg-emerald-400/20 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {autoBusy ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : managers.canAutoOpen ? (
                        <Zap className="size-3" />
                      ) : (
                        <ClipboardPaste className="size-3" />
                      )}
                      {managers.canAutoOpen
                        ? "Auto copy & paste script"
                        : "Auto copy script"}
                    </button>
                    <button
                      type="button"
                      disabled={!script}
                      onClick={handleDownload}
                      title="Download as a .user.js file — drag it into Violentmonkey"
                      className="flex shrink-0 items-center gap-1 rounded-md border border-violet-400/30 bg-violet-400/10 px-2 py-1.5 text-[9px] font-extrabold uppercase tracking-wider text-violet-300 transition-colors hover:bg-violet-400/20 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Download className="size-3" />
                      .user.js
                    </button>
                  </div>
                </div>
                {script ? (
                  <>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[8px] font-bold uppercase tracking-widest text-muted-foreground">
                        {managers.detected.length > 0
                          ? `Detected: ${managers.detected
                              .map((m) =>
                                m === "violentmonkey"
                                  ? "Violentmonkey"
                                  : m === "scriptvault"
                                    ? "ScriptVault"
                                    : "Tampermonkey",
                              )
                              .join(" + ")}`
                          : "Manager active — script ready to install"}
                      </span>
                      {managers.canAutoOpen && (
                        <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-[8px] font-bold uppercase tracking-widest text-emerald-300">
                          Auto-paste ready
                        </span>
                      )}
                    </div>
                    <pre className="mt-2 max-h-56 overflow-auto rounded-md border border-border bg-card/70 p-2 font-mono text-[9px] leading-4 text-muted-foreground">
                      {script}
                    </pre>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[8px] font-bold uppercase tracking-widest text-muted-foreground">
                        {BROKERS.length} brokers matched
                      </span>
                      <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[8px] font-bold uppercase tracking-widest text-muted-foreground">
                        {origin}
                      </span>
                      <span className="rounded-full border border-violet-400/30 bg-violet-400/10 px-2 py-0.5 text-[8px] font-bold uppercase tracking-widest text-violet-300">
                        token {maskToken(token!)}
                      </span>
                    </div>
                  </>
                ) : (
                  <p className="mt-2 text-[9px] leading-3.5 text-muted-foreground/70">
                    Generate a bridge token in step 2 first — the script is
                    built with it embedded.
                  </p>
                )}
              </div>

              {/* 4 · Install in Violentmonkey */}
              <div className="rounded-lg border border-border/60 bg-background p-3">
                <p className="flex items-center gap-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                  <Wrench className="size-3 text-violet-300" />
                  4 · Install in Violentmonkey
                </p>
                <ol className="mt-2 list-decimal space-y-1 pl-4 text-[9px] leading-4 text-muted-foreground">
                  <li>
                    Open Violentmonkey&apos;s dashboard →{" "}
                    <span className="font-bold text-foreground">Create new script</span>.
                  </li>
                  <li>
                    Fastest: hit{" "}
                    <span className="font-bold text-emerald-300">
                      Auto copy &amp; paste script
                    </span>{" "}
                    in step 3 — Violentmonkey opens its editor with the script
                    already pasted; Tampermonkey gets it copied for you.
                  </li>
                  <li>
                    Otherwise delete the template contents, then paste the script
                    above — or drag the downloaded{" "}
                    <span className="font-mono text-violet-300">.user.js</span>{" "}
                    straight into the manager.
                  </li>
                  <li>
                    Save (Ctrl/Cmd+S). The <span className="font-mono">@match</span>{" "}
                    lines in the header make it run automatically on every
                    broker domain listed below.
                  </li>
                </ol>
                <div className="mt-2 flex flex-wrap gap-1">
                  {BROKERS.map((b) => (
                    <span
                      key={b.id}
                      className="rounded-full border border-border bg-card px-2 py-0.5 text-[8px] font-bold uppercase tracking-widest text-muted-foreground"
                    >
                      {b.label} · {b.domain}
                    </span>
                  ))}
                </div>
              </div>

              {/* 5 · Open the cabinet */}
              <div className="rounded-lg border border-border/60 bg-background p-3">
                <p className="flex items-center gap-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                  <MousePointerClick className="size-3 text-violet-300" />
                  5 · Open the broker cabinet
                </p>
                <p className="mt-1.5 text-[9px] leading-3.5 text-muted-foreground/70">
                  With the script saved, open the {t.broker ? BROKERS.find((b) => b.id === t.broker)?.label : "connected broker"}{" "}
                  cabinet in that browser — the{" "}
                  <span className="font-bold text-foreground">B · BINARY AI overlay</span>{" "}
                  appears bottom-right. It shows the terminal&apos;s demo/live
                  balances, the live AI signal, the open trade with countdown
                  and the latest routed ticket. When the balance shown on the
                  cabinet is detected it is pre-filled; verify it and press{" "}
                  <span className="font-bold text-foreground">Sync</span> to
                  push the real number into the terminal ledger instantly (all
                  open terminals re-render reactively).
                </p>
              </div>

              {/* Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-[9px] text-muted-foreground/80">
                <span className="flex items-center gap-1.5">
                  <ShieldCheck className="size-3 text-violet-300" />
                  Shadow-DOM isolated — the broker page is never disrupted.
                </span>
                <span className="flex items-center gap-1">
                  <RefreshCw className="size-3 text-amber-400" />
                  Polls every 4s · token embedded at build time
                </span>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
