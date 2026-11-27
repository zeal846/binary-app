/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as admin_purgeTestData from "../admin/purgeTestData.js";
import type * as agents from "../agents.js";
import type * as alertDispatch from "../alertDispatch.js";
import type * as alertSendNow from "../alertSendNow.js";
import type * as alerts from "../alerts.js";
import type * as auth from "../auth.js";
import type * as auth_emailOtp from "../auth/emailOtp.js";
import type * as auth_register from "../auth/register.js";
import type * as brokerConnect from "../brokerConnect.js";
import type * as brokers from "../brokers.js";
import type * as cycles from "../cycles.js";
import type * as downloads from "../downloads.js";
import type * as githubSync from "../githubSync.js";
import type * as guardEvents from "../guardEvents.js";
import type * as http from "../http.js";
import type * as launcher from "../launcher.js";
import type * as lib_alertReports from "../lib/alertReports.js";
import type * as lib_constants from "../lib/constants.js";
import type * as lib_crypto from "../lib/crypto.js";
import type * as lib_downloadPass from "../lib/downloadPass.js";
import type * as lib_email from "../lib/email.js";
import type * as lib_launchers from "../lib/launchers.js";
import type * as lib_passcodes from "../lib/passcodes.js";
import type * as lib_settlement from "../lib/settlement.js";
import type * as lib_whatsapp from "../lib/whatsapp.js";
import type * as marketFeed from "../marketFeed.js";
import type * as narration from "../narration.js";
import type * as narrationCache from "../narrationCache.js";
import type * as operator from "../operator.js";
import type * as rateLimiter from "../rateLimiter.js";
import type * as retention from "../retention.js";
import type * as schedules from "../schedules.js";
import type * as sendPasscode from "../sendPasscode.js";
import type * as signals from "../signals.js";
import type * as signups from "../signups.js";
import type * as subscriptionSend from "../subscriptionSend.js";
import type * as subscriptions from "../subscriptions.js";
import type * as support from "../support.js";
import type * as telegramIngest from "../telegramIngest.js";
import type * as telegramRetention from "../telegramRetention.js";
import type * as telegramTest from "../telegramTest.js";
import type * as trading_accounts from "../trading/accounts.js";
import type * as trading_balanceBridge from "../trading/balanceBridge.js";
import type * as trading_brokerActions from "../trading/brokerActions.js";
import type * as trading_eaBridge from "../trading/eaBridge.js";
import type * as trading_eaBridgeInternal from "../trading/eaBridgeInternal.js";
import type * as trading_headwayBridge from "../trading/headwayBridge.js";
import type * as trading_headwayBridgeInternal from "../trading/headwayBridgeInternal.js";
import type * as trading_settings from "../trading/settings.js";
import type * as trading_settle from "../trading/settle.js";
import type * as trading_tradeRoutes from "../trading/tradeRoutes.js";
import type * as trading_trades from "../trading/trades.js";
import type * as trading_tradesInternal from "../trading/tradesInternal.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "admin/purgeTestData": typeof admin_purgeTestData;
  agents: typeof agents;
  alertDispatch: typeof alertDispatch;
  alertSendNow: typeof alertSendNow;
  alerts: typeof alerts;
  auth: typeof auth;
  "auth/emailOtp": typeof auth_emailOtp;
  "auth/register": typeof auth_register;
  brokerConnect: typeof brokerConnect;
  brokers: typeof brokers;
  cycles: typeof cycles;
  downloads: typeof downloads;
  githubSync: typeof githubSync;
  guardEvents: typeof guardEvents;
  http: typeof http;
  launcher: typeof launcher;
  "lib/alertReports": typeof lib_alertReports;
  "lib/constants": typeof lib_constants;
  "lib/crypto": typeof lib_crypto;
  "lib/downloadPass": typeof lib_downloadPass;
  "lib/email": typeof lib_email;
  "lib/launchers": typeof lib_launchers;
  "lib/passcodes": typeof lib_passcodes;
  "lib/settlement": typeof lib_settlement;
  "lib/whatsapp": typeof lib_whatsapp;
  marketFeed: typeof marketFeed;
  narration: typeof narration;
  narrationCache: typeof narrationCache;
  operator: typeof operator;
  rateLimiter: typeof rateLimiter;
  retention: typeof retention;
  schedules: typeof schedules;
  sendPasscode: typeof sendPasscode;
  signals: typeof signals;
  signups: typeof signups;
  subscriptionSend: typeof subscriptionSend;
  subscriptions: typeof subscriptions;
  support: typeof support;
  telegramIngest: typeof telegramIngest;
  telegramRetention: typeof telegramRetention;
  telegramTest: typeof telegramTest;
  "trading/accounts": typeof trading_accounts;
  "trading/balanceBridge": typeof trading_balanceBridge;
  "trading/brokerActions": typeof trading_brokerActions;
  "trading/eaBridge": typeof trading_eaBridge;
  "trading/eaBridgeInternal": typeof trading_eaBridgeInternal;
  "trading/headwayBridge": typeof trading_headwayBridge;
  "trading/headwayBridgeInternal": typeof trading_headwayBridgeInternal;
  "trading/settings": typeof trading_settings;
  "trading/settle": typeof trading_settle;
  "trading/tradeRoutes": typeof trading_tradeRoutes;
  "trading/trades": typeof trading_trades;
  "trading/tradesInternal": typeof trading_tradesInternal;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
};
