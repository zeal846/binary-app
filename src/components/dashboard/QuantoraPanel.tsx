import { ExternalLink, Sparkles } from "lucide-react";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { Switch } from "@/components/ui/switch";
import { BROKERS } from "@/convex/lib/constants";
import type { QuantoraSignal } from "@/lib/quantora";

/**
 * Quantora AI — the app's own contract engine.
 *
 * The external Quantora product trades Deriv digit contracts from its own
 * cloud and publishes no API. This panel shows the app's own reads of the same
 * four contract families, computed from the candles the terminal already
 * streams for the active pair and expiry. Rise/Fall is the only family the
 * broker order ticket can express, so it is the one the auto switch routes;
 * the digit contracts are Deriv-only signals.
 */
function brokerList(signal: QuantoraSignal): string {
  if (signal.brokers.length >= BROKERS.length) return `all ${BROKERS.length} brokers`;
  return signal.brokers
    .map((id) => BROKERS.find((b) => b.id === id)?.label ?? id.toUpperCase())
    .join(" · ");
}

function sideTone(signal: QuantoraSignal): string {
  if (signal.side === "HOLD") return "bg-muted/60 text-muted-foreground";
  if (signal.direction === "BUY" || signal.side === "RISE" || signal.side === "OVER")
    return "bg-emerald-500/20 text-emerald-300";
  if (signal.direction === "SELL" || signal.side === "FALL" || signal.side === "UNDER")
    return "bg-rose-500/20 text-rose-300";
  return "bg-violet-500/20 text-violet-300";
}

export function QuantoraPanel({ t }: { t: TradingTerminal }) {
  const signals = t.quantora ?? [];
  const autoOn = t.quantoraAutoEnabled ?? false;
  const activeBroker =
    BROKERS.find((b) => b.id === t.broker)?.label ?? t.broker?.toUpperCase();

  return (
    <div
      data-testid="quantora-panel"
      className="rounded-lg border border-violet-500/30 bg-violet-500/[0.04] p-3"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-violet-300">
          <Sparkles className="size-3" />
          Quantora AI — app engine
        </p>
        <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[8px] font-bold uppercase tracking-wider text-violet-300">
          local · no login
        </span>
      </div>

      <div className="space-y-1.5">
        {signals.length === 0 ? (
          <p className="rounded-md border border-border/50 bg-card/50 px-2.5 py-2 text-[10px] text-muted-foreground">
            Reading the {t.pair} candles — the board appears after 30 candles.
          </p>
        ) : (
          signals.map((s) => (
            <div
              key={s.contract}
              data-testid={`quantora-signal-${s.contract}`}
              className="rounded-md border border-border/50 bg-card/50 px-2.5 py-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-bold text-foreground">{s.label}</p>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-black ${sideTone(s)}`}
                >
                  {s.side}
                </span>
              </div>
              <p className="mt-0.5 text-[9px] leading-3.5 text-muted-foreground">
                {s.side === "HOLD"
                  ? s.reason
                  : `${s.confidence}% · ${s.reason}`}
              </p>
              <p className="mt-0.5 text-[9px] leading-3.5 text-muted-foreground/70">
                {brokerList(s)}
                {s.autoRoutable
                  ? " · auto-routable ticket"
                  : " · signal only — Digit contract, no ticket field"}
              </p>
            </div>
          ))
        )}
      </div>

      <div className="mt-2 flex items-center justify-between gap-3 rounded-md border border-violet-400/30 bg-violet-500/[0.06] px-2.5 py-2">
        <div className="min-w-0">
          <p className="text-xs font-bold">
            {autoOn ? "Quantora auto-trade on" : "Quantora auto-trade off"}
          </p>
          <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
            {autoOn
              ? `The app's Rise/Fall read places the bot's entries on ${activeBroker} — the same gates, payout guard and band guard still apply.`
              : "OFF — the 17-agent board places the bot's entries. The Quantora board above still reads the market."}
          </p>
          <p className="mt-0.5 text-[9px] leading-3.5 text-muted-foreground/70">
            Rise/Fall is offered by every broker in the app.
          </p>
        </div>
        <Switch
          data-testid="quantora-auto-switch"
          checked={autoOn}
          onCheckedChange={() => t.toggleQuantoraAuto?.()}
          className="shrink-0"
        />
      </div>

      <p className="mt-1.5 text-[9px] leading-3.5 text-muted-foreground/70">
        Signals are computed from the active pair's own candles — no external
        account, no copied numbers. Digit contracts (Even/Odd, Over/Under,
        Match/Differ) exist only on Deriv; the app cannot route them, so it
        shows them as signals.
      </p>

      <a
        href="https://optionstradingrobot.com/dashboard"
        target="_blank"
        rel="noopener noreferrer"
        data-testid="quantora-link"
        className="mt-1 inline-flex items-center gap-1 text-[9px] font-bold text-violet-300/80 hover:text-violet-300"
      >
        External product (separate service)
        <ExternalLink className="size-2.5" />
      </a>
    </div>
  );
}
