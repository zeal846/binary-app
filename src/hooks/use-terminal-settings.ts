import {
  DEFAULT_SETTINGS,
  MAX_DAILY_ORDER_LIMIT,
  MIN_DAILY_ORDER_LIMIT,
  clampHistoryModeFilter,
  clampMaxDissent,
  clampPlaybackSpeed,
  clampReminderDelay,
  clampScanMode,
  clampSpikeVolThreshold,
  clampToConfidenceGuide,
  confidenceContextKey,
  resolveConfidenceGate,
  resolveMaxDissent,
} from "@/convex/lib/constants";
import type { BrokerId, ScanMode } from "@/convex/lib/constants";
import type {
  HistoryModeFilter,
  Mode,
  SettingsPatch,
} from "@/hooks/terminal-types";
import { round2 } from "@/lib/terminal-stats";
import { DEFAULT_STRATEGY, STRATEGIES } from "@/lib/trading-utils";
import type { StrategyId } from "@/lib/trading-utils";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

/** Settings refs owned by the parent terminal hook (rules: refs stay local). */
interface SettingsRefs {
  runningRef: { current: boolean };
  dailyOrderBudgetEnabledRef: { current: boolean };
  dailyOrderLimitRef: { current: number };
  minPayoutRef: { current: number };
  alertsEnabledRef: { current: boolean };
  dailyTargetRef: { current: number };
  dailyStopRef: { current: number };
  sessionLimitHitRef: { current: "target" | "stop" | null };
}

interface SettingsHookProps extends SettingsRefs {
  /** Signed-in user — persistence is skipped when null/undefined. */
  user: { _id?: unknown } | null | undefined;
  /** Convex settings upsert mutation. */
  upsert: (patch: SettingsPatch) => Promise<unknown>;
  /** Active broker — per-broker guide memory keys off this. */
  broker: BrokerId;
  /** Active timeframe — per-timeframe guide memory keys off this. */
  timeframe: string;
}

/**
 * Settings subsystem of the trading terminal: owns the persisted knob state
 * (risk, mode, strategy, running, payout guard, alerts, daily budget, target /
 * stop), the ref-sync effects, the persist plumbing and every change* setter.
 */
export function useTerminalSettings({
  user,
  upsert,
  broker,
  timeframe,
  runningRef,
  dailyOrderBudgetEnabledRef,
  dailyOrderLimitRef,
  minPayoutRef,
  alertsEnabledRef,
  dailyTargetRef,
  dailyStopRef,
  sessionLimitHitRef,
}: SettingsHookProps) {
  const [riskAmount, setRiskAmount] = useState<number>(DEFAULT_SETTINGS.riskAmount);
  const [mode, setMode] = useState<Mode>(DEFAULT_SETTINGS.mode);
  const [strategyId, setStrategyId] = useState<StrategyId>(DEFAULT_STRATEGY);
  const [confidenceGate, setConfidenceGate] = useState<number>(
    DEFAULT_SETTINGS.confidenceGate,
  );
  // Per-broker guide memory — each connected broker keeps its own gate, so
  // switching brokers restores the last gate used for that broker.
  const [confidenceByBroker, setConfidenceByBroker] = useState<
    Record<string, number>
  >({});
  const confidenceByBrokerRef = useRef<Record<string, number>>({});
  // Per-timeframe guide memory — keyed `${broker}:${timeframe}`, each broker ×
  // timeframe context keeps its own gate (resolved before the broker default).
  const [confidenceByTimeframe, setConfidenceByTimeframe] = useState<
    Record<string, number>
  >({});
  const confidenceByTimeframeRef = useRef<Record<string, number>>({});
  // ON/OFF toggle for the confidence consensus guide — when OFF, the guide
  // is bypassed and all consensus levels are accepted.
  const [confidenceGuideEnabled, setConfidenceGuideEnabled] = useState<boolean>(
    DEFAULT_SETTINGS.confidenceGuideEnabled,
  );
  const [running, setRunning] = useState(true);
  // Daily order budget toggle — ON by default. While ON the machine holds at
  // `dailyOrderLimit` (floor 3, no practical ceiling); when OFF it is
  // unlimited for the day (no executions are ever blocked by the budget).
  const [dailyOrderBudgetEnabled, setDailyOrderBudgetEnabled] = useState<boolean>(
    DEFAULT_SETTINGS.dailyOrderBudgetEnabled,
  );
  const [dailyOrderLimit, setDailyOrderLimit] = useState<number>(
    DEFAULT_SETTINGS.dailyOrderLimit,
  );
  const [minPayout, setMinPayout] = useState<number>(DEFAULT_SETTINGS.minPayout);
  const [alertsEnabled, setAlertsEnabled] = useState<boolean>(
    DEFAULT_SETTINGS.alertsEnabled,
  );
  // Analytics pipeline playback speed (0.5 | 1 | 2) — persisted per user.
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(
    DEFAULT_SETTINGS.playbackSpeed,
  );
  // Trade-history mode filter (all | auto | manual) — persisted per user.
  const [historyModeFilter, setHistoryModeFilter] =
    useState<HistoryModeFilter>(DEFAULT_SETTINGS.historyModeFilter);
  // Scan mode (dissemble | ensemble) — dissemble is ALWAYS the default for
  // both manual and auto trade modes. The neural network intelligence
  // arbitrates every execution under this mode + the trade gate.
  const [scanMode, setScanMode] = useState<ScanMode>(DEFAULT_SETTINGS.scanMode);
  // Dissent guard — hold when this % of agent weight opposes the winner.
  const [maxDissent, setMaxDissent] = useState<number>(DEFAULT_SETTINGS.maxDissent);
  // Per-broker dissent memory — each connected broker keeps its own cap, so
  // switching brokers restores the last cap used for that broker.
  const [maxDissentByBroker, setMaxDissentByBroker] = useState<
    Record<string, number>
  >({});
  const maxDissentByBrokerRef = useRef<Record<string, number>>({});
  // Per-timeframe dissent memory — keyed `${broker}:${timeframe}`, each broker
  // × timeframe context keeps its own cap (resolved before the broker default).
  const [maxDissentByTimeframe, setMaxDissentByTimeframe] = useState<
    Record<string, number>
  >({});
  const maxDissentByTimeframeRef = useRef<Record<string, number>>({});
  // Strike-ahead spike guard — hold entries when live volatility spikes above
  // the configured threshold, so the machine waits for the spike to settle.
  const [spikeGuardEnabled, setSpikeGuardEnabled] = useState<boolean>(
    DEFAULT_SETTINGS.spikeGuardEnabled,
  );
  const spikeGuardRef = useRef<boolean>(DEFAULT_SETTINGS.spikeGuardEnabled);
  const [spikeVolThreshold, setSpikeVolThreshold] = useState<number>(
    DEFAULT_SETTINGS.spikeVolThreshold,
  );
  const spikeVolThresholdRef = useRef<number>(DEFAULT_SETTINGS.spikeVolThreshold);
  // Pullback entry — arm a 0.5× retrace limit on 60–300 s expiries instead of
  // chasing the trigger close. OFF keeps the direct entry on every expiry.
  const [pullbackEntryEnabled, setPullbackEntryEnabled] = useState<boolean>(
    DEFAULT_SETTINGS.pullbackEntryEnabled,
  );
  const pullbackEntryRef = useRef<boolean>(DEFAULT_SETTINGS.pullbackEntryEnabled);
  // Quantora auto-trade — when ON the app's own Rise/Fall engine is the bot's
  // entry source; OFF keeps the 17-agent board in charge.
  const [quantoraAutoEnabled, setQuantoraAutoEnabled] = useState<boolean>(
    DEFAULT_SETTINGS.quantoraAutoEnabled,
  );
  const quantoraAutoRef = useRef<boolean>(DEFAULT_SETTINGS.quantoraAutoEnabled);
  // GainzAlgo auto-trade — buy/sell signals from GainzAlgo charts drive entries.
  const [gainzalgoAutoEnabled, setGainzalgoAutoEnabled] = useState<boolean>(
    DEFAULT_SETTINGS.gainzalgoAutoEnabled,
  );
  const gainzalgoAutoRef = useRef<boolean>(DEFAULT_SETTINGS.gainzalgoAutoEnabled);
  // Reset-today anchor: when > 0, today's P&L / order-budget window starts here.
  const [sessionStartAt, setSessionStartAt] = useState(0);
  const [dailyTarget, setDailyTarget] = useState<number>(
    DEFAULT_SETTINGS.dailyTarget,
  );
  const [dailyStop, setDailyStop] = useState<number>(DEFAULT_SETTINGS.dailyStop);
  // Which session bound (target / stop) paused the bot, if any.
  const [sessionLimitHit, setSessionLimitHit] = useState<"target" | "stop" | null>(
    null,
  );
  // Unconfirmed routed-ticket reminder delay — global default (minutes) plus
  // a per-broker override map, so each connected broker reminds at its own
  // pace before the cron emails the ticket owner.
  const [reminderDelayMinutes, setReminderDelayMinutes] = useState<number>(
    DEFAULT_SETTINGS.reminderDelayMinutes,
  );
  const [reminderDelayByBroker, setReminderDelayByBroker] = useState<
    Record<string, number>
  >({});
  const reminderDelayByBrokerRef = useRef<Record<string, number>>({});
  // Auto-route every execution to the broker ticket ledger when placed — the
  // operator's only remaining step is confirming in the broker cabinet.
  const [autoRoute, setAutoRoute] = useState<boolean>(DEFAULT_SETTINGS.autoRoute);
  const autoRouteRef = useRef<boolean>(DEFAULT_SETTINGS.autoRoute);

  useEffect(() => {
    autoRouteRef.current = autoRoute;
  }, [autoRoute]);
  useEffect(() => {
    confidenceByBrokerRef.current = confidenceByBroker;
  }, [confidenceByBroker]);
  useEffect(() => {
    confidenceByTimeframeRef.current = confidenceByTimeframe;
  }, [confidenceByTimeframe]);
  useEffect(() => {
    maxDissentByBrokerRef.current = maxDissentByBroker;
  }, [maxDissentByBroker]);
  useEffect(() => {
    maxDissentByTimeframeRef.current = maxDissentByTimeframe;
  }, [maxDissentByTimeframe]);
  useEffect(() => {
    spikeGuardRef.current = spikeGuardEnabled;
  }, [spikeGuardEnabled]);
  useEffect(() => {
    spikeVolThresholdRef.current = spikeVolThreshold;
  }, [spikeVolThreshold]);
  useEffect(() => {
    pullbackEntryRef.current = pullbackEntryEnabled;
  }, [pullbackEntryEnabled]);
  useEffect(() => {
    quantoraAutoRef.current = quantoraAutoEnabled;
  }, [quantoraAutoEnabled]);
  useEffect(() => {
    gainzalgoAutoRef.current = gainzalgoAutoEnabled;
  }, [gainzalgoAutoEnabled]);
  useEffect(() => {
    reminderDelayByBrokerRef.current = reminderDelayByBroker;
  }, [reminderDelayByBroker]);

  // Restore the remembered gate when the broker OR timeframe changes — the
  // explicit per-context memory wins, then the broker default, then the
  // global default. A fresh context with no memory falls back to the default.
  useEffect(() => {
    setConfidenceGate(
      resolveConfidenceGate(
        broker,
        timeframe,
        confidenceByBrokerRef.current,
        confidenceByTimeframeRef.current,
      ),
    );
    // The dissent cap follows the same per-context memory rule.
    setMaxDissent(
      resolveMaxDissent(
        broker,
        timeframe,
        maxDissentByBrokerRef.current,
        maxDissentByTimeframeRef.current,
      ),
    );
  }, [broker, timeframe]);

  useEffect(() => {
    runningRef.current = running;
  }, [running, runningRef]);
  useEffect(() => {
    dailyOrderBudgetEnabledRef.current = dailyOrderBudgetEnabled;
  }, [dailyOrderBudgetEnabled, dailyOrderBudgetEnabledRef]);
  useEffect(() => {
    dailyOrderLimitRef.current = dailyOrderLimit;
  }, [dailyOrderLimit, dailyOrderLimitRef]);
  useEffect(() => {
    minPayoutRef.current = minPayout;
  }, [minPayout, minPayoutRef]);
  useEffect(() => {
    alertsEnabledRef.current = alertsEnabled;
  }, [alertsEnabled, alertsEnabledRef]);
  useEffect(() => {
    dailyTargetRef.current = dailyTarget;
  }, [dailyTarget, dailyTargetRef]);
  useEffect(() => {
    dailyStopRef.current = dailyStop;
  }, [dailyStop, dailyStopRef]);

  const persist = useCallback(
    (patch: SettingsPatch) => {
      if (!user) return;
      void upsert(patch).catch(() => {});
    },
    [user, upsert],
  );

  const changeRiskAmount = useCallback(
    (n: number) => {
      const v = round2(Math.max(1, n));
      setRiskAmount(v);
      persist({ riskAmount: v });
    },
    [persist],
  );

  const changeMinPayout = useCallback(
    (n: number) => {
      const v = Math.round(Math.min(95, Math.max(50, n)));
      setMinPayout(v);
      persist({ minPayout: v });
    },
    [persist],
  );

  const toggleAlerts = useCallback(() => {
    const next = !alertsEnabledRef.current;
    setAlertsEnabled(next);
    persist({ alertsEnabled: next });
    toast(next ? "Sounds & alerts on." : "Sounds & alerts muted.");
  }, [persist, alertsEnabledRef]);

  const changeDailyTarget = useCallback(
    (n: number) => {
      const v = round2(Math.max(0, n));
      setDailyTarget(v);
      persist({ dailyTarget: v });
    },
    [persist],
  );

  const changeDailyStop = useCallback(
    (n: number) => {
      const v = round2(Math.max(0, n));
      setDailyStop(v);
      persist({ dailyStop: v });
    },
    [persist],
  );

  const resetToday = useCallback(() => {
    const at = Date.now();
    setSessionStartAt(at);
    sessionLimitHitRef.current = null;
    setSessionLimitHit(null);
    persist({ sessionStartAt: at });
    toast(
      "Today's session reset — P&L, daily target/stop and the order budget start fresh from now.",
    );
  }, [persist, sessionLimitHitRef]);

  const changeDailyOrderLimit = useCallback(
    (n: number) => {
      // Floor 3 when the budget is ON — "3 to infinity", no practical cap.
      const v = Math.round(
        Math.min(MAX_DAILY_ORDER_LIMIT, Math.max(MIN_DAILY_ORDER_LIMIT, n)),
      );
      setDailyOrderLimit(v);
      persist({ dailyOrderLimit: v });
    },
    [persist],
  );

  const toggleDailyOrderBudget = useCallback(() => {
    const next = !dailyOrderBudgetEnabledRef.current;
    setDailyOrderBudgetEnabled(next);
    persist({ dailyOrderBudgetEnabled: next });
    toast(
      next
        ? `Daily order budget on — the machine holds at ${dailyOrderLimitRef.current}+ orders per day.`
        : "Daily order budget off — unlimited orders today (budget no longer blocks executions).",
    );
  }, [persist, dailyOrderBudgetEnabledRef, dailyOrderLimitRef]);

  const changeMode = useCallback(
    (m: Mode) => {
      setMode(m);
      persist({ mode: m });
    },
    [persist],
  );

  const changeStrategy = useCallback(
    (s: StrategyId) => {
      setStrategyId(s);
      const th = STRATEGIES.find((x) => x.id === s)?.threshold ?? 90;
      persist({ strategy: s, threshold: th });
    },
    [persist],
  );

  // Confidence Consensus Guide — the user-selectable execution gate for BOTH
  // manual (physical clicks) and auto (non-physical clicks) trade modes.
  // Snapped to the nearest guide level (70/75/80/85/90) before persisting.
  // Written per-context: the active (broker, timeframe) gate updates the live
  // gate, the broker-keyed memory AND the context-keyed memory, so switching
  // brokers or timeframes restores the last gate used for that context.
  const changeConfidenceGate = useCallback(
    (g: number) => {
      const v = clampToConfidenceGuide(g);
      setConfidenceGate(v);
      const key = confidenceContextKey(broker, timeframe);
      const nextByBroker = { ...confidenceByBrokerRef.current, [broker]: v };
      const nextByTf = { ...confidenceByTimeframeRef.current, [key]: v };
      setConfidenceByBroker(nextByBroker);
      setConfidenceByTimeframe(nextByTf);
      persist({
        confidenceGate: v,
        confidenceByBroker: nextByBroker,
        confidenceByTimeframe: nextByTf,
      });
    },
    [broker, timeframe, persist],
  );

  const changePlaybackSpeed = useCallback(
    (s: number) => {
      const v = clampPlaybackSpeed(s);
      setPlaybackSpeed(v);
      persist({ playbackSpeed: v });
    },
    [persist],
  );

  const changeHistoryModeFilter = useCallback(
    (m: HistoryModeFilter) => {
      const v = clampHistoryModeFilter(m);
      setHistoryModeFilter(v);
      persist({ historyModeFilter: v });
    },
    [persist],
  );

  // Scan mode — dissemble (individual-agent scan, the ALWAYS default) vs
  // ensemble (full-board consensus). Persisted so the terminal, the engine
  // gate and the floating overlay all arbitrate under the same mode.
  const changeScanMode = useCallback(
    (m: ScanMode) => {
      const v = clampScanMode(m);
      setScanMode(v);
      persist({ scanMode: v });
    },
    [persist],
  );

  // Dissent guard cap — snapped to the safe 5–95% band before persisting.
  // Written per-context like the confidence guide: the active (broker,
  // timeframe) cap updates the live cap, the broker-keyed memory AND the
  // context-keyed memory, so switching brokers or timeframes restores the
  // last cap used for that context.
  const changeMaxDissent = useCallback(
    (d: number) => {
      const v = clampMaxDissent(d);
      setMaxDissent(v);
      const key = confidenceContextKey(broker, timeframe);
      const nextByBroker = { ...maxDissentByBrokerRef.current, [broker]: v };
      const nextByTf = { ...maxDissentByTimeframeRef.current, [key]: v };
      setMaxDissentByBroker(nextByBroker);
      setMaxDissentByTimeframe(nextByTf);
      persist({
        maxDissent: v,
        maxDissentByBroker: nextByBroker,
        maxDissentByTimeframe: nextByTf,
      });
    },
    [broker, timeframe, persist],
  );

  // Unconfirmed routed-ticket reminder delay — snapped to the 5–1440 minute
  // band before persisting. Mirrors the per-broker memory pattern: the chosen
  // delay updates the global default AND this broker's override, so the
  // active broker (and any broker without an override) reminds at the new
  // pace while other brokers keep their own remembered delays.
  const changeReminderDelay = useCallback(
    (m: number) => {
      const v = clampReminderDelay(m);
      setReminderDelayMinutes(v);
      const nextByBroker = {
        ...reminderDelayByBrokerRef.current,
        [broker]: v,
      };
      setReminderDelayByBroker(nextByBroker);
      persist({
        reminderDelayMinutes: v,
        reminderDelayByBroker: nextByBroker,
      });
      toast(
        `Unconfirmed-route reminder set to ${v} min for ${broker.toUpperCase()} — the cron will email the ticket owner after that long without a cabinet confirmation.`,
      );
    },
    [broker, persist],
  );

  // Strike-ahead spike guard — hold entries when live volatility spikes above
  // the configured threshold. Snapped to the 1.2–2.0 band before persisting.
  const toggleSpikeGuard = useCallback(() => {
    const next = !spikeGuardRef.current;
    setSpikeGuardEnabled(next);
    persist({ spikeGuardEnabled: next });
    toast(
      next
        ? "Spike guard on — entries held while volatility is spiking."
        : "Spike guard off — the machine may enter during volatility spikes.",
    );
  }, [persist, spikeGuardRef]);

  const changeSpikeVolThreshold = useCallback(
    (v: number) => {
      const t2 = clampSpikeVolThreshold(v);
      setSpikeVolThreshold(t2);
      persist({ spikeVolThreshold: t2 });
    },
    [persist],
  );

  // Pullback entry — the operator decides whether 60–300 s entries wait for a
  // retrace or fill at the trigger close.
  const togglePullbackEntry = useCallback(() => {
    const next = !pullbackEntryRef.current;
    setPullbackEntryEnabled(next);
    persist({ pullbackEntryEnabled: next });
    toast(
      next
        ? "Pullback entry on — 60–300 s entries wait for a 0.5× retrace instead of chasing."
        : "Pullback entry off — entries fill at the trigger close.",
    );
  }, [persist]);

  // Quantora auto-trade — switch the bot's entry source to the app's own
  // Quantora engine (Rise/Fall). OFF returns the 17-agent board.
  const toggleQuantoraAuto = useCallback(() => {
    const next = !quantoraAutoRef.current;
    setQuantoraAutoEnabled(next);
    persist({ quantoraAutoEnabled: next });
    toast(
      next
        ? "Quantora auto-trade on — the app's own Rise/Fall engine now places the bot's entries."
        : "Quantora auto-trade off — the 17-agent board places the bot's entries.",
    );
  }, [persist]);

  const toggleGainzalgoAuto = useCallback(() => {
    const next = !gainzalgoAutoRef.current;
    setGainzalgoAutoEnabled(next);
    persist({ gainzalgoAutoEnabled: next });
    toast(
      next
        ? "GainzAlgo auto-trade on — buy/sell signals from GainzAlgo charts drive entries."
        : "GainzAlgo auto-trade off — the 17-agent board places the bot's entries.",
    );
  }, [persist]);

  const toggleConfidenceGuide = useCallback(() => {
    const next = !confidenceGuideEnabled;
    setConfidenceGuideEnabled(next);
    persist({ confidenceGuideEnabled: next });
    toast(
      next
        ? "Confidence consensus guide ON — trades only execute when consensus clears the gate."
        : "Confidence consensus guide OFF — the guide gate is bypassed, any consensus level is accepted.",
    );
  }, [confidenceGuideEnabled, persist]);

  const toggleRunning = useCallback(() => {
    const next = !runningRef.current;
    setRunning(next);
    persist({ running: next });
    toast(
      next
        ? "Bot engaged — scanning for high-confidence setups."
        : "Bot paused — no trades will be placed.",
    );
  }, [persist, runningRef]);

  // Auto-route executions — every trade the machine places is routed to the
  // active broker's ticket ledger automatically; the operator only confirms
  // inside the cabinet.
  const toggleAutoRoute = useCallback(() => {
    const next = !autoRouteRef.current;
    setAutoRoute(next);
    persist({ autoRoute: next });
    toast(
      next
        ? "Auto-route on — each execution lands on the broker ticket ledger; confirm in the cabinet."
        : "Auto-route off — route tickets to the broker manually.",
    );
  }, [persist, autoRouteRef]);

  return {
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
    scanMode,
    changeScanMode,
    maxDissent,
    maxDissentByBroker,
    maxDissentByTimeframe,
    spikeGuardEnabled,
    spikeVolThreshold,
    sessionStartAt,
    dailyTarget,
    dailyStop,
    sessionLimitHit,
    reminderDelayMinutes,
    reminderDelayByBroker,
    autoRoute,
    setAutoRoute,
    toggleAutoRoute,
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
    setScanMode,
    setMaxDissent,
    setMaxDissentByBroker,
    setMaxDissentByTimeframe,
    setSpikeGuardEnabled,
    setSpikeVolThreshold,
    setSessionStartAt,
    setDailyTarget,
    setDailyStop,
    setSessionLimitHit,
    setReminderDelayMinutes,
    setReminderDelayByBroker,
    persist,
    changeRiskAmount,
    changeMinPayout,
    toggleAlerts,
    changePlaybackSpeed,
    changeHistoryModeFilter,
    changeMaxDissent,
    changeReminderDelay,
    toggleSpikeGuard,
    changeSpikeVolThreshold,
    pullbackEntryEnabled,
    setPullbackEntryEnabled,
    togglePullbackEntry,
    quantoraAutoEnabled,
    setQuantoraAutoEnabled,
    quantoraAutoRef,
    toggleQuantoraAuto,
    gainzalgoAutoEnabled,
    setGainzalgoAutoEnabled,
    gainzalgoAutoRef,
    toggleGainzalgoAuto,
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
  };
}
