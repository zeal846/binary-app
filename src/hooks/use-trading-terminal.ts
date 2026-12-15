import {
  BROKERS,
  DEFAULT_BROKER,
  DEFAULT_SETTINGS,
  LIVE_BRAIN_REFRESH_MS,
  MIN_DAILY_ORDER_LIMIT,
  SYNC_FRESH_MS,
  TIMEFRAMES,
  TRADE_PAIR,
  getPairConfig,
  clampHistoryModeFilter,
  clampMaxDissent,
  clampPlaybackSpeed,
  clampReminderDelay,
  clampScanMode,
  clampSpikeVolThreshold,
  clampToConfidenceGuide,
  demoSettleDelayMs,
  resolveConfidenceGate,
  resolveMaxDissent,
} from "@/convex/lib/constants";
import type { BrokerId, ScanMode, TimeframeId } from "@/convex/lib/constants";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { useAuth } from "@/hooks/use-auth";
import { useMarketFeed } from "@/hooks/use-market-feed";
import { useTerminalSettings } from "@/hooks/use-terminal-settings";
import type {
  AccountType,
  FeedMode,
  GuardLogEntry,
  LastResult,
  LiveBrainMeta,
  Mode,
  SignalLogEntry,
} from "@/hooks/terminal-types";
import { LIVE_QUOTE_STALE_MS } from "@/lib/market";
import { SimulatedMarket } from "@/lib/market";
import type { LiveFeed, MarketFeed } from "@/lib/market";
import {
  getGainzAutoSignal,
  setGainzAutoSignal,
} from "@/lib/gainzalgo-auto";
import {
  adaptiveMaxDissent,
  adaptiveMinPayout,
  adaptiveRiskAmount,
  bullBearClock,
  clockGate,
  clockLate,
  computeSignal,
  directionQualityGate,
  effectiveTradeGate,
  nlpShapeSignal,
  neuralArbitrate,
  quintetVerdict,
  runEnsemble,
  volatilityRatioOf,
} from "@/lib/signal-engine";
import type {
  AgentVote,
  BullBearClock,
  Signal,
  Vote,
} from "@/lib/signal-engine";
import {
  applyAgentWeights,
  bandLockCheck,
  breakerGateCheck,
  computeAgentWeights,
  computeBandStats,
  deriveBreakerState,
} from "@/lib/booster";
import type { BoosterBand } from "@/lib/booster";
import type { BoosterContext } from "@/lib/booster";
import {
  PULLBACK_WAIT_CANDLES,
  bandGuardCheck,
  pullbackArmed,
  pullbackLevel,
  pullbackStillWanted,
  pullbackTouched,
} from "@/lib/entry-guard";
import type { BandGuard } from "@/lib/entry-guard";
import { quantoraAutoSignal, quantoraSignals } from "@/lib/quantora";
import type { QuantoraSignal } from "@/lib/quantora";
import {
  runTelegramNlpBot,
  runNeuralNetworkBot,
  runAiAgentBot,
  gateBotWithClock,
  settledTradeOwner,
  TELEGRAM_CHANNELS,
} from "@/lib/bots";
import type { BotId, BotResult, BotTradeGate, BotWinRateConfig, AiAgentScanMode } from "@/lib/bots";
import { getActiveSessionIds } from "@/lib/market-sessions";
import { getHaltedByNews, getNewsForToday } from "@/lib/news-calendar";
import {
  computeGuardSavings,
  computeOrdersToday,
  computePnlToday,
  getStartOfToday,
} from "@/lib/terminal-stats";
import {
  STRATEGIES,
  payoutForTimeframeIndex,
} from "@/lib/trading-utils";
import type { Direction, StrategyId } from "@/lib/trading-utils";
import {
  playGuardAlertSound,
  playLossSound,
  playWinSound,
} from "@/lib/alert-sound";
import { useAction, useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

export type {
  AccountType,
  FeedMode,
  GuardLogEntry,
  LastResult,
  LiveBrainMeta,
  Mode,
  SignalLogEntry,
} from "@/hooks/terminal-types";

/**
 * Drives the whole trading terminal:
 * - simulated / demo / live Gold OTC market feed (per timeframe)
 * - 17-agent AI board + neural network intelligence with NLP calibration
 *   (dissemble default; NN second option on every verdict; ≥70/90/95 bands)
 * - auto mode (one trade at a time, fixed risk, NO martingale) and manual mode
 * - settlement → per-broker demo/live balances in Convex
 *
 * The settings + market-feed subsystems live in use-terminal-settings and
 * use-market-feed; this hook owns the refs they share and wires everything to
 * the engine loop and the UI.
 */
type PendingPullback = {
  side: Direction;
  level: number;
  signal: Signal;
  pair: string;
  timeframeId: TimeframeId;
  /** Time of the trigger candle — only later candles can touch the limit. */
  triggerTime: number;
  expiresAt: number;
};

/** What the trade panel shows about a resting pullback limit. */
export type PullbackState = {
  side: Direction;
  level: number;
  expiresAt: number;
};

export function useTradingTerminal() {
  const { user } = useAuth();

  // --- Convex data ---------------------------------------------------------
  const accounts = useQuery(api.trading.accounts.list) ?? [];
  const settingsDoc = useQuery(api.trading.settings.get);
  const tradesQuery = useQuery(api.trading.trades.list);
  const trades = useMemo(() => tradesQuery ?? [], [tradesQuery]);
  const ensure = useMutation(api.trading.accounts.ensure);
  const resetAccount = useMutation(api.trading.accounts.resetAccount);
  const setBalance = useMutation(api.trading.accounts.setBalance);
  const upsert = useMutation(api.trading.settings.upsert);
  const place = useMutation(api.trading.trades.place);
  const connections = useQuery(api.brokers.catalog) ?? [];
  const subscriptionAccess = useQuery(
    api.subscriptions.checkSubscriptionAccess,
    user?.email ? { email: user.email } : "skip",
  );
  // Settlement is an ACTION: the server fetches/derives the outcome itself and
  // only the trade id is sent — the client can never name a result.
  const settle = useAction(api.trading.settle.settle);
  const routeToBroker = useMutation(api.trading.tradeRoutes.route);
  // Overlay Bridge command dispatch — writes a pending broker action the
  // broker-side userscript executes on the cabinet (asset/timeframe sync).
  const dispatchBrokerAction = useMutation(api.trading.brokerActions.dispatch);
  // Live execution status of every broker command (pending → ack → done).
  const brokerActions = useQuery(api.trading.brokerActions.listRecent, {}) ?? [];
  const recordCycle = useMutation(api.cycles.record);
  const recordGuardEvent = useMutation(api.guardEvents.record);
  const liveEnsemble = useAction(api.agents.liveEnsemble);
  const livePriceQuote = useAction(api.marketFeed.liveFeed);
  // InstaForex EA Bridge — forwards pending broker actions to the external
  // bridge server (TCP → MQL5 Expert Advisor → MT4/5 terminal). Only invoked
  // when the selected broker is instaforex and autoRoute is ON.
  const forwardToEaBridge = useAction(api.trading.eaBridge.forwardToBridge);
  // Headway Playwright Bridge — forwards pending broker actions to the
  // bridge server which uses Playwright to automate Headway's web platform
  // with physical clicks (manual mode) or non-physical clicks (auto mode).
  const forwardToHeadwayBridge = useAction(
    api.trading.headwayBridge.forwardToBridge,
  );

  // --- Local state ---------------------------------------------------------
  const [broker, setBrokerState] = useState<BrokerId>(DEFAULT_BROKER);
  const [pairState, setPairState] = useState<string>(TRADE_PAIR);
  const pairRef = useRef<string>(TRADE_PAIR);
  const [accountType, setAccountTypeState] = useState<AccountType>("demo");
  // Win-Rate Booster — operator knobs (persisted via settings upsert) + the
  // derived realtime context (weights, band stats, breaker) from settled trades.
  const [boosterEnabled, setBoosterEnabled] = useState<boolean>(
    DEFAULT_SETTINGS.boosterEnabled,
  );
  const [boosterMinBand, setBoosterMinBandState] = useState<BoosterBand>(
    DEFAULT_SETTINGS.boosterMinBand,
  );
  const boosterEnabledRef = useRef<boolean>(DEFAULT_SETTINGS.boosterEnabled);
  const boosterMinBandRef = useRef<BoosterBand>(DEFAULT_SETTINGS.boosterMinBand);
  // Live booster context for the engine loop (weights / band stats / breaker).
  // Initialized empty; the sync effect below fills it once derived.
  const boosterContextRef = useRef<BoosterContext | null>(null);
  const [timeframeId, setTimeframeIdState] = useState<TimeframeId>(
    DEFAULT_SETTINGS.timeframe as TimeframeId,
  );
  const [signal, setSignal] = useState<Signal | null>(null);
  // Bull/bear clock — the signed pressure + phase read of the active pair
  // and timeframe. Mirrored into state for the terminal clock card.
  const [bullClock, setBullClock] = useState<BullBearClock | null>(null);

  // --- Per-bot autonomous state ---
  // Each bot operates independently with its own trade gate, win-rate
  // config, and execution results. All 3 bots run simultaneously.
  const [tgBotGate, setTgBotGate] = useState<BotTradeGate>({ enabled: true, threshold: 70 });
  const [nnBotGate, setNnBotGate] = useState<BotTradeGate>({ enabled: true, threshold: 65 });
  const [aiBotGate, setAiBotGate] = useState<BotTradeGate>({ enabled: true, threshold: 60 });
  const [tgBotWinRate, setTgBotWinRate] = useState<BotWinRateConfig>({ minWinRate: 55, minSampleSize: 5 });
  const [nnBotWinRate, setNnBotWinRate] = useState<BotWinRateConfig>({ minWinRate: 55, minSampleSize: 5 });
  const [aiBotWinRate, setAiBotWinRate] = useState<BotWinRateConfig>({ minWinRate: 55, minSampleSize: 5 });
  const [botResults, setBotResults] = useState<Record<BotId, BotResult | null>>({
    TELEGRAM_NLP: null,
    NEURAL_NETWORK: null,
    AI_AGENT: null,
  });

  // --- Custom Telegram channel URLs ---
  // User-added channels that extend the default TELEGRAM_CHANNELS list.
  const [customTgUrls, setCustomTgUrls] = useState<{ id: string; label: string; url: string }[]>([]);
  const addCustomTgUrl = useCallback((url: string) => {
    const trimmed = url.trim();
    if (!trimmed) return;
    // Deduplicate by URL
    const exists = [...TELEGRAM_CHANNELS, ...customTgUrls].some((ch) => ch.url === trimmed);
    if (exists) return;
    const id = `custom_${Date.now()}`;
    const label = trimmed.replace(/^https?:\/\/t\.me\//, "TG: ");
    setCustomTgUrls((prev) => [...prev, { id, label, url: trimmed }]);
  }, [customTgUrls]);
  const removeCustomTgUrl = useCallback((id: string) => {
    setCustomTgUrls((prev) => prev.filter((ch) => ch.id !== id));
  }, []);
  // Combined channel list = default + custom
  const allTelegramChannels = useMemo(
    () => [...TELEGRAM_CHANNELS, ...customTgUrls],
    [customTgUrls],
  );
  const botResultsRef = useRef<Record<BotId, BotResult | null>>({
    TELEGRAM_NLP: null,
    NEURAL_NETWORK: null,
    AI_AGENT: null,
  });
  // Per-bot settled trades. Each settled trade belongs to EXACTLY ONE bot, so
  // the three cards never count the same trade twice (the old AI_AGENT
  // fallback claimed every trade, which also inflated its sample). Order:
  // explicit botSource stamp, then the vote board (TELEGRAM_NLP / the
  // NEURAL_NETWORK agent), then the machine's own ensemble entries (AI_AGENT).
  const botSettledTrades = useMemo(() => {
    const settled = trades.filter(
      (tr) => tr.status !== "open" && tr.status !== "void",
    );
    const owned: Record<BotId, { won: boolean }[]> = {
      TELEGRAM_NLP: [],
      NEURAL_NETWORK: [],
      AI_AGENT: [],
    };
    for (const tr of settled) {
      const ext = tr as unknown as {
        botSource?: string;
        agents?: { name: string }[];
      };
      const owner = settledTradeOwner(ext);
      // Quantora trades belong to no board bot card (owner null).
      if (owner) owned[owner].push({ won: tr.result > 0 });
    }
    return owned;
  }, [trades]);

  const [now, setNow] = useState(() => Date.now());
  const [cycleAt, setCycleAt] = useState(() => Date.now() + 8000);
  const [lastResult, setLastResult] = useState<LastResult | null>(null);
  const [placing, setPlacing] = useState(false);
  // Refs the engine physically clicks when executing in MANUAL mode — the
  // machine dispatches real click events on the BUY/SELL buttons (one at a
  // time), while AUTO mode executes non-physically (direct programmatic call).
  // The TradePanel attaches the real buttons through the stable registration
  // callbacks below (refs are never read through the terminal object during
  // render — the react-hooks/refs rule requires refs stay out of render).
  const buyBtnRef = useRef<HTMLButtonElement | null>(null);
  const sellBtnRef = useRef<HTMLButtonElement | null>(null);
  const registerBuyBtn = useCallback((el: HTMLButtonElement | null) => {
    buyBtnRef.current = el;
  }, []);
  const registerSellBtn = useCallback((el: HTMLButtonElement | null) => {
    sellBtnRef.current = el;
  }, []);

  // --- Live brain + signal log ----------------------------------------------
  const [signalLog, setSignalLog] = useState<SignalLogEntry[]>([]);
  const [guardLog, setGuardLog] = useState<GuardLogEntry[]>([]);
  const [liveEnabled, setLiveEnabledState] = useState(false);
  const [liveVotes, setLiveVotes] = useState<AgentVote[] | null>(null);
  const [liveMeta, setLiveMeta] = useState<LiveBrainMeta | null>(null);
  const persistedSignalsQuery = useQuery(api.signals.list);
  // Memoised so the derived arrays below keep a stable identity across
  // renders (a fresh `?? []` on every render would re-run every dependent
  // memo).
  const persistedSignals = useMemo(
    () => persistedSignalsQuery ?? [],
    [persistedSignalsQuery],
  );
  const persistedGuardsQuery = useQuery(api.guardEvents.list);
  const persistedGuards = useMemo(
    () => persistedGuardsQuery ?? [],
    [persistedGuardsQuery],
  );

  // --- Telegram NLP signal ingestion ---
  // Reads the latest parsed Telegram signal from the ingestion table.
  // The TELEGRAM_NLP agent in the ensemble uses this to cast its vote.
  const telegramSignalQuery = useQuery(api.telegramIngest.getLatestPublic);
  // Filter Telegram signal to the currently selected trade pair + timeframe.
  // Only signals matching the active pair/timeframe populate the terminal.
  const telegramSignal = useMemo(() => {
    if (!telegramSignalQuery) return null;
    const parsed: import("@/lib/telegram-signal-parser").ParsedSignal = {
      direction: telegramSignalQuery.direction as import("@/lib/signal-engine").Vote,
      asset: telegramSignalQuery.asset ?? null,
      timeframe: telegramSignalQuery.timeframe ?? null,
      expirySeconds: telegramSignalQuery.expirySeconds ?? null,
      confidence: telegramSignalQuery.confidence,
      
      parsedAt: telegramSignalQuery.parsedAt,
    };
    // Populate only if the signal matches the selected pair (or has no pair
    // constraint, in which case it applies to the active pair by default).
    const activePair = pairState;
    const pairMatch = !parsed.asset || parsed.asset === activePair;
    // Populate only if the signal matches the selected timeframe.
    const activeTf = timeframeId;
    const tfMatch = !parsed.timeframe || parsed.timeframe === activeTf;
    return pairMatch && tfMatch ? parsed : null;
  }, [telegramSignalQuery, pairState, timeframeId]);

  // --- Gateway, sessions + news gates ----------------------------------------
  const [gateway, setGatewayState] = useState<"auto" | "vly" | "openrouter">("auto");
  const [sessionsEnabled, setSessionsEnabledState] = useState(false);
  const [enabledSessions, setEnabledSessionsState] = useState<string[]>([
    "london",
    "newyork",
  ]);
  const [newsFilterEnabled, setNewsFilterEnabledState] = useState(true);
  const [newsHaltId, setNewsHaltId] = useState<string | null>(null);

  // --- Refs (latest values for the engine loop) ----------------------------
  // Shared with the settings + feed subsystems (passed down so the refs stay
  // local to this component — the react-hooks v7 rules require that).
  const marketRef = useRef<MarketFeed | null>(null);
  const liveFeedRef = useRef<LiveFeed | null>(null);
  const feedLastPollRef = useRef(0);
  const feedModeRef = useRef<FeedMode>("simulated");
  const prevConnStatusRef = useRef<Record<string, string>>({});
  const runningRef = useRef<boolean>(true);
  // Daily order budget toggle — ON (default) enforces the limit, OFF = unlimited.
  const dailyOrderBudgetEnabledRef = useRef<boolean>(
    DEFAULT_SETTINGS.dailyOrderBudgetEnabled,
  );
  const dailyOrderLimitRef = useRef<number>(DEFAULT_SETTINGS.dailyOrderLimit);
  const minPayoutRef = useRef<number>(DEFAULT_SETTINGS.minPayout);
  const maxDissentRef = useRef<number>(DEFAULT_SETTINGS.maxDissent);
  const spikeGuardRef = useRef<boolean>(DEFAULT_SETTINGS.spikeGuardEnabled);
  const spikeVolThresholdRef = useRef<number>(DEFAULT_SETTINGS.spikeVolThreshold);
  const confidenceGuideEnabledRef = useRef<boolean>(true);
  // Neural-network scan mode ref — dissemble is ALWAYS the default for both
  // manual and auto trade modes. The engine gate reads this (not state) so
  // every millisecond cycle arbitrates under the operator's current mode.
  const scanModeRef = useRef<ScanMode>(DEFAULT_SETTINGS.scanMode);
  // Volume-scaled stake ref — initialized from the settings default because
  // the riskAmount state is declared further down; synced once that state and
  // the volatility ratio are live.
  const effectiveRiskRef = useRef<number>(DEFAULT_SETTINGS.riskAmount);
  const alertsEnabledRef = useRef<boolean>(DEFAULT_SETTINGS.alertsEnabled);
  const dailyTargetRef = useRef<number>(DEFAULT_SETTINGS.dailyTarget);
  const dailyStopRef = useRef<number>(DEFAULT_SETTINGS.dailyStop);
  const sessionLimitHitRef = useRef<"target" | "stop" | null>(null);
  const syncedRef = useRef(false);
  const ordersTodayRef = useRef(0);
  const signalRef = useRef<Signal | null>(null);
  // Tracks the last GainzAlgo signal time already adopted for an auto trade,
  // so the same published signal never fires more than once.
  const adoptedGainzSignalTimeRef = useRef<number | null>(null);
  // Latest agent vote board — stored so the per-agent display can compute
  // composite scores (win rate × confidence) without re-running recompute.
  const boardRef = useRef<AgentVote[]>([]);
  // The same board mirrored into state for RENDER (the ref is for callbacks):
  // reading a ref during render is what the react-hooks/refs rule forbids.
  const [agentBoard, setAgentBoard] = useState<AgentVote[]>([]);
  // Direction quality + stability — the machine only leaves standby when the
  // voted direction passes the pair/timeframe quality gate (chop filter,
  // selected-timeframe trend alignment, higher-timeframe structure) AND the
  // SAME direction holds steady across consecutive analysis cycles for a
  // window scaled to the selected timeframe (2–8s). A direction that flips
  // resets the clock — no flip-flop entries, no counter-trend guesses.
  const dirStableRef = useRef<{ direction: Vote; since: number } | null>(null);
  const qualityHoldRef = useRef<string | null>(null);
  const openTradeRef = useRef<Doc<"trades"> | null>(null);
  const accountRef = useRef<Doc<"accounts"> | null>(null);
  const riskRef = useRef<number>(DEFAULT_SETTINGS.riskAmount);
  const thresholdRef = useRef<number>(90);
  const modeRef = useRef<Mode>(DEFAULT_SETTINGS.mode);
  const timeframeRef = useRef<(typeof TIMEFRAMES)[number]>(TIMEFRAMES[1]);
  const biasRef = useRef<{
    tradeId: string;
    direction: Direction;
    confidence: number;
  } | null>(null);
  const placingRef = useRef(false);
  // Resting pullback limit — armed for 60-300 s expiries and filled only when
  // price returns 0.5x the trigger candle's range within 5 candles.
  const pendingPullbackRef = useRef<PendingPullback | null>(null);
  // Pullback display state — the ref stays the execution source of truth, this
  // mirrors it so the trade panel can show the resting limit or that entry is off.
  const [pullbackState, setPullbackState] = useState<PullbackState | null>(null);
  // Band guard live read — median candle range vs 3x the pair spread.
  const [bandGuardState, setBandGuardState] = useState<BandGuard | null>(null);
  // Quantora live reads — all four contract families for the active pair and
  // expiry, recomputed from the same candles the machine trades.
  const [quantoraState, setQuantoraState] = useState<QuantoraSignal[]>([]);
  // Auto-route executions — every placed trade is routed to the broker ticket
  // ledger automatically (operator only confirms in the cabinet).
  const autoRouteRef = useRef<boolean>(DEFAULT_SETTINGS.autoRoute);
  const pullbackEntryRef = useRef<boolean>(DEFAULT_SETTINGS.pullbackEntryEnabled);
  const initRef = useRef(false);
  const nextCycleRef = useRef<number>(0);
  const liveEnabledRef = useRef(false);
  const liveVotesRef = useRef<AgentVote[] | null>(null);
  const liveBusyRef = useRef(false);
  const gatewayRef = useRef<"auto" | "vly" | "openrouter">("auto");
  const sessionsGateRef = useRef({
    enabled: false,
    ids: ["london", "newyork"] as string[],
  });
  const newsFilterRef = useRef(true);
  const lastCycleRecordRef = useRef(0);
  const lastGuardAlertRef = useRef(0); // throttle payout-guard alerts
  const lastGuardPersistRef = useRef(0); // throttle guard-log persistence
  const lastStaleAlertRef = useRef(0); // throttle stale-quote alerts

  // --- Subsystems ----------------------------------------------------------
  const settings = useTerminalSettings({
    user,
    upsert,
    broker,
    timeframe: timeframeId,
    runningRef,
    dailyOrderBudgetEnabledRef,
    dailyOrderLimitRef,
    minPayoutRef,
    alertsEnabledRef,
    dailyTargetRef,
    dailyStopRef,
    sessionLimitHitRef,
  });
  const {
    riskAmount,
    mode,
    strategyId,
    confidenceGate,
    confidenceByBroker,
    confidenceByTimeframe,
    running,
    dailyOrderBudgetEnabled,
    dailyOrderLimit,
    minPayout,
    alertsEnabled,
    playbackSpeed,
    historyModeFilter,
    maxDissent,
    maxDissentByBroker,
    maxDissentByTimeframe,
    spikeGuardEnabled,
    spikeVolThreshold,
    setSpikeGuardEnabled,
    setSpikeVolThreshold,
    toggleSpikeGuard,
    changeSpikeVolThreshold,
    pullbackEntryEnabled,
    setPullbackEntryEnabled,
    togglePullbackEntry,
    quantoraAutoEnabled,
    setQuantoraAutoEnabled,
    toggleQuantoraAuto,
    quantoraAutoRef,
    gainzalgoAutoEnabled,
    setGainzalgoAutoEnabled,
    toggleGainzalgoAuto,
    gainzalgoAutoRef,
    reminderDelayMinutes,
    reminderDelayByBroker,
    setReminderDelayMinutes,
    setReminderDelayByBroker,
    changeReminderDelay,
    autoRoute,
    setAutoRoute,
    toggleAutoRoute,
    sessionStartAt,
    dailyTarget,
    dailyStop,
    sessionLimitHit,
    setRiskAmount,
    setMode,
    setStrategyId,
    setConfidenceGate,
    setConfidenceByBroker,
    setConfidenceByTimeframe,
    setRunning,
    setDailyOrderBudgetEnabled,
    setDailyOrderLimit,
    setMinPayout,
    setAlertsEnabled,
    setPlaybackSpeed,
    setHistoryModeFilter,
    setMaxDissent,
    setMaxDissentByBroker,
    setMaxDissentByTimeframe,
    setSessionStartAt,
    setDailyTarget,
    setDailyStop,
    setSessionLimitHit,
    persist,
    changeRiskAmount,
    changeMinPayout,
    toggleAlerts,
    changePlaybackSpeed,
    changeHistoryModeFilter,
    changeMaxDissent,
    changeDailyTarget,
    changeDailyStop,
    resetToday,
    changeDailyOrderLimit,
    toggleDailyOrderBudget,
    changeMode,
    changeStrategy,
    confidenceGuideEnabled,
    setConfidenceGuideEnabled,
    changeConfidenceGate,
    toggleConfidenceGuide,
    toggleRunning,
    scanMode,
    changeScanMode,
    setScanMode,
  } = settings;

  // The selected broker's demo ledger is synchronously matched when its row
  // is connected and carries a syncedAt stamp — the seam that lets a broker
  // connect flip the SIMULATED feed to the real-time DEMO feed automatically.
  // Stable wrapper around the Convex action: the market-feed poller keys its
  // 2 s interval on this identity, so a fresh arrow every render would reset
  // the timer before it ever fired.
  const livePrice = useCallback(
    (p: string) => livePriceQuote({ pair: p }),
    [livePriceQuote],
  );
  const demoSynced = accounts.some(
    (a) =>
      a.broker === broker &&
      a.accountType === "demo" &&
      a.connected === true &&
      a.syncedAt != null,
  );
  const feed = useMarketFeed({
    broker,
    connections,
    demoSynced,
    timeframeId,
    pair: pairState,
    persist,
    livePrice,
    marketRef,
    liveFeedRef,
    feedLastPollRef,
    feedModeRef,
    prevConnStatusRef,
  });
  const {
    candles,
    setCandles,
    feedMode,
    setFeedMode,
    setFeedModeState,
    liveFeedStatus,
    pollLivePrice,
  } = feed;

  // --- Derived -------------------------------------------------------------
  const selectedAccount =
    accounts.find((a) => a.broker === broker && a.accountType === accountType) ??
    null;

  // --- Win-Rate Booster context (pure derivation from REAL settled trades) ---
  const boosterContext = useMemo(() => {
    const settled = trades.filter(
      (tr) => tr.status !== "open" && tr.status !== "void",
    );
    const settledAsc = [...settled].sort(
      (a, b) => (a.closedAt ?? a.openedAt) - (b.closedAt ?? b.openedAt),
    );
    return {
      weights: computeAgentWeights(
        persistedSignals,
        settled.map((tr) => ({
          id: tr._id,
          direction: tr.direction,
          status: tr.status,
          broker: tr.broker,
          accountType: tr.accountType,
          expirySeconds: tr.expirySeconds,
        })),
        broker,
        accountType,
        // Per-timeframe blend — weight each agent by its realized accuracy
        // ON THE SELECTED timeframe (≥5 samples) alongside its overall record.
        TIMEFRAMES.find((t) => t.id === timeframeId)?.seconds,
      ),
      bandStats: computeBandStats(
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
      breaker: deriveBreakerState(
        settledAsc.map((tr) => ({
          status: tr.status,
          closedAt: tr.closedAt,
        })),
      ),
    };  }, [trades, persistedSignals, broker, accountType, timeframeId]);

  // --- Per-agent board with win rate + direction + confidence ---------------
  // Derived from signal log history (win rates) + current agent votes.
  // The single agent with the highest composite clears both trade gate
  // and booster gate when ON or OFF.
  const agentBoardDisplay = useMemo(() => {
    const currentBoard = agentBoard;
    if (currentBoard.length === 0) return [];
    // Compute per-agent win rate from signal log
    const accMap = new Map<string, { correct: number; total: number }>();
    for (const entry of signalLog) {
      for (const a of entry.agents) {
        if (a.vote === "HOLD" || entry.direction === "HOLD") continue;
        const existing = accMap.get(a.name) ?? { correct: 0, total: 0 };
        existing.total += 1;
        if (a.vote === entry.direction) {
          existing.correct += 1;
        }
        accMap.set(a.name, existing);
      }
    }
    return currentBoard
      .filter((a) => a.name !== "NEURAL_NETWORK")
      .map((a) => {
        const acc = accMap.get(a.name);
        const winRate = acc && acc.total > 0 ? Math.round((acc.correct / acc.total) * 100) : 50;
        // Composite = weighted blend of win rate (40%) + confidence (60%)
        const composite = Math.round(winRate * 0.4 + a.confidence * 0.6);
        return {
          name: a.name,
          vote: a.vote,
          confidence: a.confidence,
          winRate,
          calls: acc?.total ?? 0,
          composite,
        };
      })
      .sort((a, b) => b.composite - a.composite);
  }, [signalLog, agentBoard]);

  /**
   * Feed-mode gate shared by the engine loop + manual clicks (the backend
   * `place` mutation enforces the SAME rules server-side):
   *   - SIMULATED feed → only the local demo account may trade (demo balance
   *     not yet matched to a broker).
   *   - DEMO feed → the demo account trades only while its real-time demo
   *     balance is synchronously connected (fresh syncedAt).
   *   - LIVE feed → broker live accounts trade only while their real-time
   *     live balances are synchronously connected (fresh syncedAt).
   * Returns a human explanation when the account cannot trade, else null.
   */
  const feedGateErrorFor = (acc: Doc<"accounts"> | null): string | null => {
    if (!acc) return null;
    if (feedModeRef.current === "simulated" && acc.accountType !== "demo") {
      return "The simulated feed only works on the local demo account — switch to the demo account or toggle the live feed.";
    }
    if (feedModeRef.current === "demo") {
      if (acc.accountType !== "demo") {
        return "The demo feed only works on the demo account — switch to the demo account before trading it.";
      }
      const synced =
        acc.connected === true &&
        typeof acc.syncedAt === "number" &&
        Date.now() - acc.syncedAt <= SYNC_FRESH_MS;
      if (!synced) {
        return "The demo feed needs this broker account's real-time demo balance synchronously connected — sync it from the terminal (S) before trading it.";
      }
    }
    if (feedModeRef.current === "live") {
      const synced =
        acc.connected === true &&
        typeof acc.syncedAt === "number" &&
        Date.now() - acc.syncedAt <= SYNC_FRESH_MS;
      if (!synced) {
        return "The live feed needs this broker account's real-time balance synchronously connected — sync it from the terminal (S) before trading it.";
      }
    }
    return null;
  };

  // --- Auto feed-mode resolution ---------------------------------------------
  // SIMULATED ↔ DEMO ↔ LIVE follows the REAL sync state, so the badge and
  // the market source always agree:
  //   · demo account, demo balance NOT yet matched → SIMULATED (offline)
  //   · demo account, demo balance matched to a broker → DEMO (real-time)
  //   · live account → LIVE (real-time)
  // The moment the demo balance sync lands (S / Balance Bridge) the feed
  // auto-flips to the dynamic real-time DEMO feed with no reload — the
  // automated toggle the terminal promises. It never fakes a state it can't
  // prove, and it never lets a matched demo sit on the offline generator.
  useEffect(() => {
    if (accountType === "demo") {
      const matched = selectedAccount?.syncedAt != null;
      const target: FeedMode = matched ? "demo" : "simulated";
      if (feedModeRef.current !== target) setFeedMode(target);
      return;
    }
    // Live account — the real gold feed is the only honest source; the
    // offline simulated feed is demo-only.
    if (feedModeRef.current !== "live") setFeedMode("live");
  }, [accountType, selectedAccount, setFeedMode]);

  // --- Derived: how many executions have been used up this session -----------
  const startOfToday = useMemo(() => getStartOfToday(), []);
  // P&L / order-budget window start — midnight, or the last "reset today".
  const pnlWindowStart = Math.max(startOfToday, sessionStartAt);
  const ordersToday = useMemo(
    () => computeOrdersToday(trades, pnlWindowStart),
    [trades, pnlWindowStart],
  );
  // P&L summary for the current session (settled trades since window start).
  const pnlToday = useMemo(
    () => computePnlToday(trades, pnlWindowStart),
    [trades, pnlWindowStart],
  );
  // Guard savings estimate — every persisted hold would have risked the
  // configured stake; at the user's all-time win rate most of it would have
  // been lost.
  const guardSavings = useMemo(
    () => computeGuardSavings(trades, persistedGuards, riskAmount),
    [trades, persistedGuards, riskAmount],
  );
  const openTrade = trades.find((t) => t.status === "open") ?? null;
  const timeframe = TIMEFRAMES.find((t) => t.id === timeframeId) ?? TIMEFRAMES[1];
  const timeframeIndex = Math.max(
    0,
    TIMEFRAMES.findIndex((t) => t.id === timeframeId),
  );
  // The execution gate is the user-selectable Confidence Consensus Guide —
  // it gates BOTH manual (physical clicks) and auto (non-physical clicks).
  const threshold = confidenceGate;
  const payoutPct = payoutForTimeframeIndex(timeframeIndex, pairState);

  // Adaptive dissent cap — the live volatility ratio scales the user's
  // max-opposition setting: choppy markets tighten the cap, calm markets
  // loosen it. Derived from the current feed's candle history (fresh on every
  // fast tick), and used by BOTH the engine gate and the UI readout. Reads the
  // reactive candles snapshot (in lock-step with the feed history) instead of
  // the marketRef so no ref is touched during render.
  const volatilityRatio = useMemo(
    () => (candles.length ? volatilityRatioOf(candles) : 1),
    [candles],
  );
  const effectiveMaxDissent = adaptiveMaxDissent(maxDissent, volatilityRatio);
  // Adaptive payout guard — the live volatility ratio also scales the minimum
  // payout the machine demands before risking a trade.
  const effectiveMinPayout = adaptiveMinPayout(minPayout, volatilityRatio);
  // Volume-scaled risk amount — volatile markets shrink the stake (never
  // above the configured amount); calm markets keep the full configured stake.
  const effectiveRiskAmount = adaptiveRiskAmount(riskAmount, volatilityRatio);

  useEffect(() => {
    openTradeRef.current = openTrade;
  }, [openTrade]);
  useEffect(() => {
    accountRef.current = selectedAccount;
  }, [selectedAccount]);
  useEffect(() => {
    riskRef.current = riskAmount;
  }, [riskAmount]);
  useEffect(() => {
    effectiveRiskRef.current = effectiveRiskAmount;
  }, [effectiveRiskAmount]);
  useEffect(() => {
    thresholdRef.current = threshold;
  }, [threshold]);
  useEffect(() => {
    maxDissentRef.current = maxDissent;
  }, [maxDissent]);
  useEffect(() => {
    spikeGuardRef.current = spikeGuardEnabled;
  }, [spikeGuardEnabled]);
  useEffect(() => {
    spikeVolThresholdRef.current = spikeVolThreshold;
  }, [spikeVolThreshold]);
  useEffect(() => {
    confidenceGuideEnabledRef.current = confidenceGuideEnabled;
  }, [confidenceGuideEnabled]);
  useEffect(() => {
    scanModeRef.current = scanMode;
  }, [scanMode]);
  useEffect(() => {
    boosterEnabledRef.current = boosterEnabled;
  }, [boosterEnabled]);
  useEffect(() => {
    boosterMinBandRef.current = boosterMinBand;
  }, [boosterMinBand]);
  useEffect(() => {
    boosterContextRef.current = boosterContext;
  }, [boosterContext]);

  // Win-Rate Booster operator controls — persisted with the rest of the
  // settings so the machine boots with the same guard posture every session.
  const toggleBooster = useCallback(() => {
    const next = !boosterEnabledRef.current;
    setBoosterEnabled(next);
    persist({ boosterEnabled: next });
    toast(
      next
        ? "Win-Rate Booster ON — adaptive agent weights, realized-band lock and the loss-streak breaker are active."
        : "Win-Rate Booster OFF — the machine trades any gate-cleared signal again.",
    );
  }, [persist]);

  const changeBoosterMinBand = useCallback(
    (band: BoosterBand) => {
      setBoosterMinBandState(band);
      persist({ boosterMinBand: band });
    },
    [persist],
  );
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  useEffect(() => {
    autoRouteRef.current = autoRoute;
  }, [autoRoute]);
  useEffect(() => {
    timeframeRef.current = timeframe;
  }, [timeframe]);
  useEffect(() => {
    liveEnabledRef.current = liveEnabled;
  }, [liveEnabled]);
  useEffect(() => {
    liveVotesRef.current = liveVotes;
  }, [liveVotes]);
  useEffect(() => {
    gatewayRef.current = gateway;
  }, [gateway]);
  useEffect(() => {
    sessionsGateRef.current = { enabled: sessionsEnabled, ids: enabledSessions };
  }, [sessionsEnabled, enabledSessions]);
  useEffect(() => {
    newsFilterRef.current = newsFilterEnabled;
  }, [newsFilterEnabled]);
  useEffect(() => {
    ordersTodayRef.current = ordersToday;
  }, [ordersToday]);
  useEffect(() => {
    pullbackEntryRef.current = pullbackEntryEnabled;
  }, [pullbackEntryEnabled]);

  // A stopped machine drops any resting pullback order. The panel hides the
  // mirror through `running` in the returned object (no setState in an effect).
  useEffect(() => {
    if (!running) pendingPullbackRef.current = null;
  }, [running]);

  // --- Boot: connect default broker, sync settings --------------------------
  useEffect(() => {
    if (user) void ensure({ broker });
  }, [user, broker, ensure]);

  useEffect(() => {
    if (!user || settingsDoc !== null) return;
    if (settingsDoc === undefined) return; // still loading
    if (initRef.current) return;
    initRef.current = true;
    void upsert({}).catch(() => {});
  }, [user, settingsDoc, upsert]);

  // One-time hydration of persisted settings into local state.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!settingsDoc || syncedRef.current) return;
    syncedRef.current = true;
    if (
      typeof settingsDoc.broker === "string" &&
      BROKERS.some((b) => b.id === settingsDoc.broker)
    ) {
      setBrokerState(settingsDoc.broker as BrokerId);
    }
    if (TIMEFRAMES.some((t) => t.id === settingsDoc.timeframe)) {
      setTimeframeIdState(settingsDoc.timeframe as TimeframeId);
    }
    if (typeof settingsDoc.riskAmount === "number" && settingsDoc.riskAmount >= 1) {
      setRiskAmount(settingsDoc.riskAmount);
    }
    if (settingsDoc.mode === "auto" || settingsDoc.mode === "manual") {
      setMode(settingsDoc.mode);
    }
    if (STRATEGIES.some((s) => s.id === settingsDoc.strategy)) {
      setStrategyId(settingsDoc.strategy as StrategyId);
    }
    // Hydrate per-broker + per-timeframe guide memory.
    const clampedByBroker: Record<string, number> = {};
    if (
      settingsDoc.confidenceByBroker &&
      typeof settingsDoc.confidenceByBroker === "object"
    ) {
      for (const [k, v] of Object.entries(settingsDoc.confidenceByBroker)) {
        clampedByBroker[k] = clampToConfidenceGuide(v);
      }
      setConfidenceByBroker(clampedByBroker);
    }
    const clampedByTimeframe: Record<string, number> = {};
    if (
      settingsDoc.confidenceByTimeframe &&
      typeof settingsDoc.confidenceByTimeframe === "object"
    ) {
      for (const [k, v] of Object.entries(settingsDoc.confidenceByTimeframe)) {
        clampedByTimeframe[k] = clampToConfidenceGuide(v);
      }
      setConfidenceByTimeframe(clampedByTimeframe);
    }
    // Resolve the effective gate for the hydrated (broker, timeframe) context
    // — explicit per-context memory wins, then the broker default, then the
    // legacy confidenceGate/threshold (snapped), then the global default.
    const hydratedBroker =
      typeof settingsDoc.broker === "string" ? settingsDoc.broker : broker;
    const hydratedTf =
      TIMEFRAMES.some((t) => t.id === settingsDoc.timeframe)
        ? settingsDoc.timeframe
        : timeframeId;
    const legacyFallback =
      typeof settingsDoc.confidenceGate === "number"
        ? settingsDoc.confidenceGate
        : typeof settingsDoc.threshold === "number"
          ? settingsDoc.threshold
          : DEFAULT_SETTINGS.confidenceGate;
    setConfidenceGate(
      resolveConfidenceGate(
        hydratedBroker,
        hydratedTf,
        clampedByBroker,
        clampedByTimeframe,
        legacyFallback,
      ),
    );
    if (typeof settingsDoc.running === "boolean") {
      setRunning(settingsDoc.running);
    }
    if (
      settingsDoc.feedMode === "simulated" ||
      settingsDoc.feedMode === "demo" ||
      settingsDoc.feedMode === "live"
    ) {
      setFeedModeState(settingsDoc.feedMode);
    }
    if (typeof settingsDoc.dailyOrderBudgetEnabled === "boolean") {
      setDailyOrderBudgetEnabled(settingsDoc.dailyOrderBudgetEnabled);
    }
    if (
      typeof settingsDoc.dailyOrderLimit === "number" &&
      settingsDoc.dailyOrderLimit >= MIN_DAILY_ORDER_LIMIT
    ) {
      setDailyOrderLimit(settingsDoc.dailyOrderLimit);
    }
    if (typeof settingsDoc.minPayout === "number") {
      setMinPayout(Math.min(95, Math.max(50, settingsDoc.minPayout)));
    }
    if (typeof settingsDoc.alertsEnabled === "boolean") {
      setAlertsEnabled(settingsDoc.alertsEnabled);
    }
    if (typeof settingsDoc.confidenceGuideEnabled === "boolean") {
      setConfidenceGuideEnabled(settingsDoc.confidenceGuideEnabled);
    }
    if (typeof settingsDoc.playbackSpeed === "number") {
      setPlaybackSpeed(clampPlaybackSpeed(settingsDoc.playbackSpeed));
    }
    if (typeof settingsDoc.historyModeFilter === "string") {
      setHistoryModeFilter(clampHistoryModeFilter(settingsDoc.historyModeFilter));
    }
    // Scan mode — dissemble is ALWAYS the default; anything else in the doc
    // resolves back to dissemble so the machine never boots into ensemble.
    if (settingsDoc.scanMode !== undefined) {
      setScanMode(clampScanMode(settingsDoc.scanMode));
    }
    if (typeof settingsDoc.maxDissent === "number") {
      setMaxDissent(clampMaxDissent(settingsDoc.maxDissent));
    }
    if (typeof settingsDoc.spikeGuardEnabled === "boolean") {
      setSpikeGuardEnabled(settingsDoc.spikeGuardEnabled);
    }
    if (typeof settingsDoc.spikeVolThreshold === "number") {
      setSpikeVolThreshold(clampSpikeVolThreshold(settingsDoc.spikeVolThreshold));
    }
    // Win-Rate Booster knobs — the master toggle and the minimum NLP band
    // the machine may execute under the realized-band lock.
    if (typeof settingsDoc.boosterEnabled === "boolean") {
      setBoosterEnabled(settingsDoc.boosterEnabled);
    }
    if (
      settingsDoc.boosterMinBand === "low" ||
      settingsDoc.boosterMinBand === "medium" ||
      settingsDoc.boosterMinBand === "highest"
    ) {
      setBoosterMinBandState(settingsDoc.boosterMinBand);
    }
    // Hydrate per-broker + per-timeframe dissent memory.
    const clampedDissentByBroker: Record<string, number> = {};
    if (
      settingsDoc.maxDissentByBroker &&
      typeof settingsDoc.maxDissentByBroker === "object"
    ) {
      for (const [k, v] of Object.entries(settingsDoc.maxDissentByBroker)) {
        clampedDissentByBroker[k] = clampMaxDissent(v);
      }
      setMaxDissentByBroker(clampedDissentByBroker);
    }
    const clampedDissentByTf: Record<string, number> = {};
    if (
      settingsDoc.maxDissentByTimeframe &&
      typeof settingsDoc.maxDissentByTimeframe === "object"
    ) {
      for (const [k, v] of Object.entries(settingsDoc.maxDissentByTimeframe)) {
        clampedDissentByTf[k] = clampMaxDissent(v);
      }
      setMaxDissentByTimeframe(clampedDissentByTf);
    }
    // Resolve the effective dissent cap for the hydrated context.
    setMaxDissent(
      resolveMaxDissent(
        hydratedBroker,
        hydratedTf,
        clampedDissentByBroker,
        clampedDissentByTf,
        typeof settingsDoc.maxDissent === "number"
          ? settingsDoc.maxDissent
          : DEFAULT_SETTINGS.maxDissent,
      ),
    );
    if (typeof settingsDoc.reminderDelayMinutes === "number") {
      setReminderDelayMinutes(clampReminderDelay(settingsDoc.reminderDelayMinutes));
    }
    if (typeof settingsDoc.autoRoute === "boolean") {
      setAutoRoute(settingsDoc.autoRoute);
    }
    if (typeof settingsDoc.pullbackEntryEnabled === "boolean") {
      setPullbackEntryEnabled(settingsDoc.pullbackEntryEnabled);
    }
          if (typeof settingsDoc.quantoraAutoEnabled === "boolean") {
        setQuantoraAutoEnabled(settingsDoc.quantoraAutoEnabled);
      }
      if (typeof settingsDoc.gainzalgoAutoEnabled === "boolean") {
        setGainzalgoAutoEnabled(settingsDoc.gainzalgoAutoEnabled);
      }
    // Hydrate per-broker reminder-delay memory.
    const clampedReminderByBroker: Record<string, number> = {};
    if (
      settingsDoc.reminderDelayByBroker &&
      typeof settingsDoc.reminderDelayByBroker === "object"
    ) {
      for (const [k, v] of Object.entries(settingsDoc.reminderDelayByBroker)) {
        clampedReminderByBroker[k] = clampReminderDelay(v);
      }
      setReminderDelayByBroker(clampedReminderByBroker);
    }
    // Hydrate the news-filter + session-gate toggles from the settings doc so
    // the terminal restores the operator's real gate state across reloads.
    if (typeof settingsDoc.newsFilterEnabled === "boolean") {
      setNewsFilterEnabledState(settingsDoc.newsFilterEnabled);
    }
    if (typeof settingsDoc.sessionsGateEnabled === "boolean") {
      setSessionsEnabledState(settingsDoc.sessionsGateEnabled);
    }
    if (Array.isArray(settingsDoc.enabledSessions)) {
      setEnabledSessionsState(
        settingsDoc.enabledSessions.filter((s): s is string => typeof s === "string"),
      );
    }
    if (typeof settingsDoc.sessionStartAt === "number") {
      setSessionStartAt(settingsDoc.sessionStartAt);
    }
    if (typeof settingsDoc.dailyTarget === "number") {
      setDailyTarget(Math.max(0, settingsDoc.dailyTarget));
    }
    if (typeof settingsDoc.dailyStop === "number") {
      setDailyStop(Math.max(0, settingsDoc.dailyStop));
    }
  }, [
    settingsDoc,
    setAlertsEnabled,
    setConfidenceGate,
    setQuantoraAutoEnabled,
    setGainzalgoAutoEnabled,
    setDailyOrderLimit,
    setDailyStop,
    setDailyTarget,
    setFeedModeState,
    setMinPayout,
    setMode,
    setReminderDelayByBroker,
    setReminderDelayMinutes,
    setAutoRoute,
    setPullbackEntryEnabled,
    setRiskAmount,
    setRunning,
    setSessionStartAt,
    setStrategyId,
    setConfidenceGuideEnabled,
    broker,
    timeframeId,
    setConfidenceByBroker,
    setConfidenceByTimeframe,
    setDailyOrderBudgetEnabled,
    setHistoryModeFilter,
    setMaxDissent,
    setMaxDissentByBroker,
    setMaxDissentByTimeframe,
    setPlaybackSpeed,
    setScanMode,
    setSpikeGuardEnabled,
    setSpikeVolThreshold,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const pushLog = useCallback((sig: Signal, source: "heuristic" | "live") => {
    // The bar is clamped to the scale ceiling (effectiveTradeGate) — the same
    // admission rule the engine used, so a 98/99 setting marks a cleared read
    // as passed instead of failing it on the raw number.
    const gateBar = effectiveTradeGate(thresholdRef.current);
    const passed =
      sig.direction !== "HOLD" &&
      (!confidenceGuideEnabledRef.current || sig.consensus >= gateBar);
    // The gate uses the SAME volatility-adaptive cap as the engine, so a
    // log row marked as held matches what the machine actually did.
    const vol = volatilityRatioOf(marketRef.current?.history ?? []);
    const dissentCap = adaptiveMaxDissent(maxDissentRef.current, vol);
    const entry: SignalLogEntry = {
      at: Date.now(),
      source,
      direction: sig.direction,
      consensus: sig.consensus,
      threshold: gateBar,
      passed,
      // The dissent guard can hold even a gate-cleared setup — surface that
      // so split boards are visible in the log, not just the consensus card.
      dissent: sig.dissent,
      dissentHeld: passed && sig.dissent > dissentCap,
      // Direction quality hold — trend misalignment, higher-timeframe
      // oppose, chop regime or a direction still stabilizing.
      qualityHeld: qualityHoldRef.current != null,
      qualityReason: qualityHoldRef.current ?? undefined,
      agents: sig.agents.map((a) => ({
        name: a.name,
        vote: a.vote,
        confidence: a.confidence,
      })),
    };
    setSignalLog((prev) => [entry, ...prev].slice(0, 60));
    // Throttled persistence to the signal-history vault (max 1 per 60s).
    const nowT = Date.now();
    if (nowT - lastCycleRecordRef.current >= 60_000) {
      lastCycleRecordRef.current = nowT;
      void recordCycle({
        at: nowT,
        source,
        direction: entry.direction,
        consensus: entry.consensus,
        threshold: entry.threshold,
        passed: entry.passed,
        gateway: gatewayRef.current,
        agents: entry.agents,
        dissent: entry.dissent,
        dissentHeld: entry.dissentHeld,
        volatility: vol,
      }).catch(() => {});
    }
  }, [recordCycle]);

  const recompute = useCallback(() => {
    const m = marketRef.current;
    if (!m || m.history.length < 30) return;
    // Band guard live read — median range of the last 60 candles against 3x
    // the active pair's spread. Mirrored to the trade panel so a held entry
    // shows the numbers that held it.
    setBandGuardState(
      bandGuardCheck(
        m.history,
        pairRef.current ?? TRADE_PAIR,
        timeframeRef.current.seconds,
      ),
    );
    // Quantora reads — the app's own Rise/Fall + digit-contract board for the
    // same candle window the machine trades. A live quote that stopped
    // updating turns every read into a HOLD instead of a frozen price.
    setQuantoraState(
      quantoraSignals(
        m.history,
        pairRef.current ?? TRADE_PAIR,
        timeframeRef.current.seconds,
        m.quoteAgeMs?.(),
      ),
    );
    // All agents fire on the SAME candle window, then the neural network
    // intelligence arbitrates the board under the current scan mode + trade
    // gate — and as the SECOND option, nlpShapeSignal's NN meta-read confirms
    // or overrides the verdict with NLP-calibrated strength (never spoken
    // below 75%, consensus floored at 70). Holds stay holds — standby.
    const raw = runEnsemble(m.history, telegramSignal);
    // When the live brain is engaged, its votes replace the heuristic ones.
    const live = liveEnabledRef.current ? liveVotesRef.current : null;
    // Win-Rate Booster — scale each agent's vote by its REALIZED accuracy on
    // settled trades for the active context (weights are 1.0 until history
    // exists; NEURAL_NETWORK is never re-weighted). Applies to whichever
    // board actually drives this cycle. No history → no change.
    const board = applyAgentWeights(
      live ?? raw,
      boosterEnabledRef.current
        ? (boosterContextRef.current?.weights ?? {})
        : {},
    );
    const verdict = neuralArbitrate(
      board,
      scanModeRef.current,
      confidenceGuideEnabledRef.current,
      thresholdRef.current,
      m.history,
    );
    // Bull/bear clock — the signed side of the active feed. It is stored for
    // the terminal card on EVERY cycle (including standby) and gates the
    // allowed verdict below, so auto entries and the manual signal bias both
    // read the same pressure, strength and phase time.
    const clock = bullBearClock(m.history);
    setBullClock(clock);
    const heuristic = computeSignal(raw);
    const base = live ? computeSignal(live) : heuristic;
    let sig: Signal;
    if (verdict.direction === "HOLD") {
      // No allowed verdict — the machine stays on standby. The stability
      // clock resets so the next allowed direction must prove itself fresh.
      // The arbiter's hold reason (market regime / quintet confluence) is
      // surfaced so the signal log shows WHY standby is active.
      qualityHoldRef.current = verdict.reason ?? null;
      dirStableRef.current = null;
      sig = { ...base, direction: "HOLD" };
    } else {
      // NN second option — the neural network's own meta-read confirms or
      // overrides the arbitrator's direction, and the displayed consensus is
      // NLP-calibrated into the 70 / 90 / 95+ bands with the correct direction.
      const shaped = nlpShapeSignal(board, verdict.direction, verdict.strength, {
        tradeGateOn: confidenceGuideEnabledRef.current,
        tradeGate: thresholdRef.current,
      });
      // Operator trade gate — a verdict only leaves standby when its own
      // MEASURED strength clears the configured bar. The bar is clamped to
      // the scale ceiling (effectiveTradeGate), so settings of 98/99 are
      // reachable bars and not numbers no read could ever meet. This keeps
      // one rule at every setting 50…99: shown direction ⇒ gate passed.
      const bar = effectiveTradeGate(thresholdRef.current);
      const belowBar = confidenceGuideEnabledRef.current && shaped.strength < bar;
      // Direction quality gate — chop filter + selected-timeframe trend
      // alignment + higher-timeframe structure, all read from the REAL
      // candles of the active pair feed.
      const quality = directionQualityGate(m.history, shaped.direction);
      // Bull/bear clock gate — the entry must sit on the clock's own side and
      // must not be a late move. (A named side always clears the strength
      // floor: the clock's strength starts at that floor at the band edge.)
      const clockCheck = clockGate(clock, shaped.direction);
      let holdReason: string | null = belowBar
        ? `Trade gate — ${shaped.direction} strength ${shaped.strength}% below the ${bar}% bar`
        : quality.ok
          ? (clockCheck.ok ? null : clockCheck.reason)
          : quality.reason;
      if (holdReason) {
        dirStableRef.current = null;
      } else {
        // Stability window — the same direction must hold for a fraction of
        // the selected timeframe (2–8s between analysis cycles) before the
        // machine trusts it; any flip restarts the clock.
        const stabilityMs = Math.min(
          8_000,
          Math.max(2_000, Math.round(timeframeRef.current.seconds * 250)),
        );
        const nowQ = Date.now();
        const stable = dirStableRef.current;
        if (!stable || stable.direction !== shaped.direction) {
          dirStableRef.current = { direction: shaped.direction, since: nowQ };
          holdReason = `Direction stabilizing — ${shaped.direction} must hold ${Math.round(stabilityMs / 1000)}s before entry`;
        } else if (nowQ - stable.since < stabilityMs) {
          holdReason = `Direction stabilizing — ${Math.ceil((stabilityMs - (nowQ - stable.since)) / 1000)}s remaining before ${shaped.direction} is trusted`;
        }
      }
      qualityHoldRef.current = holdReason;
      sig = holdReason
        ? { ...base, direction: "HOLD" }
        : { ...base, direction: shaped.direction, consensus: shaped.strength };
    }
    signalRef.current = sig;
    boardRef.current = board;
    setAgentBoard(board);
    setSignal(sig);
    pushLog(sig, live ? "live" : "heuristic");

    // --- Run all 3 autonomous bots independently ---
    const tgCtx = {
      candles: m.history,
      telegramSignal,
      tradeGate: tgBotGate,
      winRateConfig: tgBotWinRate,
      settledTrades: botSettledTrades.TELEGRAM_NLP,
      running: runningRef.current,
    };
    const tgResult = runTelegramNlpBot(tgCtx);

    const nnCtx = {
      candles: m.history,
      tradeGate: nnBotGate,
      winRateConfig: nnBotWinRate,
      settledTrades: botSettledTrades.NEURAL_NETWORK,
      running: runningRef.current,
    };
    const nnResult = runNeuralNetworkBot(nnCtx);

    const aiCtx = {
      candles: m.history,
      telegramSignal,
      tradeGate: aiBotGate,
      winRateConfig: aiBotWinRate,
      settledTrades: botSettledTrades.AI_AGENT,
      running: runningRef.current,
      scanMode: scanModeRef.current as AiAgentScanMode,
      agentVotes: board,
    };
    const aiResult = runAiAgentBot(aiCtx);

    // Bull/bear clock gate — each bot's own verdict is held by the SAME
    // `clock` read above when it has no side, sits on the opposing side or is
    // late. The clock is reused, never recomputed, so the terminal card, the
    // auto signal and the bot cards all show one read.
    const newBotResults: Record<BotId, BotResult | null> = {
      TELEGRAM_NLP: gateBotWithClock(tgResult, clock),
      NEURAL_NETWORK: gateBotWithClock(nnResult, clock),
      AI_AGENT: gateBotWithClock(aiResult, clock),
    };
    botResultsRef.current = newBotResults;
    setBotResults(newBotResults);
  }, [pushLog, tgBotGate, tgBotWinRate, nnBotGate, nnBotWinRate, aiBotGate, aiBotWinRate, botSettledTrades, telegramSignal]);

  // Ask the live brain for a fresh model read of the current market window.
  const refreshLiveBrain = useCallback(async () => {
    if (liveBusyRef.current) return;
    const m = marketRef.current;
    if (!m || m.history.length < 30) return;
    liveBusyRef.current = true;
    try {
      const candles = m.history.slice(-24).map((c) => ({
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }));
      const heuristic = runEnsemble(m.history, telegramSignal);
      const res = await liveEnsemble({
        candles,
        heuristic,
        timeframe: timeframeRef.current.label,
        gateway: gatewayRef.current,
      });
      if (res.ok && res.agents && res.agents.length > 0) {
        liveVotesRef.current = res.agents;
        setLiveVotes(res.agents);
        setLiveMeta({
          ok: true,
          live: res.live,
          failed: res.failed,
          gateway: res.meta?.gateway,
          elapsedMs: res.meta?.elapsedMs,
          at: Date.now(),
        });
      } else {
        setLiveMeta({
          ok: false,
          error: res.error ?? "Empty response from the brain.",
          at: Date.now(),
        });
      }
    } catch (e) {
      setLiveMeta({
        ok: false,
        error: e instanceof Error ? e.message : "Live brain unavailable.",
        at: Date.now(),
      });
    } finally {
      liveBusyRef.current = false;
    }
    recompute();
  }, [liveEnsemble, recompute, telegramSignal]);

  const toggleLiveBrain = useCallback(() => {
    const next = !liveEnabledRef.current;
    setLiveEnabledState(next);
    if (next) {
      void refreshLiveBrain();
      toast("Live brain engaged — real neural models are voting now.");
    } else {
      liveVotesRef.current = null;
      setLiveVotes(null);
      recompute();
      toast("Live brain off — the ensemble is back on local heuristics.");
    }
  }, [refreshLiveBrain, recompute]);

  const setGateway = useCallback(
    (g: "auto" | "vly" | "openrouter") => {
      setGatewayState(g);
      if (liveEnabledRef.current) void refreshLiveBrain();
      toast(
        g === "auto"
          ? "Gateway set to auto — first configured key wins."
          : `Gateway set to ${g.toUpperCase()}.`,
      );
    },
    [refreshLiveBrain],
  );

  // Each gate toggle persists to the settings doc — the MARKET SESSION
  // UPDATE alert then reports the operator's REAL gate state (no assumptions).
  const toggleSessionsGate = useCallback(() => {
    const next = !sessionsEnabled;
    setSessionsEnabledState(next);
    persist({ sessionsGateEnabled: next });
  }, [sessionsEnabled, persist]);

  const toggleSessionId = useCallback(
    (id: string) => {
      const next = enabledSessions.includes(id)
        ? enabledSessions.filter((x) => x !== id)
        : [...enabledSessions, id];
      setEnabledSessionsState(next);
      persist({ enabledSessions: next });
    },
    [enabledSessions, persist],
  );

  const toggleNewsFilter = useCallback(() => {
    const next = !newsFilterEnabled;
    setNewsFilterEnabledState(next);
    persist({ newsFilterEnabled: next });
  }, [newsFilterEnabled, persist]);

  // Seed the market when the timeframe changes.
  useEffect(() => {
    // A timeframe switch starts a fresh quality verdict — alignment,
    // efficiency and the stability clock are all re-read on the new series.
    dirStableRef.current = null;
    qualityHoldRef.current = null;
    // In a real-time mode (demo + live) a timeframe change only resets the
    // cycle timer and re-analyzes — the real feed keeps its continuity.
    if (feedModeRef.current === "live" || feedModeRef.current === "demo") {
      const live = liveFeedRef.current;
      if (live) {
        marketRef.current = live;
        setCandles(live.history.slice());
        const next = Date.now() + demoSettleDelayMs(timeframe.seconds);
        nextCycleRef.current = next;
        setCycleAt(next);
        recompute();
      }
      if (liveEnabledRef.current) void refreshLiveBrain();
      return;
    }
    // A pair or timeframe change starts a fresh market for THIS pair: the
    // previous pair's candles must not feed the engine, the chart or the band
    // guard's spread comparison.
    const market = new SimulatedMarket(
      Math.floor(Math.random() * 1e9),
      timeframeId,
      pairState,
    );
    marketRef.current = market;
    pendingPullbackRef.current = null;
    setPullbackState(null);
    setCandles(market.seedHistory(64));
    const next = Date.now() + demoSettleDelayMs(timeframe.seconds);
    nextCycleRef.current = next;
    setCycleAt(next);
    recompute();
    // Ask the live brain for a fresh read when the market window changes.
    if (liveEnabledRef.current) void refreshLiveBrain();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeframeId, pairState]);

  // Live brain refresh cadence — throttled so token usage stays bounded.
  useEffect(() => {
    if (!liveEnabled) return;
    const id = window.setInterval(
      () => void refreshLiveBrain(),
      LIVE_BRAIN_REFRESH_MS,
    );
    return () => window.clearInterval(id);
  }, [liveEnabled, refreshLiveBrain]);

  // Seed the guard log with the last persisted guard holds on first load.
  useEffect(() => {
    if (persistedGuards.length === 0 || guardLog.length > 0) return;
    const seeded = persistedGuards.slice(0, 12).map((g) => ({
      at: g.at,
      direction: g.direction,
      consensus: g.consensus,
      payout: g.payout,
      minPayout: g.minPayout,
      reason: g.reason ?? "payout",
      dissent: g.dissent ?? 0,
    }));
    // Intentional: seed server history into the live log once on load.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setGuardLog((prev) => (prev.length ? prev : [...seeded, ...prev].slice(0, 24)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persistedGuards]);

  // Seed the signal log with the last persisted analysis rows on first load.
  useEffect(() => {
    if (persistedSignals.length === 0 || signalLog.length > 0) return;
    const seeded = persistedSignals.slice(0, 5).map((s) => ({
      at: s.timestamp,
      source: "heuristic" as const,
      direction: s.direction,
      consensus: s.consensus,
      threshold: thresholdRef.current,
      passed: s.direction !== "HOLD" && s.consensus >= thresholdRef.current,
      agents: s.agents.map((a) => ({
        name: a.name,
        vote: a.vote,
        confidence: a.confidence,
      })),
    }));
    setSignalLog((prev) => (prev.length ? prev : [...seeded, ...prev].slice(0, 60)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persistedSignals]);

  // Daily target / stop — pause the bot once today's session P&L reaches the
  // configured bound. The hold is sticky for the session (cleared by reset).
  useEffect(() => {
    if (sessionLimitHitRef.current) return;
    if (dailyTarget > 0 && pnlToday.net >= dailyTarget) {
      sessionLimitHitRef.current = "target";
      // Intentional: react to the session P&L crossing a user-configured bound.
      setSessionLimitHit("target");
      setRunning(false);
      void upsert({ running: false }).catch(() => {});
      if (alertsEnabledRef.current) playWinSound();
      toast.success(
        `Daily target reached (+$${pnlToday.net.toFixed(2)}) — bot paused. Reset today to resume.`,
      );
    } else if (dailyStop > 0 && pnlToday.net <= -dailyStop) {
      sessionLimitHitRef.current = "stop";
      setSessionLimitHit("stop");
      setRunning(false);
      void upsert({ running: false }).catch(() => {});
      if (alertsEnabledRef.current) playLossSound();
      toast.error(
        `Daily stop hit (−$${Math.abs(pnlToday.net).toFixed(2)}) — bot paused for the day. Reset today to resume.`,
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pnlToday, dailyTarget, dailyStop]);

  // Fast UI ticker for countdowns.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(id);
  }, []);

  // --- Engine loop ---------------------------------------------------------
  useEffect(() => {
    if (!user) return;
    let cancelled = false;

    // Shared guard-hold recorder — logs to the live Guard tab AND persists to
    // the guard-events vault (throttled to once per 30s), tagged with WHY the
    // machine held (payout guard vs dissent guard) plus the board dissent.
    const recordHold = (
      reason: "payout" | "dissent" | "spike" | "booster" | "band",
      sig: Signal,
      payout: number,
      minPayout: number,
      volatility?: number,
    ) => {
      setGuardLog((prev) =>
        [
          {
            at: Date.now(),
            direction: sig.direction as Direction,
            consensus: sig.consensus,
            payout,
            minPayout,
            reason,
            dissent: sig.dissent,
            volatility,
          },
          ...prev,
        ].slice(0, 24),
      );
      const nowT = Date.now();
      // Persist the hold (throttled to once per 30s) so the log survives
      // reloads even when alerts are muted.
      if (nowT - lastGuardPersistRef.current >= 30_000) {
        lastGuardPersistRef.current = nowT;
        void recordGuardEvent({
          at: nowT,
          direction: sig.direction as Direction,
          consensus: sig.consensus,
          payout,
          minPayout,
          reason,
          dissent: sig.dissent,
          volatility,
        }).catch(() => {});
      }
      return nowT;
    };

    const maybeAutoPlace = async () => {
      if (placingRef.current) return;
      // The machine runs in BOTH modes. Manual mode executes trades through
      // automated PHYSICAL clicks on the BUY/SELL buttons (real click events,
      // one at a time); auto mode executes through automated NON-PHYSICAL
      // calls (direct programmatic execution). Start/Stop engages either one.
      if (!runningRef.current) return;
      if (openTradeRef.current) return;
      // Session window gate — hold when outside the enabled sessions.
      if (sessionsGateRef.current.enabled && sessionsGateRef.current.ids.length) {
        const active = getActiveSessionIds(Date.now());
        if (!sessionsGateRef.current.ids.some((id) => active.includes(id))) return;
      }
      // News halt gate — hold around high-impact releases.
      if (
        newsFilterRef.current &&
        getHaltedByNews(getNewsForToday(Date.now()), Date.now())
      ) {
        return;
      }
      // Daily order budget — when the toggle is ON the machine executes at
      // most `dailyOrderLimit` orders per day (floor 3, no practical cap)
      // and holds once exhausted. When the budget is OFF nothing is blocked.
      if (
        dailyOrderBudgetEnabledRef.current &&
        ordersTodayRef.current >= dailyOrderLimitRef.current
      ) {
        return;
      }
      // A resting pullback limit is a live order: resolve it before this
      // cycle's fresh read, because the fresh read can be HOLD while the
      // order still waits for price to come back.
      const m = marketRef.current;
      const tf = timeframeRef.current;
      const pair = pairRef.current ?? TRADE_PAIR;
      // Stale-quote guard — a live quote that stopped updating freezes the
      // candles. Never resolve a resting limit, read the board or place a
      // ticket on a frozen price.
      const quoteAge = m?.quoteAgeMs?.();
      if (quoteAge != null && quoteAge > LIVE_QUOTE_STALE_MS) {
        const nowT = Date.now();
        if (nowT - lastStaleAlertRef.current >= 30_000) {
          lastStaleAlertRef.current = nowT;
          toast.warning(
            `Stale quote — the live price is ${Math.round(quoteAge / 1000)}s old. Entries are held until the feed updates.`,
          );
        }
        return;
      }
      let pending = pendingPullbackRef.current;
      // The resting order survives only while the switch is ON, on the same
      // pair and timeframe, and before its expiry. Turning the pullback entry
      // OFF drops a limit it already armed — the operator expects no waiting
      // entry after the switch.
      if (
        pending &&
        !pullbackStillWanted({
          enabled: pullbackEntryRef.current,
          samePair: pending.pair === pair,
          sameTimeframe: pending.timeframeId === tf.id,
          expiresAt: pending.expiresAt,
          now: Date.now(),
        })
      ) {
        pending = null;
      }
      // With Quantora in charge the app's own read is the entry source, so a
      // limit the 17-agent board armed before the switch does not survive it.
      // Drop it HERE, before the touch test: otherwise a board side could hold
      // the cycle on a retrace that no longer has anything to do with the read.
      if (pending && quantoraAutoRef.current) {
        pendingPullbackRef.current = null;
        setPullbackState(null);
        pending = null;
      }
      if (pending) {
        const lastCandle = m?.history[m.history.length - 1];
        const touched =
          lastCandle != null &&
          lastCandle.time > pending.triggerTime &&
          pullbackTouched(pending.level, pending.side, lastCandle);
        // Not back at the limit yet — keep waiting, place nothing else.
        if (!touched) return;
      }
      pendingPullbackRef.current = pending;
      setPullbackState((prev) => {
        if (!pending) return prev === null ? prev : null;
        if (
          prev &&
          prev.side === pending.side &&
          prev.level === pending.level &&
          prev.expiresAt === pending.expiresAt
        ) {
          return prev;
        }
        return {
          side: pending.side,
          level: pending.level,
          expiresAt: pending.expiresAt,
        };
      });
      const fresh = signalRef.current;
      // A resting entry dies when the fresh verdict turns against it.
      if (
        pending &&
        fresh &&
        fresh.direction !== "HOLD" &&
        fresh.direction !== pending.side
      ) {
        pendingPullbackRef.current = null;
        setPullbackState(null);
        return;
      }
      // The resting order keeps the read that armed it; otherwise the fresh
      // read is used. Every gate below runs the same way for both paths.
      let sig = pending ? pending.signal : fresh;
      // Entry source. With Quantora auto-trade ON, the app's own Rise/Fall
      // engine is the source: it may enter only a read that clears the same
      // trade gate, and a resting board limit does not survive the switch.
      // OFF leaves the 17-agent board (or its resting pullback) in charge.
      if (quantoraAutoRef.current) {
        const q = quantoraAutoSignal(
          quantoraSignals(m?.history ?? [], pair, tf.seconds, quoteAge),
        );
        // The shared trade gate below applies the operator's bar to this
        // confidence, so the engine and the gate can never drift apart — a
        // Quantora read is admitted by exactly the rule the board is.
        if (!q || q.direction == null) return;
        sig = {
          direction: q.direction,
          consensus: q.confidence,
          dissent: 0,
          agents: [
            { name: "QUANTORA", vote: q.direction, confidence: q.confidence },
          ],
        };
      }
      // GainzAlgo auto-trade — buy/sell signals detected on the GainzAlgo
      // charts drive entries when ON. Uses the last published GainzAlgo
      // signal (from the chart) as the entry source.
      if (gainzalgoAutoRef.current) {
        const g = getGainzAutoSignal();
        if (!g || (g.direction !== "BUY" && g.direction !== "SELL")) return;
        // Drop stale signals — never trade on a chart signal that stopped
        // updating (older than 10 minutes).
        if (Date.now() - g.time * 1000 > 10 * 60 * 1000) {
          setGainzAutoSignal(null);
          return;
        }
        // Never fire twice on the same published signal.
        if (adoptedGainzSignalTimeRef.current === g.time) return;
        adoptedGainzSignalTimeRef.current = g.time;
        sig = {
          direction: g.direction,
          consensus: g.confidence,
          dissent: 0,
          agents: [
            { name: "GAINZALGO", vote: g.direction, confidence: g.confidence },
          ],
        };
      }
      if (!sig || sig.direction === "HOLD") return;
      // Standby gate: the machine holds until the neural network's verdict
      // (NN second option + NLP-calibrated consensus, floored at 70) clears
      // the trade gate. When the confidence guide is OFF, the gate is
      // bypassed — any consensus is accepted. The bar is clamped to the scale
      // ceiling (effectiveTradeGate), the same rule the engine applied, so
      // settings of 98/99 stay reachable.
      if (
        confidenceGuideEnabledRef.current &&
        sig.consensus < effectiveTradeGate(thresholdRef.current)
      ) {
        return;
      }
      // Realized context for the adaptive gates below (booster, dissent,
      // spike, payout): the offered payout for the active timeframe/pair and
      // the live volatility ratio. Declared BEFORE every gate that logs a
      // hold so no recorder can touch them before initialization.
      const payout = payoutForTimeframeIndex(
        Math.max(0, TIMEFRAMES.findIndex((t) => t.id === tf.id)),
        pairRef.current,
      );
      const vol = volatilityRatioOf(marketRef.current?.history ?? []);
      // Win-Rate Booster gates (auto executions only, holds are logged):
      //  1) Loss-streak circuit breaker — standby during cooldown, then
      //     re-arm only on a 90%+ signal until a win resets the streak.
      //  2) Realized-band execution lock — the machine only trades NLP bands
      //     the operator's OWN settled history has proven (≥ target win rate,
      //     ≥5 settled trades), and never below the configured minimum band.
      //  SINGLE-WINNER OVERRIDE: the agent with the highest composite
      //     (winRate×0.4 + confidence×0.6) clears both gates when ON or OFF.
      if (boosterEnabledRef.current) {
        const ctx = boosterContextRef.current;
        if (ctx) {
          // Find the top agent by confidence from the live board
          const currentBoard = boardRef.current;
          const directional = currentBoard.filter((a) => a.vote !== "HOLD" && a.name !== "NEURAL_NETWORK");
          const topConfidence = directional.length > 0
            ? Math.max(...directional.map((a) => a.confidence))
            : 0;
          // If the top agent's confidence is high enough (≥75), it clears both
          // gates — but only while the board supplies the entry. A Quantora
          // entry is not the board's call, so the board's strongest vote must
          // not waive the operator's loss-streak breaker for it.
          if (!quantoraAutoRef.current && topConfidence >= 75) {
            // Top agent clears the booster gate — proceed to trade
          } else {
            const breaker = breakerGateCheck(ctx.breaker, sig.consensus);
            if (breaker.blocked) {
              recordHold("booster", sig, payout, minPayoutRef.current, vol);
              return;
            }
            const lock = bandLockCheck(
              sig.consensus,
              boosterMinBandRef.current,
              ctx.bandStats,
            );
            if (lock.blocked) {
              recordHold("booster", sig, payout, minPayoutRef.current, vol);
              return;
            }
          }
        }
      }
      // Dissent gate — ADAPTIVE: even a cleared consensus is held when too
      // much agent weight opposes the winning direction. The cap scales with
      // live volatility (choppy markets tighten it, calm markets loosen it),
      // so a split board is held for a clearer read exactly when the market
      // is noisiest. Every hold is logged + persisted as a guard event.
      if (sig.dissent > adaptiveMaxDissent(maxDissentRef.current, vol)) {
        recordHold("dissent", sig, payout, minPayoutRef.current, vol);
        return;
      }
      // Strike-ahead spike guard — hold entries when live volatility spikes
      // above the configured threshold, so the machine waits for the spike to
      // settle before risking a trade. Logged + persisted as a guard hold.
      if (spikeGuardRef.current && vol > spikeVolThresholdRef.current) {
        recordHold("spike", sig, payout, minPayoutRef.current, vol);
        return;
      }
      // Band guard — a move that ends inside the spread loses on a binary
      // ticket, and the measured losing windows were the ones whose normal
      // candle could not clear the spread. Hold those windows.
      const band = bandGuardCheck(m?.history ?? [], pair, tf.seconds);
      if (band.blocked) {
        pendingPullbackRef.current = null;
        setPullbackState(null);
        recordHold("band", sig, payout, minPayoutRef.current, vol);
        return;
      }
      const acc = accountRef.current;
      if (!acc) return;
      // Feed-mode gate — simulated trades only on the local demo account;
      // live trades only on synchronously connected broker accounts.
      const feedGate = feedGateErrorFor(acc);
      if (feedGate) {
        toast.error(feedGate);
        return;
      }
      // Balance check runs against the volume-scaled stake the placement will
      // actually use — the machine never pauses on the configured amount when
      // volatility has already shrunk the real risk.
      const amount = effectiveRiskRef.current;
      if (acc.balance < amount) {
        toast.error("Insufficient balance — bot paused.");
        setRunning(false);
        void upsert({ running: false }).catch(() => {});
        return;
      }
      // Subscription access gate — pause auto-trading when subscription expired.
      if (subscriptionAccess && !subscriptionAccess.hasAccess) {
        setRunning(false);
        void upsert({ running: false }).catch(() => {});
        return;
      }
      // Payout guard — ADAPTIVE: hold when the offered payout is below the
      // minimum acceptable risk/reward. The minimum scales with live
      // volatility (choppy markets demand a higher payout, calm ones accept
      // a lower one), and the effective minimum is what gets logged +
      // persisted so the guard analytics stay honest. A chime + toast
      // (throttled to once per 30s) surface holds unless alerts are muted.
      const effectiveMin = adaptiveMinPayout(minPayoutRef.current, vol);
      if (payout < effectiveMin) {
        const nowT = recordHold("payout", sig, payout, effectiveMin, vol);
        if (alertsEnabledRef.current && nowT - lastGuardAlertRef.current >= 30_000) {
          lastGuardAlertRef.current = nowT;
          playGuardAlertSound();
          toast.warning(
            `Payout guard — ${sig.direction} ${pairRef.current} setup held: payout ~${payout}% is below your ${effectiveMin}% minimum.`,
          );
        }
        return;
      }
      // Execution mechanism follows the mode:
      // - MANUAL → automated PHYSICAL click on the real BUY/SELL button
      //   (dispatches a genuine click event, identical to a human tap).
      // - AUTO  → automated NON-PHYSICAL click (direct programmatic call).
      if (modeRef.current === "manual") {
        const target =
          sig.direction === "BUY" ? buyBtnRef.current : sellBtnRef.current;
        if (target && !target.disabled) {
          target.click();
          toast(
            `Machine click — ${sig.direction} ${pairRef.current} · ${sig.consensus}% consensus (physical)`,
          );
        }
        return;
      }
      // Pullback entry (auto only, operator toggle) — do not chase. Arm a
      // limit 0.5x the trigger candle's range against the side and fill only
      // if price comes back within 5 candles. The scheme measured positive on
      // the 60/180/300 s expiries out of sample; a longer expiry keeps the
      // direct entry, and OFF keeps the direct entry everywhere.
      if (!pending && pullbackArmed(pullbackEntryRef.current, tf.seconds)) {
        const trigger = m?.history[m.history.length - 1];
        const level = trigger ? pullbackLevel(trigger, sig.direction as Direction) : null;
        if (trigger && level != null) {
          const expiresAt = Date.now() + PULLBACK_WAIT_CANDLES * tf.seconds * 1000;
          pendingPullbackRef.current = {
            side: sig.direction as Direction,
            level,
            signal: sig,
            pair,
            timeframeId: tf.id,
            triggerTime: trigger.time,
            expiresAt,
          };
          setPullbackState({
            side: sig.direction as Direction,
            level,
            expiresAt,
          });
          toast(
            `Pullback armed — ${sig.direction} ${pair} waits for a 0.5× retrace (up to ${PULLBACK_WAIT_CANDLES} candles).`,
          );
          return;
        }
      }
      pendingPullbackRef.current = null;
      setPullbackState(null);
      placingRef.current = true;
      setPlacing(true);
      try {
        const { tradeId } = await place({
          accountId: acc._id,
          pair: pairRef.current ?? TRADE_PAIR,
          direction: sig.direction as Direction,
          amount,
          expirySeconds: tf.seconds,
          confidence: sig.consensus,
          dissent: sig.dissent,
          payoutPct: payout,
          agents: sig.agents.map((a) => ({
            name: a.name,
            vote: a.vote,
            confidence: a.confidence,
          })),
          entryPrice: marketRef.current?.price,
          entryVolatility: volatilityRatioOf(marketRef.current?.history ?? []),
          mode: "auto", // non-physical programmatic execution
        });
        biasRef.current = {
          tradeId,
          direction: sig.direction as Direction,
          confidence: sig.consensus,
        };          // One-click trade-through: with auto-route on, the EXACT ticket the
          // machine placed is routed to the broker ledger automatically — the
          // operator only confirms inside the cabinet.
          if (autoRouteRef.current) {
            void routeToBroker({
              broker: acc.broker,
              brokerLabel:
                BROKERS.find((b) => b.id === acc.broker)?.label ??
                acc.broker.toUpperCase(),
              pair: pairRef.current,
              direction: sig.direction as Direction,
              amount,
              payoutPct: payout,
              expirySeconds: tf.seconds,
            }).catch(() => {});
            // Overlay Bridge — trades.place() already created the broker action
            // atomically with the trade. No separate dispatchBrokerAction needed
            // for overlay-based brokers (Pocket Option, Quotex, etc.).
            // Bridge-server brokers (InstaForex, Headway) still need a dispatch
            // so the bridge server can forward the action to the external system.
            if (acc.broker === "instaforex") {
            // Forward to EA Bridge for InstaForex MT4/5 execution
            void (async () => {
              try {
                const { actionId } = await dispatchBrokerAction({
                  type: "placeTrade",
                  broker: acc.broker,
                  payload: {
                    direction: sig.direction as Direction,
                    amount,
                    payoutPct: payout,
                    expirySeconds: tf.seconds,
                    timeframe: tf.id,
                    pair: pairRef.current,
                    accountType: acc.accountType,
                  },
                });
                void forwardToEaBridge({ actionId }).catch((e: unknown) =>
                  console.warn("EA bridge forward failed", e),
                );
              } catch {
                // Bridge dispatch failure is non-critical for the terminal.
              }
            })();
          } else {
            // Headway — forward to Playwright Bridge
            void (async () => {
              try {
                const { actionId } = await dispatchBrokerAction({
                  type: "placeTrade",
                  broker: acc.broker,
                  payload: {
                    direction: sig.direction as Direction,
                    amount,
                    payoutPct: payout,
                    expirySeconds: tf.seconds,
                    timeframe: tf.id,
                    pair: pairRef.current,
                    accountType: acc.accountType,
                  },
                });
                void forwardToHeadwayBridge({ actionId }).catch((e: unknown) =>
                  console.warn("Headway bridge forward failed", e),
                );
              } catch {
                // Bridge dispatch failure is non-critical for the terminal.
              }
            })();
          }
        }
        toast(
          `${pending ? "Pullback fill" : "Auto entry"} — ${sig.direction} ${pairRef.current} · $${amount.toFixed(2)} · ${sig.consensus}% consensus`,
        );
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Failed to place auto trade.");
      } finally {
        placingRef.current = false;
        setPlacing(false);
      }
    };

    const id = window.setInterval(async () => {
      if (cancelled) return;
      const t = Date.now();
      const open = openTradeRef.current;

      // Settle a due trade. In LIVE mode the outcome is decided by the REAL
      // price against the entry strike — a fresh tick is polled first and no
      // synthetic bias is applied, so demo/live balances track genuine market
      // movement. In simulated mode the outcome candle is generated with bias.
      if (open && t >= open.settleAt) {
        const m = marketRef.current;
        if (!m) return;
        // DEMO and LIVE both settle against the genuine market: a fresh tick
        // is polled first and no synthetic bias is applied, so the matched
        // demo/live balances track real price movement.
        if (feedModeRef.current === "live" || feedModeRef.current === "demo") {
          await pollLivePrice();
        }
        const bias =
          biasRef.current && biasRef.current.tradeId === open._id
            ? biasRef.current
            : { direction: open.direction, confidence: open.confidence };
        m.next(bias);
        biasRef.current = null;
        setCandles(m.history.slice());
        // The SERVER decides the outcome — the client never names it. Live and
        // demo settle against a server-fetched close price vs a strike the
        // server captured at open; the synthetic feed settles from a seed the
        // server drew at placement. If the server cannot verify yet (price or
        // strike unavailable), the trade stays open and this loop retries on
        // the next tick instead of guessing.
        let settled: { won: boolean; result: number };
        try {
          const res = await settle({ tradeId: open._id });
          if (!res.ok) {
            if (res.reason !== "already settled" && res.reason !== "too early") {
              console.warn(`Settlement deferred: ${res.reason}`);
            }
            return;
          }
          settled = { won: res.won, result: res.result };
        } catch (e) {
          console.error("Settle failed", e);
          return;
        }
        const { won, result } = settled;
        const lost = won ? 0 : Math.abs(result);
        setLastResult({
          won,
          profit: result,
          amount: open.amount,
          direction: open.direction,
          at: t,
          pair: open.pair,
        });
        // Outcome chime — rising triad on a win, descending pair on a loss.
        if (alertsEnabledRef.current) {
          if (won) playWinSound();
          else playLossSound();
        }
        toast[won ? "success" : "error"](
          `${won ? "WIN" : "LOSS"} — ${open.direction} ${pairRef.current} · ${
            won ? `+$${result.toFixed(2)}` : `−$${lost.toFixed(2)}`
          }`,
        );
        nextCycleRef.current =
          t + demoSettleDelayMs(timeframeRef.current.seconds);
        setCycleAt(nextCycleRef.current);
        setNewsHaltId(
          newsFilterRef.current
            ? (getHaltedByNews(getNewsForToday(t), t)?.id ?? null)
            : null,
        );
        recompute();
        await maybeAutoPlace();
        return;
      }

      // Periodic cycle: advance the market and refresh the signal.
      if (t >= nextCycleRef.current) {
        const m = marketRef.current;
        if (!m) return;
        m.next(null);
        setCandles(m.history.slice());
        nextCycleRef.current =
          t + demoSettleDelayMs(timeframeRef.current.seconds);
        setCycleAt(nextCycleRef.current);
        setNewsHaltId(
          newsFilterRef.current
            ? (getHaltedByNews(getNewsForToday(t), t)?.id ?? null)
            : null,
        );
        recompute();
        await maybeAutoPlace();
      }
    }, 250);

    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?._id, openTrade?._id, mode, running, timeframeId]);

  // --- Actions -------------------------------------------------------------
  const selectBroker = useCallback(
    (b: BrokerId) => {
      setBrokerState(b);
      if (user) void ensure({ broker: b });
      persist({ broker: b });
      // A selected broker runs on the real-time gold feed — DEMO when the
      // demo account is active (auto-flips to SIMULATED until its balance is
      // matched, then to DEMO the moment the sync lands), LIVE when the live
      // account is active.
      setFeedMode(accountType === "demo" ? "simulated" : "live");
      // Overlay Bridge — command the new broker's cabinet to select the v1
      // pair (Gold OTC) so the cabinet matches the terminal's asset.
      void dispatchBrokerAction({
        type: "selectAsset",
        broker: b,
        payload: { pair: pairRef.current },
      }).catch(() => {});
    },
    [user, ensure, persist, setFeedMode, dispatchBrokerAction, accountType],
  );

  const setAccountType = useCallback((t: AccountType) => {
    setAccountTypeState(t);
  }, []);

  const changeTimeframe = useCallback(
    (id: TimeframeId) => {
      setTimeframeIdState(id);
      persist({ timeframe: id });
      // Overlay Bridge — command the cabinet to select the SAME timeframe so
      // the expiry on the broker layer always mirrors the terminal.
      const tf = TIMEFRAMES.find((t) => t.id === id);
      if (tf) {
        void dispatchBrokerAction({
          type: "selectTimeframe",
          broker,
          payload: { timeframe: id, expirySeconds: tf.seconds },
        }).catch(() => {});
      }
    },
    [persist, broker, dispatchBrokerAction],
  );

  const placeTrade = useCallback(
    async (direction: Direction) => {
      const acc = accountRef.current;
      if (!acc) {
        toast.error("No connected account — connect a broker first.");
        return;
      }
      // Feed-mode gate — simulated trades only on the local demo account;
      // live trades only on synchronously connected broker accounts.
      const feedGate = feedGateErrorFor(acc);
      if (feedGate) {
        toast.error(feedGate);
        return;
      }
      // Stale-quote guard — a live price that stopped updating is not a real
      // entry price, so a manual click is held until the feed recovers.
      const staleAge = marketRef.current?.quoteAgeMs?.();
      if (staleAge != null && staleAge > LIVE_QUOTE_STALE_MS) {
        toast.error(
          `Stale quote — the live price is ${Math.round(staleAge / 1000)}s old. ${direction} held until the feed updates.`,
        );
        return;
      }
      if (placingRef.current) return;
      // Volume-scaled stake — choppy markets shrink the amount (never above
      // the user's configured risk); calm markets keep the full stake.
      const amount = effectiveRiskRef.current;
      if (!amount || amount < 1) {
        toast.error("Minimum risk amount is $1.");
        return;
      }
      if (openTradeRef.current) {
        toast.error("One trade at a time — an open trade is still running.");
        return;
      }
      if (
        dailyOrderBudgetEnabledRef.current &&
        ordersTodayRef.current >= dailyOrderLimitRef.current
      ) {
        toast.error(
          `Daily order budget reached (${dailyOrderLimitRef.current} today) — raise it in Trade Execution or turn the budget off to keep trading.`,
        );
        return;
      }
      if (acc.balance < amount) {
        toast.error("Insufficient balance for this trade.");
        return;
      }
      // Subscription access gate — block trades when the subscription plan has expired.
      if (subscriptionAccess && !subscriptionAccess.hasAccess) {
        toast.error(
          subscriptionAccess.reason === "expired"
            ? "Your subscription has expired. Contact the operator to renew."
            : subscriptionAccess.reason === "blocked"
              ? "Your access has been blocked by the operator."
              : "Access denied — please check your subscription status.",
        );
        return;
      }
      const tf = timeframeRef.current;
      const payout = payoutForTimeframeIndex(
        Math.max(0, TIMEFRAMES.findIndex((t) => t.id === tf.id)),
        pairRef.current,
      );
      // Payout guard — manual entries are held on poor risk/reward too, and on
      // the SAME volatility-adaptive minimum the auto loop gates on (the raw
      // setting alone would let a manual click through a hold the machine
      // itself would refuse).
      const manualVol = volatilityRatioOf(marketRef.current?.history ?? []);
      const manualMin = adaptiveMinPayout(minPayoutRef.current, manualVol);
      if (payout < manualMin) {
        toast.error(
          `Payout guard — current payout ~${payout}% is below your ${manualMin}% minimum (vol ${manualVol.toFixed(2)}×). Pick a longer timeframe or lower the guard.`,
        );
        return;
      }
      // Bull/bear clock late guard — a manual click is held only when the
      // clock marks the market as LATE (reversal risk above the cap). A
      // neutral or weak clock never blocks the trader.
      const clockNow = bullBearClock(marketRef.current?.history ?? []);
      if (clockLate(clockNow)) {
        toast.error(
          `Bull/bear clock late — ${direction} held: ${clockNow.phase} pressure ${clockNow.pressure >= 0 ? "+" : ""}${clockNow.pressure}, reversal risk ${clockNow.reversalRisk}% above the cap.`,
        );
        return;
      }
      // Quintet confluence guard — a manual entry is held only when the
      // 5-indicator panel (MA · MACD · Vortex · Stochastic · CCI) reads the
      // OPPOSITE direction conclusively (≥3 of 5 with dominant weight).
      // An inconclusive panel never blocks a manual entry.
      const q = quintetVerdict(marketRef.current?.history ?? []);
      if (q.conclusive && q.direction !== direction) {
        const names = q.indicators
          .filter((i) => i.vote === q.direction)
          .map((i) => i.label)
          .join(", ");
        toast.error(
          `Quintet guard — ${direction} held: ${q.agreement}/5 indicators (${names}) read ${q.direction} on the active feed.`,
        );
        return;
      }
      placingRef.current = true;
      setPlacing(true);
      const sig = signalRef.current;
      const follow = !!sig && sig.consensus >= 60;
      const biasDir = follow ? (sig.direction as Direction) : direction;
      const biasConf = follow ? sig.consensus : 50;
      try {
        const { tradeId } = await place({
          accountId: acc._id,
          pair: pairRef.current ?? TRADE_PAIR,
          direction,
          amount,
          expirySeconds: tf.seconds,
          confidence: biasConf,
          dissent: sig?.dissent ?? 0,
          payoutPct: payout,
          agents: sig
            ? sig.agents.map((a) => ({
                name: a.name,
                vote: a.vote,
                confidence: a.confidence,
              }))
            : [],
          entryPrice: marketRef.current?.price,
          entryVolatility: volatilityRatioOf(marketRef.current?.history ?? []),
          mode: "manual", // physical click execution
        });
        biasRef.current = { tradeId, direction: biasDir, confidence: biasConf };
        // One-click trade-through: with auto-route on, the EXACT ticket the
        // machine placed is routed to the broker ledger automatically — the
        // operator only confirms inside the cabinet.
        if (autoRouteRef.current) {
          // --- Broker-specific routing ---
          // InstaForex EA Bridge: TCP → MQL5 Expert Advisor → MT4/5
          // Headway Playwright Bridge: Playwright → hw.online web platform
          // All other binary option brokers: Overlay Bridge (Violentmonkey)
          if (
            acc.broker === "instaforex" ||
            acc.broker === "headway"
          ) {
            try {
              const { actionId } = await dispatchBrokerAction({
                type: "placeTrade",
                broker: acc.broker,
                payload: {
                  direction,
                  amount,
                  payoutPct: payout,
                  expirySeconds: tf.seconds,
                  pair: pairRef.current,
                  accountType: acc.accountType,
                },
              });
              // Route to the appropriate bridge server
              if (acc.broker === "instaforex") {
                void forwardToEaBridge({ actionId }).catch((e) =>
                  console.warn("EA bridge forward failed", e),
                );
              } else {
                // Compute SL/TP from consensus for Headway CFD execution
                const sig = signalRef.current;
                const entryP = marketRef.current?.price ?? 0;
                const tfSec = tf.seconds;
                const volR = volatilityRatio;
                let slVal: number | undefined;
                let tpVal: number | undefined;
                if (sig && sig.consensus >= 60 && entryP > 0) {
                  const pairAtr = getPairConfig(pairRef.current).atrByTimeframe;
                  const tfIdx = tfSec <= 10 ? 0 : tfSec <= 30 ? 1 : tfSec <= 60 ? 2 : tfSec <= 180 ? 3 : tfSec <= 300 ? 4 : 5;
                  const baseATR = pairAtr[tfIdx];
                  const atr = baseATR * Math.max(0.8, volR);
                  const cm = sig.consensus >= 90 ? 1.0 : sig.consensus >= 80 ? 1.2 : 1.5;
                  const slPips = atr * 1.2 * cm;
                  const tpPips = atr * 2.0 * (2 - cm);
                  if (sig.direction === "BUY") {
                    slVal = Math.round((entryP - slPips) * 100) / 100;
                    tpVal = Math.round((entryP + tpPips) * 100) / 100;
                  } else {
                    slVal = Math.round((entryP + slPips) * 100) / 100;
                    tpVal = Math.round((entryP - tpPips) * 100) / 100;
                  }
                }
                void forwardToHeadwayBridge({ actionId, stopLoss: slVal, takeProfit: tpVal }).catch((e) =>
                  console.warn("Headway bridge forward failed", e),
                );
              }
            } catch {
              // Bridge dispatch failure is non-critical for the terminal.
            }
          } else {
            void routeToBroker({
              broker: acc.broker,
              brokerLabel:
                BROKERS.find((b) => b.id === acc.broker)?.label ??
                acc.broker.toUpperCase(),
              pair: pairRef.current,
              direction,
              amount,
              payoutPct: payout,
              expirySeconds: tf.seconds,
            }).catch(() => {});
            // trades.place() already created the broker action atomically with
            // the trade — no separate dispatchBrokerAction needed for overlay-based
            // brokers (Pocket Option, Quotex, etc.).
          }
        }
        toast(
          `Trade opened — ${direction} ${pairRef.current} · $${amount.toFixed(2)} · ${tf.label}` +
            (follow ? ` · ${sig.consensus}% consensus` : " · manual"),
        );
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Failed to open trade.");
      } finally {
        placingRef.current = false;
        setPlacing(false);
      }
    },
    [
      place,
      routeToBroker,
      dispatchBrokerAction,
      forwardToEaBridge,
      forwardToHeadwayBridge,
      subscriptionAccess,
      volatilityRatio,
    ],
  );

  const resetBalance = useCallback(() => {
    const acc = accountRef.current;
    if (!acc) return;
    void resetAccount({ accountId: acc._id })
      .then(() => toast("Balance reset to the starting amount."))
      .catch(() => {});
  }, [resetAccount]);

  // Match a demo/live balance to the value shown in the connected broker's
  // cabinet. Binary brokers expose no balance API, so this manual sync is the
  // real path to make the ledger correspond with the broker account — the
  // terminal tracks P&L on top of the broker-matched number from then on.
  const setAccountBalance = useCallback(
    (accountId: Id<"accounts">, value: number) => {
      void setBalance({ accountId, balance: value })
        .then(() => toast("Balance synced to match your broker ledger."))
        .catch(() => {});
    },
    [setBalance],
  );

  return {
    accounts,
    trades,
    // Overlay Bridge — the live broker-command feed (pending → acknowledged
    // → done/failed) that the trade-through + balance-bridge UIs render.
    brokerActions,
    selectedAccount,
    openTrade,
    settingsDoc,
    broker,
    accountType,
    timeframeId,
    timeframe,
    timeframeIndex,
    riskAmount,
    mode,
    strategyId,
    confidenceGate,
    confidenceByBroker,
    confidenceByTimeframe,
    changeConfidenceGate,
    running,
    threshold,
    payoutPct,
    candles,
    signal,
    bullClock,
    now,
    cycleAt,
    lastResult,
    placing,
    buyBtnRef,
    sellBtnRef,
    registerBuyBtn,
    registerSellBtn,
    setAccountBalance,
    pair: pairState,
    changePair: (p: string) => {
      pairRef.current = p;
      setPairState(p);
      persist({ pair: p });
      void dispatchBrokerAction({
        type: "selectAsset",
        broker,
        payload: { pair: p },
      }).catch(() => {});
    },
    selectBroker,
    setAccountType,
    changeTimeframe,
    changeRiskAmount,
    changeMode,
    changeStrategy,
    toggleRunning,
    placeTrade,
    resetBalance,
    signalLog,
    liveEnabled,
    liveMeta,
    liveVotes,
    toggleLiveBrain,
    refreshLiveBrain,
    gateway,
    setGateway,
    sessionsEnabled,
    enabledSessions,
    toggleSessionsGate,
    toggleSessionId,
    newsFilterEnabled,
    toggleNewsFilter,
    newsHaltId,
    feedMode,
    setFeedMode,
    telegramSignal,
    liveFeedStatus,
    ordersToday,
    dailyOrderBudgetEnabled,
    dailyOrderLimit,
    changeDailyOrderLimit,
    toggleDailyOrderBudget,
    minPayout,
    changeMinPayout,
    alertsEnabled,
    toggleAlerts,
    playbackSpeed,
    changePlaybackSpeed,
    historyModeFilter,
    changeHistoryModeFilter,
    maxDissent,
    maxDissentByBroker,
    maxDissentByTimeframe,
    changeMaxDissent,
    spikeGuardEnabled,
    spikeVolThreshold,
    toggleSpikeGuard,
    changeSpikeVolThreshold,
    reminderDelayMinutes,
    reminderDelayByBroker,
    changeReminderDelay,
    autoRoute,
    setAutoRoute,
    toggleAutoRoute,
    // Live volatility-adaptive readout — the effective caps the machine gates
    // on this tick (user settings scaled by the current volatility ratio).
    volatilityRatio,
    effectiveMaxDissent,
    effectiveMinPayout,
    effectiveRiskAmount,
    // Entry guards — the operator toggle plus the live state both guards read.
    pullbackEntryEnabled,
    togglePullbackEntry,
    bandGuard: bandGuardState,
    // Quantora — the app's own contract engine. `quantora` is its live board;
    // the switch makes its Rise/Fall read the auto entry source.
    quantora: quantoraState,
    quantoraAutoEnabled,
    toggleQuantoraAuto,
    gainzalgoAutoEnabled,
    toggleGainzalgoAuto,
    // OFF hides a limit that was armed before the switch flipped.
    pullback: running && pullbackEntryEnabled ? pullbackState : null,
    resetToday,
    guardLog,
    pnlToday,
    dailyTarget,
    changeDailyTarget,
    dailyStop,
    changeDailyStop,
    sessionLimitHit,
    guardSavings,
    subscriptionAccess: subscriptionAccess ?? null,
    confidenceGuideEnabled,
    toggleConfidenceGuide,
    scanMode,
    changeScanMode,
    boosterEnabled,
    boosterMinBand,
    boosterContext,
    toggleBooster,
    changeBoosterMinBand,
    agentBoardDisplay,
    // 3 autonomous bots
    botResults,
    tgBotGate,
    setTgBotGate,
    nnBotGate,
    setNnBotGate,
    aiBotGate,
    setAiBotGate,
    tgBotWinRate,
    setTgBotWinRate,
    nnBotWinRate,
    setNnBotWinRate,
    aiBotWinRate,
    setAiBotWinRate,
    allTelegramChannels,
    customTgUrls,
    addCustomTgUrl,
    removeCustomTgUrl,
    TELEGRAM_CHANNELS,
  };
}

export type TradingTerminal = ReturnType<typeof useTradingTerminal>;
