import { GuideMemory } from "@/components/analytics/GuideMemory";
import { PipelinePlayback } from "@/components/analytics/PipelinePlayback";
import { BrokerConnectDialog } from "@/components/brokers/BrokerConnectDialog";
import { OperatorConsole } from "@/components/OperatorConsole";
import { AlertDispatchCard } from "@/components/dashboard/AlertDispatchCard";
import { DesktopDownloadsCard } from "@/components/dashboard/DesktopDownloadsCard";
import { GainzChartCard, type GainzChartFocus } from "@/components/dashboard/GainzChartCard";
import { GainzScreenerCard } from "@/components/dashboard/GainzScreenerCard";
import { PoweredByShcs } from "@/components/PoweredByShcs";
import { AccountStrip } from "@/components/dashboard/AccountStrip";
import { ChartCard } from "@/components/dashboard/ChartCard";
import { BullBearClockCard } from "@/components/dashboard/BullBearClockCard";
import { NeuralArchPanel } from "@/components/dashboard/NeuralArchPanel";
import { AiAgentConsensusPanel } from "@/components/dashboard/AiAgentConsensusPanel";
import { TelegramVerdictPanel } from "@/components/dashboard/TelegramVerdictPanel";
import { AgentsCard, ConsensusCard } from "@/components/dashboard/ConsensusCards";
import { MarketSessionsCard, NewsFilterCard } from "@/components/dashboard/MarketInfoCards";
import { MyAccessPanel } from "@/components/dashboard/MyAccessPanel";
import { PnlStrip } from "@/components/dashboard/PnlStrip";
import { SignalLogCard } from "@/components/dashboard/SignalLogCard";
import { HistoryTable, StatsRow } from "@/components/dashboard/StatsHistory";
import { TopBar } from "@/components/dashboard/TopBar";
import { TradePanel } from "@/components/dashboard/TradePanel";
import { api } from "@/convex/_generated/api";
import { useTradingTerminal } from "@/hooks/use-trading-terminal";
import type { GainzIntervalId } from "@/lib/gainzalgo";
import { useQuery } from "convex/react";
import { CircleDollarSign } from "lucide-react";
import { useMemo, useState } from "react";

// ---------------------------------------------------------------------------
// Page — the terminal dashboard. Each card lives in src/components/dashboard/
// so this file stays small and every region stays editable by the tooling.
// ---------------------------------------------------------------------------

export default function Dashboard() {
  const t = useTradingTerminal();
  const [brokerDialogOpen, setBrokerDialogOpen] = useState(false);
  const [gainzFocus, setGainzFocus] = useState<GainzChartFocus | null>(null);
  const connections = useQuery(api.brokers.catalog) ?? [];
  const activeConnected =
    connections.find((c) => c.id === t.broker)?.status === "connected";
  // The Terminal Operator Console appears on the terminal page ONLY for the
  // terminal operator: the signed-in email must match the hidden operator
  // email stored in the backend, OR the browser session is flagged as an
  // operator guest ("Continue as guest" — an anonymous operator session has
  // no email, so the gate page's flag is the honest signal). Subscribers never
  // see the console — no operator console appears on their terminal page.
  const operatorByEmail = useQuery(api.operator.isOperatorSession);
  const isOperator =
    operatorByEmail === true ||
    (typeof sessionStorage !== "undefined" &&
      sessionStorage.getItem("binary-ai-operator") === "1");
  // Chronologically sorted settled trades for the pipeline playback.
  const settledTrades = useMemo(
    () =>
      t.trades
        .filter((tr) => tr.status !== "open" && tr.status !== "void")
        .sort((a, b) => a.openedAt - b.openedAt),
    [t.trades],
  );

  return (
    <div className="min-h-screen bg-background text-foreground">
      <TopBar
        t={t}
        connected={activeConnected}
        onManageBrokers={() => setBrokerDialogOpen(true)}
        isOperator={isOperator}
      />

      <AccountStrip t={t} />

      <PnlStrip t={t} />

      {/* Market sessions (Sydney / Tokyo / London / New York) + news filter —
          live on the terminal for BOTH the operator and every subscriber. The
          sessions card gates auto-trades to the selected windows; the news
          filter holds trades around high-impact releases (amber = opening /
          closing soon). */}
      <section className="mx-auto grid max-w-[1600px] gap-4 px-4 pt-4 lg:grid-cols-2">
        <MarketSessionsCard t={t} />
        <NewsFilterCard t={t} />
      </section>

      {/* GainzAlgo live charts — a separate full-width terminal display backed
          by the real GainzAlgo market feed (1m–1h timeframes, built-in
          buy/sell indicator presets). The existing terminal cards stay as
          they are. */}
      <section
        data-testid="gainzalgo-charts"
        className="mx-auto max-w-[1600px] px-4 pt-4"
      >
        <GainzChartCard
          defaultPair={t.pair ?? undefined}
          focus={gainzFocus}
          autoTradeEnabled={t.gainzalgoAutoEnabled}
          onToggleAutoTrade={t.toggleGainzalgoAuto}
        />
      </section>

      {/* GainzAlgo signal screener — real signals on closed bars across the
          GainzAlgo market feed, with every screener parameter (freshness,
          tiers, timeframes, direction, market, search). Sits directly under
          the GainzAlgo chart. */}
      <section
        data-testid="gainzalgo-screener"
        className="mx-auto max-w-[1600px] px-4 pt-4"
      >
        <GainzScreenerCard
          onSelectSignal={(row) => {
            // Open the selected signal in the chart above when its timeframe
            // is one of the chart's supported timeframes.
            const supported = [
              "1m",
              "2m",
              "3m",
              "5m",
              "10m",
              "15m",
              "30m",
              "1h",
            ];
            setGainzFocus({
              symbol: row.symbol,
              intervalId: supported.includes(row.timeframe)
                ? (row.timeframe as GainzIntervalId)
                : undefined,
              strategyId: row.tierId,
              token: Date.now(),
            });
          }}
        />
      </section>

      {/* Mobile-first ordering: chart → trade panel → consensus → agents →
          stats → history → signal log. Order resets to the desktop two-column
          DOM flow on large screens. */}
      <main className="mx-auto grid max-w-[1600px] gap-4 px-4 py-4 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="flex min-w-0 flex-col gap-4">
          <ChartCard t={t} />
          <div className="min-w-0">
            <BullBearClockCard t={t} />
          </div>
          {/* Consensus dashboards — directly under the Bull/Bear clock in the
              same left column, spanning the clock's width. One column on
              phones, two columns on md+; every panel reads the live terminal
              data it already had. */}
          <div
            data-testid="clock-consensus-dashboards"
            className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2"
          >
            <div className="min-w-0 [&>*]:h-full">
              <ConsensusCard t={t} />
            </div>
            <div className="min-w-0 [&>*]:h-full">
              <NeuralArchPanel t={t} />
            </div>
            <div className="min-w-0 [&>*]:h-full">
              <AiAgentConsensusPanel t={t} />
            </div>
            <div className="min-w-0 [&>*]:h-full">
              <TelegramVerdictPanel t={t} />
            </div>
          </div>
          <div className="order-5 min-w-0 lg:order-none">
            <StatsRow t={t} />
          </div>
          <div className="order-6 min-w-0 lg:order-none">
            <HistoryTable
              t={t}
              modeFilter={t.historyModeFilter}
              onModeFilterChange={t.changeHistoryModeFilter}
            />
          </div>
        </div>

        {/* Trade panel — the only card in the right column now that the four
            dashboards moved under Trade History. It follows the scroll on
            wide screens so the column never leaves an empty gap, and it
            scrolls inside itself when the viewport is shorter than the panel. */}
        <div className="flex min-w-0 flex-col gap-4 xl:sticky xl:top-4 xl:self-start xl:[&>*]:max-h-[calc(100dvh-2rem)] xl:[&>*]:overflow-y-auto">
          <TradePanel t={t} />
        </div>
      </main>

      {/* Agent dissemble, signal log, execution pipeline and confidence guide
          memory — directly under Trade History and spanning the full terminal
          width, left edge to right edge. One column on phones, two columns on
          md+; each pair shares a row height so the grid has no empty gaps. */}
      <section
        data-testid="history-dashboards"
        className="mx-auto grid max-w-[1600px] grid-cols-1 gap-4 px-4 pb-4 md:grid-cols-2"
      >
        <div className="min-w-0 [&>*]:h-full">
          <AgentsCard t={t} />
        </div>
        <div className="min-w-0 [&>*]:h-full">
          <SignalLogCard t={t} />
        </div>
        <div className="min-w-0 [&>*]:h-full">
          <PipelinePlayback
            trades={settledTrades}
            settingsDoc={t.settingsDoc ?? null}
            speed={t.playbackSpeed}
            onSpeedChange={t.changePlaybackSpeed}
          />
        </div>
        <div className="min-w-0 [&>*]:h-full">
          <GuideMemory settingsDoc={t.settingsDoc ?? null} />
        </div>
      </section>

      <BrokerConnectDialog
        open={brokerDialogOpen}
        onOpenChange={setBrokerDialogOpen}
      />

      {/* Terminal Operator Console + BINARY AI alert dispatch history —
          terminal operator ONLY. It never appears on the terminal page of a
          subscriber (backend-verified). */}
      {isOperator && (
        <section className="mx-auto grid max-w-[1600px] gap-4 px-4 pt-4 xl:grid-cols-2">
          <OperatorConsole />
          <AlertDispatchCard t={t} />
          <div className="min-w-0 xl:col-span-2">
            <DesktopDownloadsCard />
          </div>
        </section>
      )}

      {/* Subscriber self-service — "My access" (passcode status, live expiry
          countdown, per-OS desktop license status). Subscribers only; the
          operator sees the console instead of this panel. */}
      {!isOperator && (
        <section className="mx-auto max-w-[1600px] px-4 pt-4">
          <MyAccessPanel />
        </section>
      )}

      <footer className="mx-auto max-w-[1600px] px-4 pb-4 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-card/50 px-4 py-3 text-[11px] text-muted-foreground">
          <p className="flex items-center gap-2">
            <CircleDollarSign className="size-3.5 text-amber-400" />
            BINARY AI v1 · Gold OTC · 10-agent consensus · fixed risk, no martingale
          </p>
          <p className="text-right">
            <span className="font-semibold tracking-wide text-emerald-400/90">
              live market data -v1
            </span>
            <span className="mt-0.5 block text-[10px] text-muted-foreground/70">
              Trading binary options carries substantial risk of loss.
            </span>
          </p>
        </div>
        <PoweredByShcs />
      </footer>
    </div>
  );
}
