import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PoweredByShcs } from "@/components/PoweredByShcs";
import { ThemeToggle } from "@/components/ThemeToggle";
import { WorldClock } from "@/components/WorldClock";
import { BROKERS, TIMEFRAMES } from "@/convex/lib/constants";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/hooks/use-auth";
import { formatUsd, payoutForTimeframeIndex } from "@/lib/trading-utils";
import { getStartOfToday, sessionPnlByBroker } from "@/lib/terminal-stats";
import {
  computeAgentWeights,
  computeBandStats,
  deriveBreakerState,
} from "@/lib/booster";
import {
  computeAgentAccuracy,
  computeAnalyticsStats,
  computeByBroker,
  computeByConfidenceTier,
  computeByDay,
  computeByDissent,
  computeDissentByDay,
  computeByMode,
  computeByTimeframe,
  computeByVolatility,
  computeVolatilityRegime,
  computeGuardByDay,
  computeGuardByTimeframe,
  computeGuardFiltered,
  computeGuardSavings,
  computeGuardStats,
  computeSavingsByDay,
  computeTodayStats,
} from "@/lib/analytics-stats";
import { useMutation, useQuery } from "convex/react";
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  CalendarRange,
  Activity,
  CircleDollarSign,
  Coins,
  Flame,
  Gauge,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  Trophy,
  Wallet,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
  AgentAccuracyCard,
  BrokerBreakdownCard,
  ConsensusOutcomeCard,
  DissentTrendCard,
  EquityCurveCard,
  SavingsTrendCard,
  SevenDayPnlCard,
  WinRateByDissentCard,
  WinRateByModeCard,
  WinRateByTierCard,
  WinRateByTimeframeCard,
  WinRateByVolatilityCard,
} from "@/components/analytics/AnalyticsCharts";
import { BoosterCard } from "@/components/analytics/BoosterCard";
import { BrokerPnlCard } from "@/components/analytics/BrokerPnlCard";
import { RouteAuditCard } from "@/components/analytics/RouteAuditCard";
import { GuardAnalytics } from "@/components/analytics/GuardAnalytics";
import { GuideMemory } from "@/components/analytics/GuideMemory";
import { PayoutCard } from "@/components/analytics/PayoutCard";
import { PipelinePlayback } from "@/components/analytics/PipelinePlayback";
import { StatCard, up } from "@/components/analytics/StatCard";

export default function Analytics() {
  const { user } = useAuth();
  // Stable array identity while queries are loading — keeps the memos below
  // from re-running on every render.
  const tradesQuery = useQuery(api.trading.trades.list);
  const trades = useMemo(() => tradesQuery ?? [], [tradesQuery]);
  const signalsQuery = useQuery(api.signals.list);
  const signals = useMemo(() => signalsQuery ?? [], [signalsQuery]);
  const settingsDoc = useQuery(api.trading.settings.get);
  const upsertSettings = useMutation(api.trading.settings.upsert);
  const guardEventsQuery = useQuery(api.guardEvents.list);
  const guardEvents = useMemo(() => guardEventsQuery ?? [], [guardEventsQuery]);
  // Trade-through ledger — route audit stats + recent routed tickets.
  const routeStatsQuery = useQuery(api.trading.tradeRoutes.stats);
  const routeStats = useMemo(() => routeStatsQuery ?? [], [routeStatsQuery]);
  const routeListQuery = useQuery(api.trading.tradeRoutes.list, { limit: 100 });
  const routeList = useMemo(() => routeListQuery ?? [], [routeListQuery]);
  // Reminder timeline for the audit card — routeKey → { at, delivered }.
  const reminderLogQuery = useQuery(api.trading.tradeRoutes.reminderLog);
  const reminderMap = useMemo(() => {
    const map: Record<string, { at: number; delivered: boolean }> = {};
    for (const r of reminderLogQuery ?? []) {
      const route = routeList.find((x) => x._id === r.routeId);
      if (route) map[`${route.broker}:${route.routedAt}`] = { at: r.at, delivered: r.delivered };
    }
    return map;
  }, [reminderLogQuery, routeList]);
  // Session P&L broken down per broker (unfiltered by the page's broker chip).
  const brokerPnl = useMemo(
    () =>
      sessionPnlByBroker(trades, settingsDoc?.sessionStartAt ?? getStartOfToday()),
    [trades, settingsDoc],
  );

  const [broker, setBroker] = useState<string>("all");
  const [acctType, setAcctType] = useState<string>("all");

  // Guard-analytics filters live in the URL so they survive navigation/reload.
  const [searchParams, setSearchParams] = useSearchParams();
  const dirParam = searchParams.get("gdir");
  const tfParam = searchParams.get("gtf");
  const guardDir: "all" | "BUY" | "SELL" =
    dirParam === "BUY" || dirParam === "SELL" ? dirParam : "all";
  const guardTf = TIMEFRAMES.some((tf) => tf.id === tfParam) ? (tfParam as string) : "all";

  const updateGuardFilter = (key: "gdir" | "gtf", value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value === "all" || value === "") next.delete(key);
    else next.set(key, value);
    setSearchParams(next, { replace: true });
  };

  const settled = useMemo(() => {
    return trades
      .filter((tr) => tr.status !== "open" && tr.status !== "void")
      .filter((tr) => broker === "all" || tr.broker === broker)
      .filter((tr) => acctType === "all" || tr.accountType === acctType)
      .sort((a, b) => a.openedAt - b.openedAt);
  }, [trades, broker, acctType]);

  const byId = useMemo(() => new Map(trades.map((tr) => [tr._id, tr])), [trades]);

  // --- Summary metrics -------------------------------------------------------
  const stats = useMemo(() => computeAnalyticsStats(settled), [settled]);

  // --- Win rate by timeframe --------------------------------------------------
  const byTimeframe = useMemo(() => computeByTimeframe(settled), [settled]);

  // --- Win rate by mode (auto vs manual execution) ----------------------------
  const byMode = useMemo(() => computeByMode(settled), [settled]);

  // --- Win rate by confidence tier (validates the ≥% consensus guide) ---------
  const byTier = useMemo(() => computeByConfidenceTier(settled), [settled]);

  // --- Win rate by broker (7 supported brokers) -------------------------------
  const byBroker = useMemo(() => computeByBroker(settled), [settled]);

  // --- Win rate by dissent — do split boards actually lose more? ---------------
  const byDissent = useMemo(() => computeByDissent(settled), [settled]);

  // --- Win rate by volatility regime — does choppy gold punish entries? --------
  const byVolatility = useMemo(() => computeByVolatility(settled), [settled]);

  // --- Header regime readout (avg entry volatility across settled trades) ------
  const volRegime = useMemo(() => computeVolatilityRegime(settled), [settled]);

  // --- 7-day dissent trend — do split boards cluster on certain days? ---------
  const dissentByDay = useMemo(() => computeDissentByDay(settled), [settled]);

  // --- Agent accuracy (signals joined to settled trades) ----------------------
  const agentAccuracy = useMemo(
    () => computeAgentAccuracy(signals, byId, broker, acctType),
    [signals, byId, broker, acctType],
  );

  // --- Today's session (current scope) --------------------------------------
  const todayStats = useMemo(() => computeTodayStats(settled), [settled]);

  // --- Last-7-days P&L -------------------------------------------------------
  const byDay = useMemo(() => computeByDay(settled), [settled]);

  // --- Payout by timeframe (guard context) -----------------------------------
  const payoutRows = useMemo(
    () =>
      TIMEFRAMES.map((tf, i) => ({
        label: tf.label,
        pct: payoutForTimeframeIndex(i),
      })),
    [],
  );

  // --- Guard analytics (persisted payout-guard holds, filterable) ------------
  const guardFiltered = useMemo(
    () => computeGuardFiltered(guardEvents, guardDir, guardTf),
    [guardEvents, guardDir, guardTf],
  );

  const guardStats = useMemo(
    () => computeGuardStats(guardFiltered),
    [guardFiltered],
  );

  const guardByDay = useMemo(
    () => computeGuardByDay(guardFiltered),
    [guardFiltered],
  );

  const guardByTimeframe = useMemo(
    () => computeGuardByTimeframe(guardFiltered),
    [guardFiltered],
  );

  // How much the guard has kept out of harm's way: every held setup would
  // have risked the configured stake, and at the user's win rate most of it
  // would have been lost.
  const riskAmount = settingsDoc?.riskAmount ?? 10;
  const guardSavings = useMemo(
    () => computeGuardSavings(guardFiltered, riskAmount, stats.winRate),
    [guardFiltered, riskAmount, stats.winRate],
  );

  // Per-day expected loss avoided over the last 30 days (rough estimate using
  // today's risk amount and the current all-time win rate).
  const savingsByDay = useMemo(
    () => computeSavingsByDay(guardFiltered, riskAmount, stats.winRate),
    [guardFiltered, riskAmount, stats.winRate],
  );

  // Win-Rate Booster — derived from the SAME settled history the terminal uses
  // (pure functions of real trades, no extra persistence).
  const boosterEnabled = settingsDoc?.boosterEnabled ?? true;
  const boosterMinBand = settingsDoc?.boosterMinBand ?? "medium";
  const boosterWeights = useMemo(
    () =>
      computeAgentWeights(
        signals,
        settled.map((tr) => ({
          id: tr._id,
          direction: tr.direction,
          status: tr.status,
          broker: tr.broker,
          accountType: tr.accountType,
        })),
        broker,
        acctType,
      ),
    [signals, settled, broker, acctType],
  );
  const boosterBandStats = useMemo(
    () =>
      computeBandStats(
        settled.map((tr) => ({
          id: tr._id,
          direction: tr.direction,
          status: tr.status,
          broker: tr.broker,
          accountType: tr.accountType,
          confidence: tr.confidence,
          result: tr.result,
        })),
      ),
    [settled],
  );
  const boosterBreaker = useMemo(
    () =>
      deriveBreakerState(
        settled.map((tr) => ({ status: tr.status, closedAt: tr.closedAt })),
      ),
    [settled],
  );
  const boosterWeightRows = useMemo(
    () =>
      Object.entries(boosterWeights)
        .map(([name, weight]) => ({ name, weight }))
        .sort((a, b) => b.weight - a.weight),
    [boosterWeights],
  );

  const brokerOptions = BROKERS.map((b) => ({ id: b.id, label: b.label }));

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-border/60 bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-3 px-4 py-3">
          <Link
            to="/"
            className="flex items-center gap-2"
          >
            <div className="flex size-9 items-center justify-center rounded-lg bg-gradient-to-br from-amber-300 to-amber-500 text-[#1a1405] shadow-lg shadow-amber-500/20">
              <Coins className="size-5" />
            </div>
            <div className="leading-tight">
              <p className="text-sm font-extrabold tracking-wide">
                BINARY <span className="text-amber-400">AI</span>
              </p>
              <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                Binary Terminal
              </p>
            </div>
          </Link>

          <div className="ml-auto flex items-center gap-2">
            {volRegime && (
              <span
                data-testid="analytics-vol-regime"
                title={`Average entry volatility across ${volRegime.samples} settled trade${volRegime.samples === 1 ? "" : "s"} (persisted at open)`}
                className={`flex items-center gap-1 rounded-full border px-2 py-1 font-mono text-[9px] font-bold uppercase tracking-wider ${
                  volRegime.label === "Choppy"
                    ? "border-rose-400/30 bg-rose-400/10 text-rose-300"
                    : volRegime.label === "Calm"
                      ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                      : "border-amber-400/30 bg-amber-400/10 text-amber-300"
                }`}
              >
                <Activity className="size-3" />
                {volRegime.label} · {volRegime.avgVol.toFixed(2)}×
              </span>
            )}
            <WorldClock className="hidden sm:flex" />
            <ThemeToggle />
            <Badge className="border-amber-400/30 bg-amber-400/10 text-[10px] font-bold text-amber-300">
              <BarChart3 className="size-3" /> ANALYTICS
            </Badge>
            <Button asChild variant="outline" size="sm" className="h-8 text-[11px] font-bold">
              <Link to="/dashboard">
                <ArrowLeft className="size-3.5" /> Back to terminal
              </Link>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] px-4 py-4">
        {/* Filters */}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            <CalendarRange className="size-3.5 text-amber-400" /> Scope
          </span>
          <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-border bg-card p-1">
            <button
              type="button"
              onClick={() => setBroker("all")}
              className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors ${
                broker === "all"
                  ? "bg-amber-500/15 text-amber-300"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              ALL BROKERS
            </button>
            {brokerOptions.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => setBroker(b.id)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors ${
                  broker === b.id
                    ? "bg-amber-500/15 text-amber-300"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {b.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
            {(["all", "demo", "live"] as const).map((at) => (
              <button
                key={at}
                type="button"
                onClick={() => setAcctType(at)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-bold uppercase transition-colors ${
                  acctType === at
                    ? at === "demo"
                      ? "bg-emerald-500/15 text-emerald-300"
                      : at === "live"
                        ? "bg-rose-500/15 text-rose-300"
                        : "bg-amber-500/15 text-amber-300"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {at}
              </button>
            ))}
          </div>
          <span className="ml-auto text-[11px] text-muted-foreground">
            {user?.name ?? user?.email ?? ""}
          </span>
        </div>

        {/* Today's session — mirrors the dashboard P&L strip */}
        <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
          <StatCard
            label="Today's P/L"
            value={formatUsd(todayStats.net, { sign: true })}
            icon={<CircleDollarSign className="size-4" />}
            tone={up(todayStats.net)}
          />
          <StatCard
            label="Today wins / losses"
            value={`${todayStats.wins}W · ${todayStats.losses}L`}
            icon={<TrendingUp className="size-4" />}
          />
          <StatCard
            label="Today win rate"
            value={`${todayStats.winRate.toFixed(0)}%`}
            icon={<Gauge className="size-4" />}
            tone={todayStats.winRate >= 50 ? "text-emerald-400" : "text-rose-400"}
          />
          <StatCard
            label="Settled today"
            value={String(todayStats.count)}
            icon={<BarChart3 className="size-4" />}
          />
          <StatCard
            label="Payout guard min"
            value={`≥ ${settingsDoc?.minPayout ?? 80}%`}
            icon={<ShieldCheck className="size-4" />}
            tone="text-amber-300"
          />
        </div>

        {/* Summary cards */}
        <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
          <StatCard label="Total trades" value={String(stats.total)} icon={<BarChart3 className="size-4" />} />
          <StatCard
            label="Win rate"
            value={`${stats.winRate.toFixed(0)}%`}
            icon={<Gauge className="size-4" />}
            tone={stats.winRate >= 50 ? "text-emerald-400" : "text-rose-400"}
          />
          <StatCard
            label="Net P/L"
            value={formatUsd(stats.net, { sign: true })}
            icon={<Wallet className="size-4" />}
            tone={up(stats.net)}
          />
          <StatCard
            label="Profit factor"
            value={stats.profitFactor === Infinity ? "∞" : stats.profitFactor.toFixed(2)}
            icon={<Trophy className="size-4" />}
            tone={stats.profitFactor >= 1 ? "text-emerald-400" : "text-rose-400"}
          />
          <StatCard
            label="Avg win"
            value={`+${formatUsd(stats.avgWin)}`}
            icon={<ArrowUpRight className="size-4" />}
            tone="text-emerald-400"
          />
          <StatCard
            label="Avg loss"
            value={`−${formatUsd(stats.avgLoss)}`}
            icon={<ArrowDownRight className="size-4" />}
            tone="text-rose-400"
          />
          <StatCard
            label="Max drawdown"
            value={formatUsd(stats.maxDd, { sign: true })}
            icon={<TrendingDown className="size-4" />}
            tone="text-rose-400"
          />
          <StatCard
            label="Best / worst streak"
            value={`${stats.best}W / ${-stats.worst}L`}
            icon={<Flame className="size-4" />}
            tone={stats.best >= 2 ? "text-emerald-400" : undefined}
          />
        </div>

        {/* Equity curve + win rate by timeframe */}
        <div className="mb-4 grid gap-4 xl:grid-cols-3">
          <EquityCurveCard curve={stats.curve} />
          <WinRateByTimeframeCard byTimeframe={byTimeframe} />
        </div>

        {/* Win rate by execution mode — manual physical vs auto non-physical */}
        <div className="mb-4">
          <WinRateByModeCard byMode={byMode} />
        </div>

        {/* Win rate by confidence tier + dissent — does the guide deliver, and
            do split boards lose more? */}
        <div className="mb-4 grid gap-4 xl:grid-cols-2">
          <WinRateByTierCard byTier={byTier} />
          <WinRateByDissentCard byDissent={byDissent} />
          <WinRateByVolatilityCard byVolatility={byVolatility} />
          <BrokerBreakdownCard byBroker={byBroker} />
        </div>

        {/* Route audit + session P&L by broker — the trade-through paper trail */}
        <div className="mb-4 grid gap-4 xl:grid-cols-2">
          <RouteAuditCard
            stats={routeStats}
            recent={routeList}
            reminders={reminderMap}
            delayMinutes={settingsDoc?.reminderDelayMinutes}
            delayByBroker={settingsDoc?.reminderDelayByBroker}
          />
          <BrokerPnlCard rows={brokerPnl} />
        </div>

        {/* 7-day P&L + dissent trend + payout by timeframe */}
        <div className="mb-4 grid gap-4 xl:grid-cols-3">
          <SevenDayPnlCard byDay={byDay} />
          <DissentTrendCard dissentByDay={dissentByDay} />
          <PayoutCard payoutRows={payoutRows} minPayout={settingsDoc?.minPayout ?? 80} />
        </div>

        {/* Execution pipeline session playback — replays recent trades through the 5 stages */}
        <div className="mb-4">
          <PipelinePlayback
            trades={settled}
            settingsDoc={settingsDoc ?? null}
            speed={settingsDoc?.playbackSpeed ?? 1}
            onSpeedChange={(s) => void upsertSettings({ playbackSpeed: s })}
          />
        </div>

        {/* Confidence guide memory — broker × timeframe gate matrix */}
        <div className="mb-4">
          <GuideMemory settingsDoc={settingsDoc ?? null} />
        </div>

        {/* Guard analytics — persisted payout-guard holds */}
        <GuardAnalytics
          guardDir={guardDir}
          guardTf={guardTf}
          onFilterChange={updateGuardFilter}
          holdsCount={guardFiltered.length}
          guardStats={guardStats}
          guardByDay={guardByDay}
          guardByTimeframe={guardByTimeframe}
          guardSavings={guardSavings}
          riskAmount={riskAmount}
          winRate={stats.winRate}
        />

        {/* 30-day guard savings trend */}
        <SavingsTrendCard savingsByDay={savingsByDay} hasHolds={guardFiltered.length > 0} />

        {/* Win-Rate Booster — adaptive weights + realized band lock + breaker */}
        <div className="mb-4">
          <BoosterCard
            enabled={boosterEnabled}
            minBand={boosterMinBand}
            weights={boosterWeightRows}
            bandStats={boosterBandStats}
            breaker={boosterBreaker}
          />
        </div>

        {/* Agent accuracy + confidence insight */}
        <div className="grid gap-4 xl:grid-cols-3">
          <AgentAccuracyCard agentAccuracy={agentAccuracy} />
          <ConsensusOutcomeCard stats={stats} />
        </div>
      </main>
      <PoweredByShcs />
    </div>
  );
}
