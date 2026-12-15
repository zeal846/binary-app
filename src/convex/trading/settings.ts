import { v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { getCurrentUser } from "../users";
import {
  DEFAULT_SETTINGS,
  clampConfidenceMap,
  clampHistoryModeFilter,
  clampMaxDissent,
  clampMaxDissentMap,
  clampReminderDelay,
  clampReminderDelayMap,
  clampScanMode,
  clampSpikeVolThreshold,
  clampToConfidenceGuide,
} from "../lib/constants";
import { modeValidator } from "../schema";

export const get = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;
    return await ctx.db
      .query("settings")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .first();
  },
});

export const upsert = mutation({
  args: {
    pair: v.optional(v.string()),
    broker: v.optional(v.string()),
    timeframe: v.optional(v.string()),
    riskAmount: v.optional(v.number()),
    mode: v.optional(modeValidator),
    strategy: v.optional(v.string()),
    threshold: v.optional(v.number()),
    confidenceGate: v.optional(v.number()),
    confidenceGuideEnabled: v.optional(v.boolean()),
    confidenceByBroker: v.optional(v.record(v.string(), v.number())),
    confidenceByTimeframe: v.optional(v.record(v.string(), v.number())),
    running: v.optional(v.boolean()),
    feedMode: v.optional(v.string()),
    dailyOrderBudgetEnabled: v.optional(v.boolean()),
    dailyOrderLimit: v.optional(v.number()),
    // Session gate + news filter — persisted so the MARKET SESSION UPDATE
    // report reflects the operator's real gate configuration.
    sessionsGateEnabled: v.optional(v.boolean()),
    enabledSessions: v.optional(v.array(v.string())),
    newsFilterEnabled: v.optional(v.boolean()),
    minPayout: v.optional(v.number()),
    alertsEnabled: v.optional(v.boolean()),
    playbackSpeed: v.optional(v.number()),
    historyModeFilter: v.optional(
      v.union(v.literal("all"), v.literal("auto"), v.literal("manual")),
    ),
    scanMode: v.optional(
      v.union(v.literal("dissemble"), v.literal("ensemble")),
    ),
    maxDissent: v.optional(v.number()),
    maxDissentByBroker: v.optional(v.record(v.string(), v.number())),
    maxDissentByTimeframe: v.optional(v.record(v.string(), v.number())),
    spikeGuardEnabled: v.optional(v.boolean()),
    spikeVolThreshold: v.optional(v.number()),
    boosterEnabled: v.optional(v.boolean()),
    boosterMinBand: v.optional(
      v.union(v.literal("low"), v.literal("medium"), v.literal("highest")),
    ),
    pullbackEntryEnabled: v.optional(v.boolean()),
    quantoraAutoEnabled: v.optional(v.boolean()),
    gainzalgoAutoEnabled: v.optional(v.boolean()),
    sessionStartAt: v.optional(v.number()),
    dailyTarget: v.optional(v.number()),
    dailyStop: v.optional(v.number()),
    reminderDelayMinutes: v.optional(v.number()),
    reminderDelayByBroker: v.optional(v.record(v.string(), v.number())),
    autoRoute: v.optional(v.boolean()),
  },
  handler: async (ctx, patch) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");

    const now = Date.now();
    const existing = await ctx.db
      .query("settings")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .first();

    if (!existing) {
      await ctx.db.insert("settings", {
        userId: user._id,
        pair: patch.pair ?? DEFAULT_SETTINGS.pair,
        broker: patch.broker,
        timeframe: patch.timeframe ?? DEFAULT_SETTINGS.timeframe,
        riskAmount: patch.riskAmount ?? DEFAULT_SETTINGS.riskAmount,
        mode: patch.mode ?? DEFAULT_SETTINGS.mode,
        strategy: patch.strategy ?? DEFAULT_SETTINGS.strategy,
        threshold: patch.threshold ?? DEFAULT_SETTINGS.threshold,
        confidenceGate:
          patch.confidenceGate !== undefined
            ? clampToConfidenceGuide(patch.confidenceGate)
            : DEFAULT_SETTINGS.confidenceGate,
        confidenceGuideEnabled:
          patch.confidenceGuideEnabled ??
          DEFAULT_SETTINGS.confidenceGuideEnabled,
        confidenceByBroker:
          patch.confidenceByBroker !== undefined
            ? clampConfidenceMap(patch.confidenceByBroker)
            : undefined,
        confidenceByTimeframe:
          patch.confidenceByTimeframe !== undefined
            ? clampConfidenceMap(patch.confidenceByTimeframe)
            : undefined,
        running: patch.running ?? true,
        feedMode: patch.feedMode ?? DEFAULT_SETTINGS.feedMode,
        dailyOrderBudgetEnabled:
          patch.dailyOrderBudgetEnabled ??
          DEFAULT_SETTINGS.dailyOrderBudgetEnabled,
        dailyOrderLimit: patch.dailyOrderLimit ?? DEFAULT_SETTINGS.dailyOrderLimit,
        sessionsGateEnabled:
          patch.sessionsGateEnabled ?? DEFAULT_SETTINGS.sessionsGateEnabled,
        enabledSessions:
          patch.enabledSessions ?? DEFAULT_SETTINGS.enabledSessions,
        newsFilterEnabled:
          patch.newsFilterEnabled ?? DEFAULT_SETTINGS.newsFilterEnabled,
        minPayout: patch.minPayout ?? DEFAULT_SETTINGS.minPayout,
        alertsEnabled: patch.alertsEnabled ?? DEFAULT_SETTINGS.alertsEnabled,
        playbackSpeed: patch.playbackSpeed ?? DEFAULT_SETTINGS.playbackSpeed,
        historyModeFilter:
          patch.historyModeFilter !== undefined
            ? clampHistoryModeFilter(patch.historyModeFilter)
            : DEFAULT_SETTINGS.historyModeFilter,
        scanMode:
          patch.scanMode !== undefined
            ? clampScanMode(patch.scanMode)
            : DEFAULT_SETTINGS.scanMode,
        maxDissent: patch.maxDissent !== undefined
          ? clampMaxDissent(patch.maxDissent)
          : DEFAULT_SETTINGS.maxDissent,
        maxDissentByBroker:
          patch.maxDissentByBroker !== undefined
            ? clampMaxDissentMap(patch.maxDissentByBroker)
            : undefined,
        maxDissentByTimeframe:
          patch.maxDissentByTimeframe !== undefined
            ? clampMaxDissentMap(patch.maxDissentByTimeframe)
            : undefined,
        spikeGuardEnabled:
          patch.spikeGuardEnabled ?? DEFAULT_SETTINGS.spikeGuardEnabled,
        spikeVolThreshold:
          patch.spikeVolThreshold !== undefined
            ? clampSpikeVolThreshold(patch.spikeVolThreshold)
            : DEFAULT_SETTINGS.spikeVolThreshold,
        boosterEnabled: patch.boosterEnabled ?? DEFAULT_SETTINGS.boosterEnabled,
        boosterMinBand: patch.boosterMinBand ?? DEFAULT_SETTINGS.boosterMinBand,
        pullbackEntryEnabled:
          patch.pullbackEntryEnabled ?? DEFAULT_SETTINGS.pullbackEntryEnabled,
        quantoraAutoEnabled:
          patch.quantoraAutoEnabled ?? DEFAULT_SETTINGS.quantoraAutoEnabled,
        gainzalgoAutoEnabled:
          patch.gainzalgoAutoEnabled ?? DEFAULT_SETTINGS.gainzalgoAutoEnabled,
        sessionStartAt: patch.sessionStartAt,
        dailyTarget: patch.dailyTarget ?? DEFAULT_SETTINGS.dailyTarget,
        dailyStop: patch.dailyStop ?? DEFAULT_SETTINGS.dailyStop,
        reminderDelayMinutes:
          patch.reminderDelayMinutes !== undefined
            ? clampReminderDelay(patch.reminderDelayMinutes)
            : DEFAULT_SETTINGS.reminderDelayMinutes,
        reminderDelayByBroker:
          patch.reminderDelayByBroker !== undefined
            ? clampReminderDelayMap(patch.reminderDelayByBroker)
            : undefined,
        autoRoute: patch.autoRoute ?? DEFAULT_SETTINGS.autoRoute,
        updatedAt: now,
      });
      return;
    }

    const update: {
      pair?: string;
      broker?: string;
      timeframe?: string;
      riskAmount?: number;
      mode?: "auto" | "manual";
      strategy?: string;
      threshold?: number;
      confidenceGate?: number;
      confidenceGuideEnabled?: boolean;
      confidenceByBroker?: Record<string, number>;
      confidenceByTimeframe?: Record<string, number>;
      running?: boolean;
      feedMode?: string;
      dailyOrderBudgetEnabled?: boolean;
      dailyOrderLimit?: number;
      sessionsGateEnabled?: boolean;
      enabledSessions?: string[];
      newsFilterEnabled?: boolean;
      minPayout?: number;
      alertsEnabled?: boolean;
      playbackSpeed?: number;
      historyModeFilter?: "all" | "auto" | "manual";
      scanMode?: "dissemble" | "ensemble";
      maxDissent?: number;
      maxDissentByBroker?: Record<string, number>;
      maxDissentByTimeframe?: Record<string, number>;
      spikeGuardEnabled?: boolean;
      spikeVolThreshold?: number;
      pullbackEntryEnabled?: boolean;
      quantoraAutoEnabled?: boolean;
      gainzalgoAutoEnabled?: boolean;
      sessionStartAt?: number;
      dailyTarget?: number;
      dailyStop?: number;
      reminderDelayMinutes?: number;
      reminderDelayByBroker?: Record<string, number>;
      autoRoute?: boolean;
      updatedAt: number;
    } = { updatedAt: now };
    if (patch.pair !== undefined) update.pair = patch.pair;
    if (patch.broker !== undefined) update.broker = patch.broker;
    if (patch.timeframe !== undefined) update.timeframe = patch.timeframe;
    if (patch.riskAmount !== undefined) update.riskAmount = patch.riskAmount;
    if (patch.mode !== undefined) update.mode = patch.mode;
    if (patch.strategy !== undefined) update.strategy = patch.strategy;
    if (patch.threshold !== undefined) update.threshold = patch.threshold;
    if (patch.confidenceGate !== undefined) {
      update.confidenceGate = clampToConfidenceGuide(patch.confidenceGate);
    }
    if (patch.confidenceGuideEnabled !== undefined) {
      update.confidenceGuideEnabled = patch.confidenceGuideEnabled;
    }
    if (patch.confidenceByBroker !== undefined) {
      update.confidenceByBroker = clampConfidenceMap(patch.confidenceByBroker);
    }
    if (patch.confidenceByTimeframe !== undefined) {
      update.confidenceByTimeframe = clampConfidenceMap(
        patch.confidenceByTimeframe,
      );
    }
    if (patch.running !== undefined) update.running = patch.running;
    if (patch.feedMode !== undefined) update.feedMode = patch.feedMode;
    if (patch.dailyOrderBudgetEnabled !== undefined) {
      update.dailyOrderBudgetEnabled = patch.dailyOrderBudgetEnabled;
    }
    if (patch.dailyOrderLimit !== undefined) update.dailyOrderLimit = patch.dailyOrderLimit;
    if (patch.sessionsGateEnabled !== undefined) {
      update.sessionsGateEnabled = patch.sessionsGateEnabled;
    }
    if (patch.enabledSessions !== undefined) update.enabledSessions = patch.enabledSessions;
    if (patch.newsFilterEnabled !== undefined) {
      update.newsFilterEnabled = patch.newsFilterEnabled;
    }
    if (patch.minPayout !== undefined) update.minPayout = patch.minPayout;
    if (patch.alertsEnabled !== undefined) update.alertsEnabled = patch.alertsEnabled;
    if (patch.playbackSpeed !== undefined) update.playbackSpeed = patch.playbackSpeed;
    if (patch.historyModeFilter !== undefined) {
      update.historyModeFilter = clampHistoryModeFilter(patch.historyModeFilter);
    }
    if (patch.scanMode !== undefined) update.scanMode = clampScanMode(patch.scanMode);
    if (patch.maxDissent !== undefined) update.maxDissent = clampMaxDissent(patch.maxDissent);
    if (patch.maxDissentByBroker !== undefined) {
      update.maxDissentByBroker = clampMaxDissentMap(patch.maxDissentByBroker);
    }
    if (patch.maxDissentByTimeframe !== undefined) {
      update.maxDissentByTimeframe = clampMaxDissentMap(patch.maxDissentByTimeframe);
    }
    if (patch.spikeGuardEnabled !== undefined) {
      update.spikeGuardEnabled = patch.spikeGuardEnabled;
    }
    if (patch.spikeVolThreshold !== undefined) {
      update.spikeVolThreshold = clampSpikeVolThreshold(patch.spikeVolThreshold);
    }
    if (patch.pullbackEntryEnabled !== undefined) {
      update.pullbackEntryEnabled = patch.pullbackEntryEnabled;
    }
    if (patch.quantoraAutoEnabled !== undefined) {
      update.quantoraAutoEnabled = patch.quantoraAutoEnabled;
    }
    if (patch.gainzalgoAutoEnabled !== undefined) {
      update.gainzalgoAutoEnabled = patch.gainzalgoAutoEnabled;
    }
    if (patch.sessionStartAt !== undefined) update.sessionStartAt = patch.sessionStartAt;
    if (patch.dailyTarget !== undefined) update.dailyTarget = patch.dailyTarget;
    if (patch.dailyStop !== undefined) update.dailyStop = patch.dailyStop;
    if (patch.reminderDelayMinutes !== undefined) {
      update.reminderDelayMinutes = clampReminderDelay(patch.reminderDelayMinutes);
    }
    if (patch.reminderDelayByBroker !== undefined) {
      update.reminderDelayByBroker = clampReminderDelayMap(
        patch.reminderDelayByBroker,
      );
    }
    if (patch.autoRoute !== undefined) update.autoRoute = patch.autoRoute;
    await ctx.db.patch(existing._id, update);
  },
});
