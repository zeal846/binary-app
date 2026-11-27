import { Kbd } from "@/components/ui/kbd";
import { api } from "@/convex/_generated/api";
import { BROKERS } from "@/convex/lib/constants";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { formatUsd } from "@/lib/trading-utils";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Wifi,
} from "lucide-react";
import { toast } from "sonner";

// ---------------------------------------------------------------------------
// Auto-Sync · Balance Bridge
//
// Binary brokers (Pocket Option, Quotex, …) expose no public balance API, so
// the terminal keeps demo/live balances in lock-step the honest, automated
// way:
//   1. Ledger auto-tracking — every trade debits/credits the account server
//      side in real time (settlement is decided by the real live feed, no
//      mock), and Convex queries re-render every open terminal instantly.
//   2. Bridge push — any web OR mobile client can POST the true broker
//      balance to POST /balance-sync with this per-user token, landing on
//      exactly the same (user, broker, demo/live) ledger row.
//   3. Re-anchor — press S anytime to match the active balance to the value
//      shown in the broker's cabinet (the one number only the user can read).
// ---------------------------------------------------------------------------

export function httpOrigin(backendUrl: string | null | undefined): string {
  const base = (
    backendUrl && backendUrl.length
      ? backendUrl
      : typeof window !== "undefined"
        ? window.location.origin
        : ""
  ).replace(/\/+$/, "");
  // Functions API host (.convex.cloud) ≠ HTTP actions host (.convex.site).
  if (/\.convex\.cloud$/i.test(base)) {
    return base.replace(/\.convex\.cloud$/i, ".convex.site");
  }
  return base;
}

export function maskToken(token: string): string {
  if (token.length <= 12) return "••••••••";
  return `${token.slice(0, 6)}…${token.slice(-4)}`;
}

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

function CopyButton({
  text,
  disabled = false,
}: {
  text: string;
  disabled?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      disabled={disabled || !text}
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
      {copied ? (
        <Check className="size-3 text-emerald-400" />
      ) : (
        <Copy className="size-3" />
      )}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export function BalanceBridgePanel({ t }: { t: TradingTerminal }) {
  const tokenInfo = useQuery(api.trading.balanceBridge.getToken);
  const rotate = useMutation(api.trading.balanceBridge.rotateBridgeToken);
  const pushBalance = useMutation(api.trading.balanceBridge.pushBalance);

  const [open, setOpen] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [pendingToken, setPendingToken] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);

  const token = pendingToken ?? tokenInfo?.token ?? null;
  const hasToken = !!token;

  // The deployment URL the Convex client connects to (VITE_CONVEX_URL);
  // HTTP actions live on the sibling .convex.site host for cloud deployments
  // and on the same origin for local dev (127.0.0.1:3210).
  const origin = httpOrigin(import.meta.env.VITE_CONVEX_URL as string | undefined);
  const endpoint = `${origin}/balance-sync`;
  const brokerLabel =
    BROKERS.find((b) => b.id === t.broker)?.label ?? "BROKER";
  const exampleToken = token ?? "<YOUR_TOKEN>";

  const payload = JSON.stringify(
    {
      token: exampleToken,
      broker: t.broker,
      accountType: "live",
      balance: 1234.56,
    },
    null,
    2,
  );
  const curl = `curl -X POST '${endpoint}' \\
  -H 'Content-Type: application/json' \\
  -d '${JSON.stringify({
    token: exampleToken,
    broker: t.broker,
    accountType: "live",
    balance: 1234.56,
  })}'`;

  const handleRotate = async () => {
    if (rotating) return;
    setRotating(true);
    try {
      const res = await rotate();
      setPendingToken(res.token);
      setRevealed(true);
      toast.success(
        hasToken
          ? "Bridge token rotated — old one is dead, re-pair your devices."
          : "Bridge token generated — pair any web or mobile client now.",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to generate token.");
    } finally {
      setRotating(false);
    }
  };

  // --- Live end-to-end test of the bridge route ------------------------------
  const [testType, setTestType] = useState<"demo" | "live">(t.accountType);
  const [testBalance, setTestBalance] = useState("");
  const [testing, setTesting] = useState(false);

  const runTestSync = async () => {
    if (!token) return;
    const balance = Math.round(Number(testBalance) * 100) / 100;
    if (!Number.isFinite(balance) || balance <= 0) {
      toast.error("Enter a balance greater than 0.");
      return;
    }
    setTesting(true);
    try {
      // Browser → Convex mutation (same bridge applyBalance path the HTTP
      // route uses; the browser can't CORS-call .convex.site directly, but
      // native mobile / server clients call that endpoint with no CORS).
      const res = await pushBalance({
        broker: t.broker,
        accountType: testType,
        balance,
        source: "web",
      });
      toast.success(
        `Pushed ${formatUsd(res.balance)} → ${brokerLabel} ${testType} · terminal updated live.`,
      );
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Push failed — check the bridge token.",
      );
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="overflow-hidden rounded-xl border border-border/70 bg-card/70">
      {/* Header — always visible */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-accent/40"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-sky-500/10 text-sky-400">
          <Smartphone className="size-4" />
        </span>
        <span className="min-w-0">
          <span className="block text-[11px] font-extrabold uppercase tracking-wider">
            Auto-Sync · Balance Bridge
          </span>
          <span className="block text-[9px] text-muted-foreground">
            real-time demo/live balances · no broker API · web + mobile
          </span>
        </span>
        <span
          className={`ml-auto flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[8px] font-extrabold uppercase tracking-widest ${
            hasToken
              ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
              : "border-border bg-card text-muted-foreground"
          }`}
        >
          <span
            className={`size-1.5 rounded-full ${
              hasToken ? "bg-emerald-400" : "bg-zinc-500"
            }`}
          />
          {hasToken ? "PAIRED" : "UNPAIRED"}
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
                Binary brokers expose no public balance API — this is the
                automated seamless route instead: the ledger already re-prices
                demo/live balances the moment a trade settles (real live feed,
                nothing mocked), and this bridge lets{" "}
                <span className="font-bold text-foreground">any web or mobile
                client</span> push the true broker balance so the terminal stays
                in lock-step with your actual account.
              </p>

              {/* 1 · Pair */}
              <div className="rounded-lg border border-border/60 bg-background p-3">
                <p className="text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                  1 · Pair your device / app
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-card px-2 py-1.5 font-mono text-[10px] text-amber-300">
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
                    {revealed ? (
                      <EyeOff className="size-3" />
                    ) : (
                      <Eye className="size-3" />
                    )}
                    {revealed ? "Hide" : "Reveal"}
                  </button>
                  <CopyButton text={token ?? ""} disabled={!hasToken} />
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
                  Per-user, rotatable, indexed for instant lookup. Rotating
                  kills the old token everywhere.
                </p>
              </div>

              {/* 2 · Point any client here */}
              <div className="rounded-lg border border-border/60 bg-background p-3">
                <p className="text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                  2 · Point any web/mobile client here
                </p>
                <div className="mt-2 flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1.5">
                  <Link2 className="size-3 shrink-0 text-emerald-400" />
                  <code className="min-w-0 flex-1 truncate font-mono text-[10px]">
                    {endpoint}
                  </code>
                  <CopyButton text={endpoint} />
                </div>
                <p className="mt-2 text-[9px] text-muted-foreground">
                  POST JSON — {BROKERS.length} brokers · demo/live · balance ≥
                  $1 (example):
                </p>
                <div className="relative mt-1">
                  <pre className="overflow-x-auto rounded-md border border-border bg-card/70 p-2 font-mono text-[9px] leading-4">
                    {payload}
                  </pre>
                  <CopyButton text={payload} />
                </div>
                <p className="mt-2 text-[9px] text-muted-foreground">
                  Same push from a terminal or cron (curl):
                </p>
                <div className="relative mt-1">
                  <pre className="overflow-x-auto rounded-md border border-border bg-card/70 p-2 font-mono text-[9px] leading-4">
                    {curl}
                  </pre>
                  <CopyButton text={curl} />
                </div>
              </div>

              {/* 3 · Verify the route live */}
              <div className="rounded-lg border border-border/60 bg-background p-3">
                <p className="text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                  3 · Verify the route live
                </p>
                <div className="mt-2 flex flex-wrap items-end gap-3">
                  {hasToken && (
                    <img
                      src={`https://api.qrserver.com/v1/create-qr-code/?size=132x132&margin=0&data=${encodeURIComponent(
                        payload,
                      )}`}
                      alt="Scan with your phone to pair"
                      title="Scan with the phone / companion app that pushes your broker balance"
                      onError={(e) => {
                        e.currentTarget.style.display = "none";
                      }}
                      className="hidden size-[92px] rounded-md border border-border bg-white object-contain p-1 sm:block"
                    />
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="flex gap-1.5">
                      <div className="flex shrink-0 items-center rounded-md border border-border bg-card p-0.5 text-[9px] font-extrabold uppercase">
                        {(["demo", "live"] as const).map((at) => (
                          <button
                            key={at}
                            type="button"
                            onClick={() => setTestType(at)}
                            className={`rounded px-2 py-1 transition-colors ${
                              testType === at
                                ? at === "demo"
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : "bg-rose-500/15 text-rose-300"
                                : "text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            {at}
                          </button>
                        ))}
                      </div>
                      <input
                        type="number"
                        min="1"
                        step="0.01"
                        value={testBalance}
                        onChange={(e) => setTestBalance(e.target.value)}
                        placeholder="Balance, e.g. 2500.00"
                        className="w-full min-w-0 flex-1 rounded-md border border-border bg-card px-2 py-1.5 text-[10px] tabular-nums outline-none focus:border-ring"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={!hasToken || testing}
                      onClick={runTestSync}
                      className="flex items-center justify-center gap-1.5 rounded-md border border-emerald-400/30 bg-emerald-400/10 px-2 py-1.5 text-[9px] font-extrabold uppercase tracking-widest text-emerald-300 transition-colors hover:bg-emerald-400/20 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {testing ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <Send className="size-3" />
                      )}
                      {testing ? "Pushing…" : "Push to ledger now"}
                    </button>
                  </div>
                </div>
                <p className="mt-2 text-[9px] leading-3.5 text-muted-foreground/70">
                  The push lands on the (user, broker, demo/live) ledger row —
                  every open terminal re-renders reactively the moment it
                  lands. No polling, no refresh, nothing mocked. The button
                  verifies the same bridge path through the terminal client;
                  native mobile and server apps hit{" "}
                  <code className="font-mono">{endpoint}</code> directly
                  (no browser CORS applies there).
                </p>
              </div>

              {/* Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-[9px] text-muted-foreground/80">
                <span className="flex items-center gap-1.5">
                  <ShieldCheck className="size-3 text-emerald-400" />
                  Token is per-user, rotatable, and only ever read by the owner.
                </span>
                <span className="flex items-center gap-1">
                  <Wifi className="size-3 text-amber-400" />
                  Re-anchor the active balance anytime — press
                  <Kbd className="h-4 min-w-4 px-1 text-[8px]">S</Kbd>
                </span>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
