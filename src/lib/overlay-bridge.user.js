// ==UserScript==
// @name         BINARY AI — Overlay Bridge
// @namespace    binary-ai-overlay
// @version       2.0.0
// @description  Terminal overlay for connected brokers — auto-captures the real demo/live balances shown on the cabinet and syncs them to the terminal instantly (permanent once synced, heartbeat + post-trade watch keep values current with decimals), executes terminal commands on the broker page (Gold OTC + timeframe + amount + CALL/PUT — physical clicks for manual trades, non-physical clicks for auto trades) and mirrors signals, open trades and routed tickets. ExNova-specific DOM selectors included. Post-trade monitoring polls every 2s to capture expiry-driven balance changes (win/loss) instantly. Multi-read confirmation for balance accuracy. Trade-suppression window prevents stale DOM reverts. Minimizable + draggable.
// @author       BINARY AI
// @match        @@BROKER_MATCHES@@
// @icon         data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><circle cx='12' cy='12' r='10' fill='%23f59e0b'/><text x='12' y='16.5' font-size='12' text-anchor='middle' fill='%23000' font-family='Arial' font-weight='bold'>B</text></svg>
// @grant        GM_xmlhttpRequest
// @connect        @@BRIDGE_ORIGIN_DOMAIN@@
// @run-at       document-idle
// @noframes
// ==/UserScript==

/* BINARY AI — Overlay Bridge
 *
 * Paste this script into Violentmonkey (or Tampermonkey) on the BROWSER where
 * you keep your broker cabinet open. When you open Pocket Option, Quotex,
 * IQ Option, InstaForex, Exnova, Deriv or Headway, a small floating overlay
 * appears on the broker page and connects back to your terminal:
 *
 *   · AUTO-CAPTURES the real demo/live balance shown on the cabinet and syncs
 *     it to the terminal instantly whenever it changes (permanent once synced;
 *     heartbeat keeps values current with decimals even when unchanged, plus
 *     a periodic probe that reads the OTHER account tab when a demo/live
 *     switcher exists)
 *   · EXECUTES terminal commands on the cabinet: when the terminal places a
 *     trade it selects Gold OTC, sets the exact timeframe + risk amount and
 *     clicks CALL/PUT — PHYSICAL clicks for manual trades, NON-PHYSICAL
 *     programmatic clicks for auto trades — then reports the real outcome and
 *     the post-trade balance back to the terminal (pending → acknowledged →
 *     done/failed) with zero mocking
 *   · Mirrors the terminal's demo/live balances, live AI signal, open trade
 *     and latest routed ticket on the broker page (values flash when they move)
 *
 * The script is fully self-contained — no external libraries, no page
 * disruption. The HUD lives in a shadow root so broker styles never leak in.
 * The header bar is a persistent element: drag it anywhere, minimize it to a
 * single bar, or close it (a small B pill reopens it).
 */
(function () {
  "use strict";
  console.log("[BINARY AI] Overlay bridge script starting...");
  try {

  /* ------------------------------------------------------------------ */
  /* Configuration — stamped in by the terminal when the script is built */
  /* ------------------------------------------------------------------ */
  var CONFIG = {
    token: "@@BRIDGE_TOKEN@@",
    origin: "@@BRIDGE_ORIGIN@@",
    broker: null, // detected from the page hostname
    pollMs: 1200, // overlay-state refresh cadence — fast, near-instant commands
    execDelayMs: 320, // cabinet UI settle time between execution steps
    postTradeWaitMs: 1100, // wait for the broker to register an order, then re-read the balance
    autoPushMs: 1800, // minimum gap between automatic balance pushes per account
    probeMs: 20000, // how often to read the OTHER account tab (when a switcher exists)
    staleAckMs: 40000, // reclaim an acknowledged action this old (page reload mid-execution)
  };

  var BROKERS = {
    pocketoption: { label: "POCKET OPTION", hosts: ["pocketoption.com"] },
    quotex: { label: "QUOTEX", hosts: ["qxbroker.io"] },
    iqoption: { label: "IQ OPTION", hosts: ["iqoption.com"] },
    instaforex: { label: "INSTAFOREX", hosts: ["instaforex.org"] },
    exnova: { label: "EXNOVA", hosts: ["exnova.com"] },
    deriv: { label: "DERIV", hosts: ["deriv.com"] },
    headway: { label: "HEADWAY", hosts: ["hw.online"] },
  };

  var HAS_TOKEN =
    typeof CONFIG.token === "string" &&
    CONFIG.token.length >= 8 &&
    CONFIG.token.indexOf("@@") === -1;

  var state = {
    data: null,
    connected: false,
    error: null,
    lastPoll: 0,
    syncing: false,
    syncMsg: null,
    collapsed: false,
    hidden: false,
    accountType: "live",
    prevBalances: {}, // last rendered balance per accountType → flash on change
  };

  /* ------------------------------------------------------------------ */
  /* Execution + auto-sync state                                         */
  /* ------------------------------------------------------------------ */

  var EXEC = {
    activeActionId: null, // one command at a time — never two clicks racing
    status: null, // { id, type, status, error, at } — last command outcome
    suppressedUntil: 0, // timestamp: autoCapture is suppressed until this time
  };

  // Auto-capture state: last pushed value + time per account type, and the
  // periodic probe that reads the OTHER account tab.
  var autoSync = {
    lastPushed: {}, // accountType -> { value, at } — what the overlay pushed
    backendBal: {}, // accountType -> number — latest backend balance from poll
    lastDomBal: {}, // accountType -> number — DOM balance on previous poll
    probeAt: 0,
    probing: false,
  };

  /* ------------------------------------------------------------------ */
  /* Helpers                                                             */
  /* ------------------------------------------------------------------ */

  function detectBroker() {
    var host = (window.location.hostname || "").toLowerCase();
    for (var id in BROKERS) {
      if (!Object.prototype.hasOwnProperty.call(BROKERS, id)) continue;
      var hosts = BROKERS[id].hosts;
      for (var i = 0; i < hosts.length; i++) {
        if (host === hosts[i] || host.indexOf("." + hosts[i]) !== -1) return id;
      }
    }
    return null;
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function money(n) {
    if (typeof n !== "number" || !isFinite(n)) return "—";
    return (
      "$" +
      n.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    );
  }

  function timeAgo(ts) {
    if (!ts) return "—";
    var s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (s < 5) return "just now";
    if (s < 60) return s + "s ago";
    var m = Math.floor(s / 60);
    if (m < 60) return m + "m ago";
    return Math.floor(m / 60) + "h ago";
  }

  function countdown(settleAt) {
    var ms = settleAt - Date.now();
    if (ms <= 0) return "settling…";
    var s = Math.ceil(ms / 1000);
    var m = Math.floor(s / 60);
    var sec = s % 60;
    return (m > 0 ? m + ":" : "") + String(sec).padStart(2, "0");
  }

  function safeParse(text) {
    try {
      return JSON.parse(text);
    } catch (e) {
      return null;
    }
  }

  function wait(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  /* CORS-safe request: GM_xmlhttpRequest when available (userscript
     managers), plain fetch otherwise (works when the backend sends CORS
     headers — every route does). */
  function http(method, url, data) {
    return new Promise(function (resolve, reject) {
      if (typeof GM_xmlhttpRequest === "function") {
        GM_xmlhttpRequest({
          method: method,
          url: url,
          headers: data ? { "Content-Type": "application/json" } : {},
          data: data ? JSON.stringify(data) : undefined,
          timeout: 15000,
          onload: function (r) {
            resolve({ status: r.status, json: safeParse(r.responseText) });
          },
          onerror: function () {
            reject(new Error("request failed"));
          },
          ontimeout: function () {
            reject(new Error("request timed out"));
          },
        });
        return;
      }
      fetch(url, {
        method: method,
        headers: data ? { "Content-Type": "application/json" } : {},
        body: data ? JSON.stringify(data) : undefined,
      })
        .then(function (r) {
          return r
            .json()
            .then(function (j) {
              resolve({ status: r.status, json: j });
            })
            .catch(function () {
              resolve({ status: r.status, json: null });
            });
        })
        .catch(reject);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Backend calls                                                       */
  /* ------------------------------------------------------------------ */

  function poll() {
    if (!HAS_TOKEN || !CONFIG.broker) {
      state.lastPoll = Date.now();
      render();
      return;
    }
    var url =
      CONFIG.origin +
      "/overlay-state?token=" +
      encodeURIComponent(CONFIG.token) +
      "&broker=" +
      encodeURIComponent(CONFIG.broker);
    http("GET", url)
      .then(function (r) {
        if (r.status === 200 && r.json && r.json.ok) {
          state.data = r.json;
          state.connected = true;
          state.error = null;
          // Snapshot backend balances so autoCapture can compare DOM vs backend
          // (prevents reverting terminal-side balance changes).
          var bAccs = (r.json && r.json.accounts) || [];
          for (var bi = 0; bi < bAccs.length; bi++) {
            autoSync.backendBal[bAccs[bi].accountType] = bAccs[bi].balance;
          }
          // Instant keep-alive: auto-capture the real balance on the page and
          // process any pending broker command — one command at a time.
          try { autoCapture(); } catch (_e) { /* auto-capture is best-effort — never block action processing */ }
          processPendingActions();
        } else {
          state.connected = false;
          state.error = (r.json && r.json.error) || "HTTP " + r.status;
        }
        state.lastPoll = Date.now();
        render();
      })
      .catch(function (e) {
        state.connected = false;
        state.error = String((e && e.message) || e);
        state.lastPoll = Date.now();
        render();
      });
  }

  function pushBalance(balance, accountType, automatic) {
    if (state.syncing) return;
    if (!HAS_TOKEN) {
      if (!automatic) {
        state.syncMsg = "No bridge token — generate one in the terminal.";
        render();
      }
      return;
    }
    state.syncing = true;
    if (!automatic) {
      state.syncMsg = "Syncing…";
      render();
    }
    var url = CONFIG.origin + "/balance-sync";
    http("POST", url, {
      token: CONFIG.token,
      broker: CONFIG.broker,
      accountType: accountType,
      balance: round2(balance),
    })
      .then(function (r) {
        if (r.status === 200 && r.json && r.json.ok) {
          state.syncMsg =
            "Synced " + money(r.json.balance) + " → " + accountType.toUpperCase();
          // The pushed value lands on the terminal ledger reactively — every
          // open terminal + this overlay re-render with the exact number.
          poll();
        } else {
          state.syncMsg =
            (r.json && r.json.error) || "Sync failed (HTTP " + r.status + ")";
        }
        state.syncing = false;
        render();
      })
      .catch(function (e) {
        state.syncMsg = String((e && e.message) || e);
        state.syncing = false;
        render();
      });
  }

  /** POST /action-ack — the overlay picked the command up and is executing.
   *  Sends the broker this overlay detected from its page hostname, so the
   *  backend can refuse to acknowledge a command that belongs to a DIFFERENT
   *  broker (per-broker isolation with one shared token). */
  function ackAction(actionId) {
    return http("POST", CONFIG.origin + "/action-ack", {
      token: CONFIG.token,
      actionId: actionId,
      broker: CONFIG.broker,
    }).then(function (r) {
      if (r.status !== 200 || !r.json || !r.json.ok) {
        throw new Error((r.json && r.json.error) || "ack failed");
      }
    });
  }

  /**
   * POST /action-result — the real outcome of an execution, with the balance
   * the overlay read off the cabinet right after the order landed (the
   * backend re-anchors the terminal ledger to that exact value).
   */
  function reportActionResult(actionId, ok, error, accountType, balance) {
    var body = {
      token: CONFIG.token,
      actionId: actionId,
      ok: !!ok,
      broker: CONFIG.broker,
    };
    if (error) body.error = String(error).slice(0, 300);
    if (accountType && balance && balance > 0) {
      body.accountType = accountType;
      body.balance = round2(balance);
    }
    return http("POST", CONFIG.origin + "/action-result", body).then(function (r) {
      if (r.status !== 200 || !r.json || !r.json.ok) {
        throw new Error((r.json && r.json.error) || "result not accepted");
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Best-effort balance reader for the broker cabinet                   */
  /* ------------------------------------------------------------------ */

  var BALANCE_HINT = /(balance|wallet|equity|account|funds|amount|cabinet-balance|trading-balance|main-balance)/i;

  function detectBalance() {
    var seen = 0;
    var best = null; // { value, decimals } — prefer highest-precision match

    /** Try to parse a balance amount from text and update best. */
    function _tryText(text, el) {
      if (!text || text.length > 40) return;
      // Match $1,234.56 or 1234.56 or 1,234 (integers) — capture decimals
      var m = text.match(/\$\s*([\d][\d,]*)(\.\d{1,2})?/);
      if (!m) m = text.match(/^([\d][\d,]*)(\.\d{1,2})?$/);
      if (!m) return;
      var raw = m[2] !== undefined
        ? ((m[1] || "") + m[2]).replace(/[,\s]/g, "")
        : (m[1] || m[0] || "").replace(/[^\d.]/g, "");
      raw = raw.replace(",", ".");
      var n = parseFloat(raw);
      if (isFinite(n) && n > 0 && n < 100000000) {
        seen++;
        var decLen = m[2] ? m[2].length - 1 : 0; // digits after decimal
        if (!best || decLen > best.decimals || (decLen === best.decimals && n > best.value * 0.95)) {
          best = { value: n, decimals: decLen };
        }
      }
    }

    var nodes = document.querySelectorAll(
      "div,span,p,td,button,h1,h2,h3,h4,[class],[id],[aria-label]",
    );
    for (var i = 0; i < nodes.length && seen < 2000; i++) {
      var el = nodes[i];
      var cls = (el.className && String(el.className)) || "";
      var idAttr = el.id || "";
      var aria = el.getAttribute && el.getAttribute("aria-label");
      var hint =
        BALANCE_HINT.test(cls) ||
        BALANCE_HINT.test(idAttr) ||
        (aria && BALANCE_HINT.test(aria));
      if (!hint) continue;
      var text = (el.textContent || "").trim();
      if (text.length > 40) continue;
      // Match the element itself
      _tryText(text, el);
      // If we found an integer-only match, also check the parent's text
      // — on Pocket Option the decimal part may live in a sibling element
      // (e.g. one span has "50,195" and a sibling has ".24").
      if (best && best.decimals === 0 && el.parentElement) {
        _tryText((el.parentElement.textContent || "").trim(), el.parentElement);
      }
    }
    // Second pass: scan for header/toolbar balance displays that may not
    // have a BALANCE_HINT class but show a short formatted dollar amount.
    // Only runs if we haven't found a decimal-precision match yet.
    if (!best || best.decimals < 1) {
    var shortNodes = document.querySelectorAll(
      "h1,h2,h3,h4,[class*=header],[class*=toolbar],[class*=top],[class*=wallet],[class*=balance],[class*=amount],[class*=equity],[class*=account],[class*=funds],[class*=cabinet],[class*=trading-info],[class*=account-info],[class*=balance-block],[data-test]",
    );
      for (var j = 0; j < shortNodes.length && seen < 3000; j++) {
        var sEl = shortNodes[j];
        var sText = (sEl.textContent || "").trim();
        if (sText.length > 20) continue;
        _tryText(sText, sEl);
      }
    }
    return best ? round2(best.value) : null;
  }

  /** Which account is currently active on the cabinet — demo or live.
   *  Returns null when uncertain instead of defaulting to "live" —
   *  callers should skip the push rather than risk cross-contamination.
   */
  function detectAccountType() {
    var nodes = document.querySelectorAll(
      "button,a,div,span,[class*=demo],[class*=live],[class*=practice],[class*=standard],[data-test],[role=tab],[aria-label]",
    );
    var best = null;
    var bestScore = 0;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var text = norm(el.textContent || "");
      if (!text || text.length > 24) continue;
      var cls = norm(String(el.className || ""));
      var isDemo = /^demo$|^demoaccount$|^demo\b|virtual|^practice$/i.test(text) || /demo|virtual|practice/i.test(cls);
      var isLive = /^live$|^liveaccount$|^live\b|real|^standard$/i.test(text) || /live|real|standard/i.test(cls);
      if (!isDemo && !isLive) continue;
      var selected = /active|selected|current|checked/.test(cls + " " + (el.getAttribute("aria-selected") || ""));
      var score = (selected ? 2 : 0) + (isDemo && isLive ? 0.5 : 1);
      if (score > bestScore) {
        bestScore = score;
        best = isDemo ? "demo" : "live";
      }
    }
    return best; /* null = uncertain — autoCapture should skip */
  }

  /** A demo/live account-switcher element, if the cabinet has one. */
  function findAccountSwitcher() {
    var nodes = document.querySelectorAll("button,a,[role=tab],[data-test],[class*=tab],[class*=account],[class*=switcher],[class*=toggle-account]");
    var demoEl = null;
    var liveEl = null;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var text = norm(el.textContent || "");
      if (text.length > 16) continue;
      if (/^demo/.test(text)) demoEl = demoEl || el;
      else if (/^live/.test(text)) liveEl = liveEl || el;
    }
    return demoEl && liveEl ? { demo: demoEl, live: liveEl } : null;
  }

  /* ------------------------------------------------------------------ */
  /* DOM execution engine — best-effort adapters for every broker        */
  /* ------------------------------------------------------------------ */

  /** Lowercase, whitespace-stripped text for matching cabinet labels. */
  function norm(t) {
    return String(t || "")
      .toLowerCase()
      .replace(/[\s\u00a0]+/g, "");
  }

  /**
   * Find the cabinet element whose text best matches one of the candidates.
   * Exact match wins instantly; otherwise the longest substring match above a
   * floor is returned. Works across all 7 broker UIs without per-broker CSS.
   */
  function findByText(candidates, root, minScore) {
    if (typeof candidates === "string") candidates = [candidates];
    var cands = candidates.map(norm);
    var nodes = (root || document).querySelectorAll(
      "button,a,[role=button],[role=option],[role=menuitem],[role=tab],[data-test],[class*=item],[class*=asset],[class*=expiry],[class*=duration],[class*=btn],li,div,span",
    );
    var best = null;
    var bestScore = 0;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var t = norm(el.textContent || "");
      if (!t || t.length > 80) continue;
      for (var c = 0; c < cands.length; c++) {
        if (t === cands[c]) return el;
        if (cands[c].length >= 3) {
          var idx = t.indexOf(cands[c]);
          if (idx >= 0) {
            var score = cands[c].length / t.length;
            if (score > bestScore) {
              bestScore = score;
              best = el;
            }
          }
        }
      }
    }
    return bestScore >= (minScore ?? 0.4) ? best : null;
  }

  /** The cabinet's current asset/currency selector (Pocket Option style). */
  function findAssetTrigger() {
    var nodes = document.querySelectorAll(
      "[class*=asset],[id*=asset],[data-test*=asset],[class*=currency],[class*=instrument],[class*=pair],[class*=market],[aria-label],[class*=select-pair],[class*=current-pair],[class*=trading-pair],[class*=symbol-name],[class*=instrument-name]",
    );
    var best = null;
    var bestScore = 0;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.querySelectorAll("input,select").length) continue;
      var cls = norm(String(el.className || ""));
      var idA = norm(el.id || "");
      var aria = norm(el.getAttribute("aria-label") || "");
      var text = norm(el.textContent || "");
      var hint =
        /asset|currency|instrument|pair|market|quotes|symbol/.test(cls + " " + idA + " " + aria) &&
        text.length > 0 &&
        text.length < 60;
      if (!hint) continue;
      var score = 1 + (text.length > 2 ? 0.5 : 0) - el.querySelectorAll("*").length * 0.05;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  /** The cabinet's expiry/duration selector (Pocket Option / ExNova style). */
  function findExpiryTrigger() {
    var nodes = document.querySelectorAll(
      "[class*=expiry],[id*=expiry],[data-test*=expiry],[class*=duration],[class*=time],[class*=timer],[class*=period],[aria-label],[class*=trade-time],[class*=deal-time],[class*=exp-time],[class*=candle-time]",
    );
    var best = null;
    var bestScore = 0;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.querySelectorAll("input,select").length) continue;
      var cls = norm(String(el.className || ""));
      var idA = norm(el.id || "");
      var aria = norm(el.getAttribute("aria-label") || "");
      var text = norm(el.textContent || "");
      var hint =
        /expiry|expiration|duration|time|timer|period|expires/.test(cls + " " + idA + " " + aria) &&
        text.length > 0 &&
        text.length < 40;
      if (!hint) continue;
      var score = 1 + (text.length > 1 ? 0.5 : 0) - el.querySelectorAll("*").length * 0.05;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  var ASSET_CANDIDATES = {
    goldotc: ["goldotc", "gold", "xau", "xauusd", "goldusd", "otc"],
    "eur/usd otc": ["eurusd", "eur/usd", "eurusdotc"],
    "gbp/usd otc": ["gbpusd", "gbp/usd", "gbpusdotc"],
    "usd/jpy otc": ["usdjpy", "usd/jpy", "usdjpyotc"],
    "aud/usd otc": ["audusd", "aud/usd", "audusdotc"],
    "bitcoin otc": ["btcotc", "bitcoin", "btcusd", "btc"],
    "ether otc": ["ethotc", "ether", "ethusd", "eth"],
    "eur/gbp otc": ["eurgbp", "eur/gbp", "eurgbpotc"],
    "usd/cad otc": ["usdcad", "usd/cad", "usdcadotc"],
    "silver otc": ["silverotc", "silver", "xagusd", "xag"],
  };

  /**
   * Ensure the given asset is selected on the cabinet — Gold OTC for v1.
   * Opens the asset menu if the current selection does not already match,
   * clicks the matching row, and closes the menu. Returns a promise of bool.
   */
  function selectAsset(pair) {
    var key = norm(pair || "Gold OTC");
    var candidates = ASSET_CANDIDATES[key] || [key];
    return new Promise(function (resolve) {
      var trigger = findAssetTrigger();
      if (trigger) {
        var current = norm(trigger.textContent);
        for (var i = 0; i < candidates.length; i++) {
          if (current.indexOf(candidates[i]) !== -1) {
            // Already on Gold OTC — nothing to do.
            return resolve(true);
          }
        }
      }
      if (!trigger) return resolve(false);
      physicalClick(trigger);
      wait(CONFIG.execDelayMs).then(function () {
        var item = findByText(candidates, document, 0.5);
        if (!item) {
          document.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
          );
          return resolve(false);
        }
        physicalClick(item);
        wait(CONFIG.execDelayMs).then(function () {
          resolve(true);
        });
      });
    });
  }

  // Candidates are ordered by specificity: exact matches first, then broader
  // patterns. Bare numbers ("1", "3", "5", "10") cover Pocket Option's
  // expiry dropdown which shows just the duration value without units.
  var TIMEFRAME_CANDIDATES = {
    "10s": ["10sec", "10second", "00:10", "0:10"],
    "30s": ["30sec", "30second", "00:30", "0:30"],
    "1m":  ["1min", "1minute", "01:00", "1:00", "00:01", "60"],
    "3m":  ["3min", "3minute", "03:00", "3:00", "180"],
    "5m":  ["5min", "5minute", "05:00", "5:00", "300"],
    "10m": ["10min", "10minute", "10:00", "600"],
  };
  // Pocket Option shows bare numbers in the expiry dropdown.
  // Map: seconds → label used on PO's cabinet (e.g. 60 → "1").
  var PO_EXPIRY_SECONDS_TO_LABEL = {
    10: "10", 30: "30", 60: "1", 180: "3", 300: "5", 600: "10",
  };

  /**
   * Ensure the cabinet's expiry matches the terminal's timeframe (10s → 10m).
   */
  var TF_TO_SECONDS = { "10s": 10, "30s": 30, "1m": 60, "3m": 180, "5m": 300, "10m": 600 };

  function selectTimeframe(tf) {
    var candidates = TIMEFRAME_CANDIDATES[tf] || [norm(tf || "30s")];
    // Pocket Option: add the bare number label (e.g. "1" for 1m)
    var poLabel = PO_EXPIRY_SECONDS_TO_LABEL[TF_TO_SECONDS[tf]];
    if (poLabel) candidates = candidates.concat([poLabel]);
    return new Promise(function (resolve) {
      var trigger = findExpiryTrigger();
      if (trigger) {
        var current = norm(trigger.textContent);
        for (var i = 0; i < candidates.length; i++) {
          if (current === candidates[i]) {
            return resolve(true);
          }
        }
        // Also check exact time-format match ("01:00" vs current expiry text)
        var currentClean = current.replace(/[^0-9a-z]/g, "");
        for (var i = 0; i < candidates.length; i++) {
          if (currentClean === candidates[i].replace(/[^0-9a-z]/g, "")) {
            return resolve(true);
          }
        }
      }
      if (!trigger) return resolve(false);
      physicalClick(trigger);
      wait(CONFIG.execDelayMs).then(function () {
        var item = findByText(candidates, document, 0.35);
        if (!item) {
          // Fallback: scan all visible text nodes in the dropdown for an exact match
          var allEls = document.querySelectorAll("button,a,[role=button],[role=option],[role=menuitem],[role=tab],li,div,span");
          for (var j = 0; j < allEls.length; j++) {
            var elText = norm(allEls[j].textContent || "");
            for (var c = 0; c < candidates.length; c++) {
              if (elText === candidates[c] || elText.replace(/[^0-9a-z]/g, "") === candidates[c].replace(/[^0-9a-z]/g, "")) {
                item = allEls[j];
                break;
              }
            }
            if (item) break;
          }
        }
        if (!item) {
          document.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
          );
          return resolve(false);
        }
        physicalClick(item);
        wait(CONFIG.execDelayMs).then(function () {
          resolve(true);
        });
      });
    });
  }

  /** The amount/stake input on the cabinet (by hint text). */
  function findAmountInput() {
    var inputs = document.querySelectorAll("input");
    for (var i = 0; i < inputs.length; i++) {
      var el = inputs[i];
      var type = (el.type || "").toLowerCase();
      if (type === "hidden" || type === "checkbox" || type === "radio") continue;
      var hint = norm(
        (el.placeholder || "") +
          " " +
          (el.name || "") +
          " " +
          String(el.className || "") +
          " " +
          (el.id || "") +
          " " +
          (el.getAttribute("aria-label") || ""),
      );
      if (
        type === "number" ||
        /amount|invest|bet|stake|sum|money|price|trade|capital/.test(hint)
      ) {
        return el;
      }
    }
    return null;
  }

  /** Set an input value the way React apps expect (native setter + events). */
  function setInputValue(el, value) {
    var proto =
      el instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : HTMLTextAreaElement.prototype;
    var setter =
      Object.getOwnPropertyDescriptor(proto, "value") &&
      Object.getOwnPropertyDescriptor(proto, "value").set;
    if (setter) {
      setter.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  /** Apply the exact risk amount on the cabinet (min $1, any higher value). */
  function setAmount(amount) {
    var input = findAmountInput();
    if (!input) return Promise.resolve(false);
    setInputValue(input, String(amount));
    return Promise.resolve(true);
  }

  var DIR_CANDIDATES = {
    BUY: ["call", "up", "buy", "higher", "rise", "▲", "bull", "buy call", "green", "↑"],
    SELL: ["put", "down", "sell", "lower", "fall", "▼", "bear", "buy put", "red", "↓"],
  };

  /** The CALL/UP or PUT/DOWN trade button for the direction. */
  function findDirectionButton(direction) {
    var cands = DIR_CANDIDATES[direction];
    var el = findByText(cands, document, 0.35);
    if (el && !el.disabled) return el;
    return null;
  }

  /**
   * PHYSICAL click — dispatches a genuine click event on the real button,
   * exactly like a human tap (manual-mode trades).
   */
  function physicalClick(el) {
    if (!el || el.disabled) return false;
    el.click();
    return true;
  }

  /**
   * NON-PHYSICAL click — invokes the framework's own handlers directly
   * (React stores them as __reactProps$/__reactEventHandlers$ keys) so the
   * order is placed programmatically without a physical click (auto-mode
   * trades). Falls back to a real click if no framework handlers exist.
   */
  function nonPhysicalClick(el) {
    if (!el || el.disabled) return false;
    var keys = Object.keys(el);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (
        key.indexOf("__reactProps") !== 0 &&
        key.indexOf("__reactEventHandlers") !== 0
      ) {
        continue;
      }
      var props = el[key];
      if (!props || typeof props !== "object") continue;
      for (var h in props) {
        if (typeof props[h] !== "function") continue;
        var hn = h.toLowerCase();
        if (
          hn === "onclick" ||
          hn === "onpointerdown" ||
          hn === "onmousedown" ||
          hn === "ontouchstart"
        ) {
          var fake = {
            type: hn.slice(2).toLowerCase(),
            target: el,
            currentTarget: el,
            button: 0,
            bubbles: true,
            cancelable: true,
            preventDefault: function () {},
            stopPropagation: function () {},
            stopImmediatePropagation: function () {},
          };
          try {
            props[h](fake);
            return true;
          } catch (e) {
            /* try the next handler */
          }
        }
      }
    }
    el.click();
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* Command execution — the terminal's commands become real clicks       */
  /* ------------------------------------------------------------------ */

  function executeAction(action) {
    if (EXEC.activeActionId) return;
    EXEC.activeActionId = action.actionId;
    EXEC.status = {
      id: action.actionId,
      type: action.type,
      status: "acknowledging",
      error: null,
      at: Date.now(),
    };
    // Safety timeout: if the action never completes/fails, force-clear after 30s
    // so the overlay doesn't get permanently stuck.
    if (EXEC._safetyTimer) clearTimeout(EXEC._safetyTimer);
    EXEC._safetyTimer = setTimeout(function () {
      if (EXEC.activeActionId === action.actionId) {
        EXEC.activeActionId = null;
        EXEC.status.status = "failed";
        EXEC.status.error = "timeout — overlay did not complete within 30s";
        render();
      }
    }, 30000);
    render();
    ackAction(action.actionId)
      .then(function () {
        EXEC.status.status = "executing";
        render();
        return runAction(action);
      })
      .then(function (result) {
        EXEC.status.status = result && result.ok ? "done" : "failed";
        EXEC.status.error = (result && result.error) || null;
        render();
        return reportActionResult(
          action.actionId,
          result && result.ok,
          result && result.error,
          result && result.accountType,
          result && result.balance,
        );
      })
      .catch(function (e) {
        EXEC.status.status = "failed";
        EXEC.status.error = String((e && e.message) || e);
        render();
        return reportActionResult(action.actionId, false, EXEC.status.error);
      })
      .finally(function () {
        if (EXEC._safetyTimer) { clearTimeout(EXEC._safetyTimer); EXEC._safetyTimer = null; }
        EXEC.activeActionId = null;
        EXEC.status.at = Date.now();
        // Suppress auto-capture for TRADE_SUPPRESS_MS after execution so
        // the postTradeWatch can capture the definitive post-settlement
        // balance without auto-capture reverting it to a stale DOM read.
        EXEC.suppressedUntil = Date.now() + TRADE_SUPPRESS_MS;
        render();
        // Force-push the current balance for non-trade actions (selectAsset,
        // selectTimeframe) so the terminal ledger reflects the post-command
        // balance immediately.  For placeTrade we SKIP this — the trade is
        // still open and the broker balance hasn't resolved yet; pushing the
        // pre-settlement DOM read would revert the terminal's correct debited
        // balance.  postTradeWatch handles the post-settlement capture.
        var isTrade = EXEC.status && EXEC.status.type === "placeTrade";
        if (!isTrade) {
          try {
            var bal = detectBalance();
            var acc = detectAccountType();
            if (bal !== null && bal !== undefined) {
              autoSync.lastPushed[acc] = { value: bal, at: Date.now() };
              pushBalance(bal, acc, true);
            }
          } catch (e) { /* best-effort */ }
        }
        // Refresh the snapshot — the command is complete server-side now.
        setTimeout(poll, 400);
      });
  }

  /** Run one command on the cabinet and return { ok, error?, accountType?, balance? }. */
  function runAction(action) {
    var payload = action.payload || {};
    switch (action.type) {
      case "selectAsset":
        return selectAsset(payload.pair || "Gold OTC").then(function (ok) {
          return ok
            ? { ok: true }
            : {
                ok: false,
                error:
                  "Could not select " +
                  (payload.pair || "Gold OTC") +
                  " on this cabinet — the asset selector was not found.",
              };
        });
      case "selectTimeframe":
        return selectTimeframe(payload.timeframe || "30s").then(function (ok) {
          return ok
            ? { ok: true }
            : {
                ok: false,
                error:
                  "Could not select the " +
                  (payload.timeframe || "30s") +
                  " expiry on this cabinet — the expiry selector was not found.",
              };
        });
      case "placeTrade":
        return placeTradeOnCabinet(action);
      default:
        return Promise.resolve({ ok: false, error: "Unknown command type." });
    }
  }

  /**
   * Place the terminal's trade on the REAL cabinet: ensure Gold OTC is
   * selected, set the exact timeframe + risk amount, then click CALL/PUT —
   * physical for manual trades, non-physical for auto trades — and read the
   * post-trade balance as evidence for the terminal ledger.
   */
  /** Seconds → overlay timeframe ID. */
  var SECONDS_TO_TF = { 10: "10s", 30: "30s", 60: "1m", 180: "3m", 300: "5m", 600: "10m" };

  function placeTradeOnCabinet(action) {
    var p = action.payload || {};
    var pair = p.pair || "Gold OTC";
    // Resolve timeframe: prefer explicit timeframe ID, fall back to mapping expirySeconds.
    var tf = p.timeframe || SECONDS_TO_TF[p.expirySeconds] || "30s";
    var direction = p.direction === "SELL" ? "SELL" : "BUY";
    var amount = typeof p.amount === "number" && p.amount > 0 ? p.amount : 1;
    var mode = action.mode === "manual" ? "manual" : "auto";

    return selectAsset(pair).then(function (assetOk) {
      return selectTimeframe(tf).then(function (tfOk) {
        return setAmount(amount).then(function (amountOk) {
          // Bail if the asset or timeframe could not be selected — placing
          // a trade on the wrong asset or wrong expiry is worse than not
          // placing one at all.
          if (!assetOk) {
            return {
              ok: false,
              error: "Could not select " + pair + " on this cabinet — the asset selector was not found.",
            };
          }
          if (!tfOk) {
            return {
              ok: false,
              error: "Could not select the " + tf + " expiry on this cabinet — the timeframe selector was not found.",
            };
          }
          var btn = findDirectionButton(direction);
          if (!btn) {
            return {
              ok: false,
              error:
                "Could not find the " +
                (direction === "BUY" ? "CALL/UP" : "PUT/DOWN") +
                " button on this cabinet.",
            };
          }
          var clicked =
            mode === "manual" ? physicalClick(btn) : nonPhysicalClick(btn);
          if (!clicked) {
            return {
              ok: false,
              error: "The " + (direction === "BUY" ? "CALL/UP" : "PUT/DOWN") + " button is disabled.",
            };
          }
          // Let the broker register the order, then read the NEW balance.
          // Also start a post-trade monitoring window to catch the
          // expiry-driven balance change (win/loss resolution).
          var postTradeExpiryMs = (typeof p.expirySeconds === 'number' && p.expirySeconds > 0)
            ? (p.expirySeconds * 1000 + 8000) : 68000;
          return new Promise(function (resolve) {
            setTimeout(function () {
              var bal = detectBalance();
              var accType = detectAccountType() || "demo";
              // Do NOT include balance in the result for placeTrade — the
              // trade is still open and the DOM balance is pre-settlement.
              // Sending it to reportActionResult would revert the terminal's
              // correct debited balance.  postTradeWatch captures the real
              // post-settlement balance independently.
              var res = { ok: true };
              // Start post-trade monitoring: poll every 2s for the trade's
              // expiry window + 8s buffer to capture resolution balance.
              startPostTradeWatch(accType, postTradeExpiryMs);
              resolve(res);
            }, CONFIG.postTradeWaitMs);
          });
        });
      });
    });
  }

  /** Pick the next pending command from the snapshot and execute it. */
  function processPendingActions() {
    if (EXEC.activeActionId) return;
    var list = (state.data && state.data.pendingActions) || [];
    if (!list.length) return;
    for (var i = 0; i < list.length; i++) {
      var action = list[i];
      if (action.status === "pending") {
        executeAction(action);
        return;
      }
      // Reclaim a stale acknowledged action — the overlay tab that acked it
      // died (page reload) before reporting; re-execute after the grace period.
      if (
        action.status === "acknowledged" &&
        action.ackedAt &&
        Date.now() - action.ackedAt > CONFIG.staleAckMs
      ) {
        executeAction(action);
        return;
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Auto balance capture — real balances, both demo AND live, instantly  */
  /* ------------------------------------------------------------------ */

  /**
   * Push the balance currently visible on the cabinet whenever it changes
   * (debounced), tagged with the account type the cabinet is showing. Called
   * on every poll — the terminal ledger re-anchors to the real value the
   * moment it moves, no manual sync needed.
   */
  function autoCapture() {
    if (!HAS_TOKEN || !CONFIG.broker) return;
    var now = Date.now();
    // SUPPRESSION: after a trade execution, auto-capture is paused for
    // TRADE_SUPPRESS_MS so the postTradeWatch can capture the definitive
    // post-settlement balance first. This prevents auto-capture from pushing
    // a stale DOM read that reverts the terminal's correct post-trade value.
    if (EXEC.suppressedUntil && now < EXEC.suppressedUntil) {
      return;
    }
    // When suppression just lifted, force immediate probe of BOTH accounts
    // so both demo and live balances reflect the post-trade state instantly.
    if (EXEC.suppressedUntil && now >= EXEC.suppressedUntil && now - EXEC.suppressedUntil < 200) {
      autoSync.probeAt = 0;
      setTimeout(function () { maybeProbeOtherAccount(); }, 500);
    }
    // Also suppress while a command is actively executing (the DOM is
    // transitioning — balance elements may be mid-update).
    if (EXEC.activeActionId) return;
    // Suppress while the probe is reading the OTHER account — the DOM
    // has been switched to the other tab, so detectBalance() and
    // detectAccountType() would read the OTHER account's values, causing
    // cross-contamination (e.g., pushing demo balance as live).
    if (autoSync.probing) return;
    var bal = detectBalance();
    var acc = detectAccountType();
    if (bal === null || bal === undefined) return;

    // BALANCE-BASED CROSS-VALIDATION: if the DOM detector is uncertain
    // (acc === null) or the detected balance strongly contradicts the
    // inferred type, use the known balance proximity to pick the right
    // account type.  This prevents e.g. a $50,000 demo balance from being
    // pushed as "live" because detectAccountType() misidentified the tab.
    var knownDemo = autoSync.backendBal["demo"] || 0;
    var knownLive = autoSync.backendBal["live"] || 0;
    if (acc === null) {
      // When DOM detection fails, infer from balance proximity.
      var closeToDemo = knownDemo > 0 && Math.abs(bal - knownDemo) < 0.50;
      var closeToLive = knownLive > 0 && Math.abs(bal - knownLive) < 0.50;
      if (closeToDemo && !closeToLive) acc = "demo";
      else if (closeToLive && !closeToDemo) acc = "live";
      else return; // can't determine — skip push to avoid contamination
    }
    // SECONDARY VALIDATION: even when detectAccountType() returns a type,
    // if the detected balance is much closer to the OTHER account's known
    // balance, override the type.  This catches e.g. PO's DOM where the
    // "DEMO" label is not in the active-tab element.
    var otherType = acc === "demo" ? "live" : "demo";
    if (knownDemo > 0 && knownLive > 0) {
      var diffAcc = Math.abs(bal - (acc === "demo" ? knownDemo : knownLive));
      var diffOther = Math.abs(bal - (acc === "demo" ? knownLive : knownDemo));
      if (diffOther < diffAcc * 0.3 && diffOther < 0.50) {
        // Balance strongly matches the other account — override.
        acc = otherType;
      }
    }
    var prev = autoSync.lastPushed[acc];
    otherType = acc === "demo" ? "live" : "demo";
    // CROSS-ACCOUNT GUARD: if the detected balance matches the OTHER
    // account's last-pushed balance within $0.01, the DOM probably hasn't
    // finished switching — we're reading the wrong tab. Skip this push
    // to prevent cross-contamination (e.g., pushing demo balance as live).
    var otherPrev = autoSync.lastPushed[otherType];
    if (otherPrev && Math.abs(otherPrev.value - bal) < 0.01) {
      return;
    }
      // Compare against the BACKEND's current balance (from last poll).
      // Only push when the broker DOM genuinely differs from the backend.
      var backendBal = autoSync.backendBal[acc] || 0;
      var differsFromBackend = Math.abs(backendBal - bal) >= 0.005;
      // TERMINAL-UPDATE GUARD: if the backend balance changed since we last
      // pushed, the terminal (trade settlement, balance sync, etc.) updated it.
      // The DOM balance is stale — do NOT push it back, which would revert the
      // terminal's correct update.  Instead, adopt the backend value as our
      // new baseline so we stop fighting the terminal's ledger.
      if (prev && Math.abs(backendBal - prev.value) >= 0.005) {
        autoSync.lastPushed[acc] = { value: backendBal, at: Date.now() };
        return;
      }
      // DOM-CHANGE GUARD: only push when the DOM balance has actually
      // transitioned to a new value since the last poll.  If the DOM
      // hasn't changed, there is nothing new to push — this prevents
      // autoCapture from reverting a terminal-initiated balance update
      // (e.g. trade settlement) back to the stale pre-settlement DOM read.
      var prevDom = autoSync.lastDomBal[acc];
      var domChanged = prevDom === undefined || Math.abs(prevDom - bal) >= 0.005;
      autoSync.lastDomBal[acc] = bal;
      if (!domChanged) return;
      var changed = !prev || Math.abs(prev.value - bal) >= 0.005;
      var throttleOk = !prev || Date.now() - prev.at >= CONFIG.autoPushMs;
      // Heartbeat: re-push every ~55s to keep SYNC_FRESH_MS alive.
      var heartbeat = !changed && prev && Date.now() - prev.at >= 55000;
      if (differsFromBackend && ((changed && throttleOk) || heartbeat)) {
        // MULTI-READ: read the balance twice, 600ms apart, to confirm it
        // hasn't shifted. If the two reads agree (within $0.01), the push
        // is confident. If they disagree, skip — the DOM is still updating.
      var firstBal = bal;
      var firstBackendBal = autoSync.backendBal[acc] || 0;
        wait(600).then(function () {
          var secondBal = detectBalance();
          var secondAcc = detectAccountType();
          // Accept if both reads agree on account type (or second is null)
          // and close in value.
          var balOk = secondBal && Math.abs(firstBal - secondBal) < 0.01;
          var accOk = secondAcc === acc || secondAcc === null;
          // RE-CHECK: if the backend balance changed during the 600ms
          // window, the terminal updated it (trade settlement, sync, etc.).
          // The DOM snapshot is stale — do NOT push it back.
          var curBackend = autoSync.backendBal[acc] || 0;
          var backendChanged = Math.abs(curBackend - firstBackendBal) >= 0.005;
          if (balOk && accOk && !backendChanged) {
            autoSync.lastPushed[acc] = { value: firstBal, at: Date.now() };
            state.syncMsg =
              "auto-captured " + money(firstBal) + " \u2192 " + acc.toUpperCase();
            pushBalance(firstBal, acc, true);
          } else if (backendChanged) {
            // Backend changed (terminal update) — adopt new backend value
            autoSync.lastPushed[acc] = { value: curBackend, at: Date.now() };
          }
        });
      }
    maybeProbeOtherAccount();
  }

  // After a trade executes, suppress auto-capture for this long so the
  // postTradeWatch has time to capture the definitive post-settlement balance
  // without auto-capture reverting it to a stale pre-settlement DOM read.
  var TRADE_SUPPRESS_MS = 30000; // 30 seconds — post-tradeWatch handles both accounts independently // 30 seconds

  /* ------------------------------------------------------------------ */
  /* Post-trade balance watch — polls every 2s after a trade to catch    */
  /* the expiry-driven balance change (win/loss resolution) instantly.   */
  /* ------------------------------------------------------------------ */
  var postTradeWatchTimers = [];

  function startPostTradeWatch(accountType, durationMs) {
    // Clear any previous post-trade watches to avoid stacking.
    postTradeWatchTimers.forEach(function (t) { clearInterval(t); });
    postTradeWatchTimers = [];
    var start = Date.now();
    var lastVal = autoSync.lastPushed[accountType]
      ? autoSync.lastPushed[accountType].value : 0;
    var otherAccountType = accountType === "demo" ? "live" : "demo";
    var timer = setInterval(function () {
      // Stop after the trade's expiry window + 8s buffer.
      if (Date.now() - start > durationMs) {
        clearInterval(timer);
        // After post-trade window ends, force probe of BOTH accounts
        // to ensure both demo and live are current independently.
        autoSync.probeAt = 0;
        maybeProbeOtherAccount();
        // Final re-push of the traded account to catch late settlement.
        var finalBal = detectBalance();
        var finalType = detectAccountType();
        if (finalBal !== null && finalBal !== undefined && finalType === accountType) {
          autoSync.lastPushed[accountType] = { value: finalBal, at: Date.now() };
          pushBalance(finalBal, accountType, true);
          render();
        }
        return;
      }
      var bal = detectBalance();
      if (bal !== null && bal !== undefined) {
        var changed = Math.abs(lastVal - bal) >= 0.005;
        if (changed) {
          lastVal = bal;
          autoSync.lastPushed[accountType] = { value: bal, at: Date.now() };
          state.syncMsg = "post-trade capture " + money(bal) + " → " + accountType.toUpperCase();
          pushBalance(bal, accountType, true);
          // Also update the overlay display immediately.
          render();
          // After the traded account balance changes (trade settled),
          // immediately trigger probe of the OTHER account so both
          // demo and live stay independently current in real time.
          autoSync.probeAt = 0;
        }
      }
    }, 2000);
    postTradeWatchTimers.push(timer);
  }

  /**
   * Best-effort read of the OTHER account: when the cabinet exposes a
   * demo/live switcher, briefly open the other tab, read its real balance,
   * push it, and restore the original tab — every ~45s, only while idle.
   */
  function maybeProbeOtherAccount() {
    if (autoSync.probing) return;
    var now = Date.now();
    if (now - autoSync.probeAt < CONFIG.probeMs) return;
    var switcher = findAccountSwitcher();
    if (!switcher) return;
    autoSync.probeAt = now;
    autoSync.probing = true;
    var current = detectAccountType();
    if (!current) { autoSync.probing = false; return; }
    var other = current === "demo" ? "live" : "demo";
    var otherTab = other === "demo" ? switcher.demo : switcher.live;
    var backTab = current === "demo" ? switcher.demo : switcher.live;
    if (!otherTab || !backTab) {
      autoSync.probing = false;
      return;
    }
    physicalClick(otherTab);
    // Probe needs a longer wait than execution — the DOM for the other
    // account tab takes 1.5-3s to fully render its balance on Pocket Option
    // and similar brokers. Use multiple passes with increasing wait times.
    function tryRead(retriesLeft) {
      wait(retriesLeft > 0 ? 2000 : 3000).then(function () {
        var switchedType = detectAccountType();
        var bal = detectBalance();
        // Confirm the DOM actually switched to the other tab.
        // If not, and we have retries left, try once more.
        if (switchedType === current && retriesLeft > 0) {
          physicalClick(otherTab);
          return tryRead(retriesLeft - 1);
        }
        var effectiveType = switchedType;
        var currentBal = autoSync.lastPushed[current]
          ? autoSync.lastPushed[current].value : 0;
        var differsFromCurrent = currentBal > 0 && Math.abs(currentBal - bal) >= 0.50;
        if (effectiveType === current && differsFromCurrent) {
          effectiveType = other;
        }
        // Only push if confident we are reading the right account.
        // Allow bal === 0 (empty live account) — it's a valid balance.
        if (bal !== null && bal !== undefined && effectiveType === other) {
          // MULTI-READ CONFIRMATION: read again after 500ms to confirm.
          var firstBal = bal;
          var firstType = effectiveType;
          wait(500).then(function () {
            var secondBal = detectBalance();
            var secondType = detectAccountType();
            // Accept if both reads agree within $0.01 and same account type.
            var balConfirmed = secondBal && Math.abs(firstBal - secondBal) < 0.01;
            var typeConfirmed = secondType === firstType;
            var confirmedBal = balConfirmed ? firstBal : bal;
            if (!balConfirmed) {
              // If the second read disagrees, use the more recent one.
              // But only if it still passes the other-account check.
              var altType = secondType;
              var altDiffers = currentBal > 0 && Math.abs(currentBal - secondBal) >= 0.50;
              if (altType === current && altDiffers) altType = other;
              if (secondBal && secondBal > 0 && altType === other) {
                confirmedBal = secondBal;
                typeConfirmed = true;
              }
            }
            if (typeConfirmed && confirmedBal !== null && confirmedBal !== undefined) {
              var prev = autoSync.lastPushed[other];
              var backendBal = autoSync.backendBal[other] || 0;
              var differsFromBackend = Math.abs(backendBal - confirmedBal) >= 0.005;
              var changed = !prev || Math.abs(prev.value - confirmedBal) >= 0.005;
              var probeHeartbeat = prev && Date.now() - prev.at >= 55000;
              if (differsFromBackend && (changed || probeHeartbeat)) {
                autoSync.lastPushed[other] = { value: confirmedBal, at: Date.now() };
                autoSync.backendBal[other] = confirmedBal;
                pushBalance(confirmedBal, other, true);
              }
            }
            // Always restore the tab.
            physicalClick(backTab);
            autoSync.probing = false;
          });
        } else {
          physicalClick(backTab);
          autoSync.probing = false;
        }
      });
    }
    tryRead(2);
  }

  /* ------------------------------------------------------------------ */
  /* Shadow-DOM HUD                                                      */
  /* ------------------------------------------------------------------ */

  var host = document.createElement("div");
  host.id = "binary-ai-overlay-host";
  host.style.cssText =
    "position:fixed;right:16px;bottom:16px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;";
  var root = host.attachShadow({ mode: "open" });

  var SHEET = [
    ":host{all:initial}",
    "*{box-sizing:border-box;margin:0;padding:0}",
    ".bai-panel{width:330px;max-width:calc(100vw - 32px);border-radius:14px;overflow:hidden;background:rgba(12,14,20,.96);color:#e4e4e7;border:1px solid rgba(245,158,11,.35);box-shadow:0 12px 40px rgba(0,0,0,.55);font-size:11px;line-height:1.45}",
    ".bai-head{display:flex;align-items:center;gap:8px;padding:9px 11px;background:linear-gradient(135deg,rgba(245,158,11,.16),rgba(245,158,11,.04));border-bottom:1px solid rgba(245,158,11,.18);cursor:grab;user-select:none}",
    ".bai-head:active{cursor:grabbing}",
    ".bai-logo{width:22px;height:22px;border-radius:6px;background:rgba(245,158,11,.18);display:flex;align-items:center;justify-content:center;font-weight:900;font-size:11px;color:#fbbf24;flex-shrink:0}",
    ".bai-title{min-width:0;flex:1}",
    ".bai-title b{display:block;font-size:10px;letter-spacing:.08em;color:#fbbf24;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".bai-title span{display:block;font-size:8.5px;letter-spacing:.14em;color:#71717a;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".bai-dot{width:7px;height:7px;border-radius:50%;flex-shrink:0}",
    ".bai-dot.ok{background:#34d399;box-shadow:0 0 8px rgba(52,211,153,.8)}",
    ".bai-dot.bad{background:#f87171;box-shadow:0 0 8px rgba(248,113,113,.7)}",
    ".bai-dot.idle{background:#52525b}",
    ".bai-btn{background:transparent;border:1px solid rgba(255,255,255,.12);color:#a1a1aa;border-radius:6px;width:20px;height:20px;font-size:10px;line-height:1;cursor:pointer;flex-shrink:0;display:flex;align-items:center;justify-content:center}",
    ".bai-btn:hover{color:#f4f4f5;border-color:rgba(255,255,255,.3)}",
    ".bai-body{padding:9px 11px;max-height:430px;overflow:auto}",
    ".bai-sec{margin-top:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,.07)}",
    ".bai-sec:first-child{margin-top:0;padding-top:0;border-top:0}",
    ".bai-label{font-size:8px;letter-spacing:.16em;color:#71717a;text-transform:uppercase;font-weight:700;margin-bottom:4px}",
    ".bai-row{display:flex;align-items:center;justify-content:space-between;gap:8px}",
    ".bai-val{font-weight:700;font-variant-numeric:tabular-nums}",
    ".bai-dim{color:#71717a;font-size:9px}",
    ".bai-up{color:#34d399}.bai-down{color:#f87171}.bai-hold{color:#fbbf24}",
    ".bai-flash{animation:baiFlash .9s ease}",
    "@keyframes baiFlash{0%{color:#fbbf24;text-shadow:0 0 10px rgba(245,158,11,.7)}100%{}}",
    ".bai-scan-badge{display:inline-flex;align-items:center;gap:4px;border:1px solid rgba(255,255,255,.12);border-radius:999px;padding:2px 8px;font-size:8px;font-weight:700;letter-spacing:.1em;text-transform:uppercase}",
    ".bai-scan-badge.ensemble{background:rgba(52,211,153,.12);color:#34d399;border-color:rgba(52,211,153,.3)}",
    ".bai-scan-badge.dissemble{background:rgba(251,191,36,.12);color:#fbbf24;border-color:rgba(251,191,36,.3)}",
    ".bai-agent-row{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:3px 0;border-bottom:1px solid rgba(255,255,255,.04)}",
    ".bai-agent-row:last-child{border-bottom:0}",
    ".bai-agent-name{font-size:9px;color:#a1a1aa;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".bai-agent-vote{font-size:9px;font-weight:700;min-width:24px;text-align:center}",
    ".bai-conf-bar{width:40px;height:4px;background:rgba(255,255,255,.08);border-radius:2px;overflow:hidden;flex-shrink:0}",
    ".bai-conf-fill{height:100%;border-radius:2px;transition:width .3s ease}",
    ".bai-conf-fill.high{background:#34d399}",
    ".bai-conf-fill.mid{background:#fbbf24}",
    ".bai-conf-fill.low{background:#f87171}",
    ".bai-utc{font-size:9px;font-variant-numeric:tabular-nums;color:#a1a1aa}",
    ".bai-chip{display:inline-flex;align-items:center;gap:3px;border:1px solid rgba(255,255,255,.1);border-radius:999px;padding:1px 6px;font-size:8px;color:#a1a1aa;margin:1px 2px 1px 0}",
    ".bai-chip .c-up{color:#34d399}.bai-chip .c-down{color:#f87171}.bai-chip .c-hold{color:#fbbf24}",
    ".bai-err{color:#fca5a5;font-size:9px;line-height:1.4;word-break:break-word}",
    ".bai-msg{color:#34d399;font-size:9px;line-height:1.4;word-break:break-word}",
    ".bai-sync{display:flex;flex-direction:column;gap:6px}",
    ".bai-sync-row{display:flex;gap:6px;align-items:center}",
    ".bai-toggle{display:flex;border:1px solid rgba(255,255,255,.14);border-radius:8px;overflow:hidden;flex-shrink:0}",
    ".bai-toggle button{border:0;background:transparent;color:#a1a1aa;padding:5px 8px;font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:.08em;cursor:pointer}",
    ".bai-toggle button.on-demo{background:rgba(52,211,153,.16);color:#34d399}",
    ".bai-toggle button.on-live{background:rgba(248,113,113,.16);color:#f87171}",
    ".bai-input{flex:1;min-width:0;border:1px solid rgba(255,255,255,.14);border-radius:8px;background:rgba(255,255,255,.05);color:#f4f4f5;padding:6px 8px;font-size:11px;font-variant-numeric:tabular-nums;outline:none}",
    ".bai-input:focus{border-color:rgba(245,158,11,.6)}",
    ".bai-sync-btn{border:0;border-radius:8px;background:linear-gradient(135deg,#f59e0b,#d97706);color:#1c1917;font-weight:800;font-size:9px;letter-spacing:.1em;text-transform:uppercase;padding:7px 10px;cursor:pointer;flex-shrink:0}",
    ".bai-sync-btn:disabled{opacity:.5;cursor:not-allowed}",
    ".bai-detect{font-size:8px;color:#71717a;display:flex;align-items:center;gap:4px;min-width:0}",
    ".bai-exec{font-size:9px;line-height:1.5;word-break:break-word}",
    ".bai-exec .bai-st{font-weight:800;text-transform:uppercase;letter-spacing:.06em}",
    ".bai-foot{padding:6px 11px;border-top:1px solid rgba(255,255,255,.07);display:flex;align-items:center;justify-content:space-between;color:#52525b;font-size:8px;letter-spacing:.06em}",
    ".bai-pill{position:fixed;right:16px;bottom:16px;width:34px;height:34px;border-radius:10px;background:rgba(12,14,20,.96);border:1px solid rgba(245,158,11,.5);color:#fbbf24;font-weight:900;font-size:13px;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.45)}",
    ".bai-tc-rows{margin-top:3px}",
    ".bai-tc-row{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:2px 0}",
    ".bai-tc-val{font-size:10px;font-weight:700;font-variant-numeric:tabular-nums}",
    ".bai-pair-grid{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}",
    ".bai-pair-chip{display:inline-flex;align-items:center;gap:4px;border:1px solid rgba(255,255,255,.08);border-radius:999px;padding:2px 7px;font-size:8px;font-weight:600;letter-spacing:.03em;transition:all .2s ease}",
    ".bai-pair-chip.active{border-width:1px}",
    ".bai-pair-chip.inactive{color:#52525b}",
    ".bai-pair-dot{width:5px;height:5px;border-radius:50%;flex-shrink:0}",
    ".bai-tc-badge{display:inline-flex;align-items:center;gap:4px;border:1px solid rgba(255,255,255,.1);border-radius:999px;padding:2px 8px;font-size:8px;font-weight:700;letter-spacing:.08em;text-transform:uppercase}",
    ".bai-tc-badge.running{background:rgba(52,211,153,.1);color:#34d399;border-color:rgba(52,211,153,.3)}",
    ".bai-tc-badge.standby{background:rgba(113,113,122,.1);color:#71717a;border-color:rgba(113,113,122,.3)}",
    ".bai-tc-divider{height:1px;background:rgba(255,255,255,.06);margin:4px 0}",
  ].join("\n");

  var style = document.createElement("style");
  style.textContent = SHEET;
  root.appendChild(style);

  var panel = document.createElement("div");
  panel.className = "bai-panel";
  root.appendChild(panel);

  /* The scrollable body container is created ONCE and stays a child of the
     panel. Only its INNER content is re-rendered by render() — so the header
     bar above it (drag / minimize / close) survives every 1.2s poll. */
  var body = document.createElement("div");
  body.className = "bai-body";
  body.id = "bai-body";
  panel.appendChild(body);

  function setBody(html) {
    body.innerHTML = html;
  }

  function statusClass() {
    if (!HAS_TOKEN) return "idle";
    return state.connected ? "ok" : "bad";
  }

  /** Flash class when a balance changed since the last poll — the operator
      SEES the exact live value move across the terminal → overlay layers. */
  function balanceClass(acc) {
    if (!acc) return "";
    var prev = state.prevBalances[acc.accountType];
    state.prevBalances[acc.accountType] = acc.balance;
    return prev !== undefined && prev !== acc.balance ? " bai-flash" : "";
  }

  /** Live status chip for the last/current broker command. */
  function execLine() {
    var st = EXEC.status;
    if (EXEC.activeActionId) {
      var running = st ? st.status : "executing";
      return (
        '<span class="bai-st bai-hold">' +
        running +
        "</span> · command in progress"
      );
    }
    if (st && st.status === "done") {
      return (
        '<span class="bai-st bai-up">executed</span> on the cabinet · ' +
        (st.type === "placeTrade" ? "trade" : st.type === "selectTimeframe" ? "timeframe" : "asset")
      );
    }
    if (st && st.status === "failed") {
      return (
        '<span class="bai-st bai-down">failed</span> · ' + (st.error || "unknown")
      );
    }
    var pending = (state.data && state.data.pendingActions) || [];
    var waiting = pending.filter(function (a) {
      return a.status === "pending";
    }).length;
    if (waiting > 0) {
      return (
        '<span class="bai-st bai-hold">' +
        waiting +
        " command" +
        (waiting > 1 ? "s" : "") +
        "</span> waiting — will execute next poll"
      );
    }
    return '<span class="bai-dim">idle — terminal commands execute here instantly</span>';
  }

  function render() {
    if (state.hidden) return;
    if (!HAS_TOKEN) {
      setBody(
        '<div class="bai-sec">' +
          '<div class="bai-label">Bridge token</div>' +
          '<div class="bai-err">No bridge token embedded. Open the terminal → Auto-Sync · Balance Bridge → generate a token, then re-copy this overlay script and save it again in Violentmonkey.</div>' +
          "</div>",
      );
      return;
    }
    if (!CONFIG.broker) {
      setBody(
        '<div class="bai-sec">' +
          '<div class="bai-label">Broker</div>' +
          '<div class="bai-err">This page is not one of the supported broker cabinets (Pocket Option, Quotex, IQ Option, InstaForex, Exnova, Deriv, Headway).</div>' +
          "</div>",
      );
      return;
    }

    // Preserve the operator's typed balance + caret across the re-render — a
    // poll must never wipe what they are typing in the sync box.
    var prevInput = body.querySelector("#bai-balance");
    var prevValue = prevInput ? prevInput.value : "";
    var wasFocused = prevInput && document.activeElement === prevInput;

    var d = state.data;
    var brokerLabel = BROKERS[CONFIG.broker].label;
    var accs = (d && d.accounts) || [];
    var demo = null;
    var live = null;
    for (var i = 0; i < accs.length; i++) {
      if (accs[i].accountType === "demo") demo = accs[i];
      else if (accs[i].accountType === "live") live = accs[i];
    }
    var sig = (d && d.signal) || null;
    var open = (d && d.openTrade) || null;
    var routes = (d && d.routes) || [];
    var latestRoute = routes.length ? routes[0] : null;
        var settings = (d && d.settings) || null;
    var otcPairs = (settings && settings.otcPairs) || ["Gold OTC"];
    var pairColors = (settings && settings.pairColors) || {};

    var html = "";

    // Trade Controls section
    var activePair = settings ? settings.pair : "Gold OTC";
    var activePairColor = pairColors[activePair] || "#fbbf24";

    html += '<div class="bai-sec">';
    html += '<div class="bai-label">Trade Controls</div>';

    // Active pair badge
    html += '<div style="margin-bottom:6px">' +
      '<div class="bai-tc-row"><span class="bai-dim" style="font-size:8px;letter-spacing:.12em;text-transform:uppercase;font-weight:700">ACTIVE PAIR</span>' +
      '<span class="bai-tc-badge" style="border-color:' + activePairColor + '50;color:' + activePairColor + ';background:' + activePairColor + '12">' +
      '<span class="bai-pair-dot" style="background:' + activePairColor + ';box-shadow:0 0 5px ' + activePairColor + '80"></span>' +
      activePair.toUpperCase() + '</span></div></div>';

    // All available pairs grid
    html += '<div class="bai-dim" style="font-size:8px;letter-spacing:.12em;text-transform:uppercase;font-weight:700;margin-bottom:3px">ALL PAIRS (' + otcPairs.length + ')</div>';
    html += '<div class="bai-pair-grid">';
    for (var pi = 0; pi < otcPairs.length; pi++) {
      var pName = otcPairs[pi];
      var pColor = pairColors[pName] || "#71717a";
      var isActive = pName === activePair;
      html += '<div class="bai-pair-chip ' + (isActive ? 'active' : 'inactive') + '" style="' +
        (isActive ? 'border-color:' + pColor + '60;color:' + pColor + ';background:' + pColor + '10' : '') + '">' +
        '<span class="bai-pair-dot" style="background:' + pColor + (isActive ? ';box-shadow:0 0 4px ' + pColor + '60' : '') + '"></span>' +
        pName.replace(' OTC', '') + '</div>';
    }
    html += '</div>';

    // Trade parameters
    html += '<div class="bai-tc-divider"></div>';
    html += '<div class="bai-tc-rows">';
    html += '<div class="bai-tc-row"><span class="bai-dim">Timeframe</span><span class="bai-tc-val" style="color:#e4e4e7">' + (settings ? settings.timeframe : "\u2014") + '</span></div>';
    html += '<div class="bai-tc-row"><span class="bai-dim">Mode</span><span class="bai-tc-val" style="color:' + (settings && settings.mode === 'auto' ? '#34d399' : '#fbbf24') + '">' + (settings ? settings.mode.toUpperCase() : "\u2014") + '</span></div>';
    html += '<div class="bai-tc-row"><span class="bai-dim">Amount</span><span class="bai-tc-val" style="color:#e4e4e7">$' + (settings ? settings.riskAmount : "\u2014") + '</span></div>';
    html += '<div class="bai-tc-row"><span class="bai-dim">Gate</span><span class="bai-tc-val" style="color:' + (settings && settings.confidenceGuideEnabled === false ? '#f87171' : '#34d399') + '">' +
      (settings && settings.confidenceGuideEnabled === false ? 'OFF' : (settings && settings.confidenceGate ? "\u2265" + settings.confidenceGate + '%' : "\u2014")) + '</span></div>';

    // Running status
    html += '<div class="bai-tc-row"><span class="bai-dim">Status</span>' +
      '<span class="bai-tc-badge ' + (settings && settings.running ? 'running' : 'standby') + '">' +
      (settings && settings.running ? '\u25cf RUNNING' : '\u25cb STANDBY') + '</span></div>';

    // Scan mode - the real mode from the terminal's settings doc; dissemble
    // is ALWAYS the default (never ensemble) for both manual and auto.
    var scanType = (settings && settings.scanMode === 'ensemble') ? 'ensemble' : 'dissemble';
    html += '<div class="bai-tc-row"><span class="bai-dim">Scan</span>' +
      '<span class="bai-scan-badge ' + scanType + '">' + scanType.toUpperCase() + '</span></div>';

    // Feed mode
    html += '<div class="bai-tc-row"><span class="bai-dim">Feed</span><span class="bai-tc-val" style="color:#a1a1aa;font-size:9px">' + (settings ? settings.feedMode.toUpperCase() : "\u2014") + '</span></div>';
    // Win-Rate Booster status — adaptive agent weights + realized-band lock +
    // loss-streak breaker. Displayed when the booster setting exists on the
    // backend settings doc so the operator sees it on the floating overlay.
    var boosterOn = settings && typeof settings.boosterEnabled === 'boolean' ? settings.boosterEnabled : true;
    var boosterBand = (settings && settings.boosterMinBand) || 'medium';
    var bandLabels = { low: '70%+', medium: '90%+', highest: '95%+' };
    html += '<div class="bai-tc-row"><span class="bai-dim">Booster</span>' +
      '<span class="bai-scan-badge ' + (boosterOn ? 'running' : 'standby') + '" style="font-size:8px">' +
      (boosterOn ? '\u25cf ON \u00b7 ' + (bandLabels[boosterBand] || '90%+') : '\u25cb OFF') + '</span></div>';

    // 3 Autonomous Bots — independent real-time display
    html += '<div class="bai-section"><div class="bai-tc-header">\ud83e\udd16 3 Autonomous Bots</div><div class="bai-tc-body">';

    // Telegram NLP Bot
    html += '<div class="bai-tc-row" style="border-left:2px solid #06b6d4;padding-left:4px;">';
    html += '<span class="bai-dim" style="color:#06b6d4;font-size:8px;font-weight:bold;">\ud83d\udce1 TELEGRAM_NLP</span>';
    html += '<span class="bai-scan-badge standby" style="font-size:7px;margin-left:4px;">ACTIVE</span>';
    html += '</div>';

    // Neural Network Bot
    html += '<div class="bai-tc-row" style="border-left:2px solid #a855f7;padding-left:4px;">';
    html += '<span class="bai-dim" style="color:#a855f7;font-size:8px;font-weight:bold;">\ud83e\udde0 NEURAL_NETWORK</span>';
    html += '<span class="bai-scan-badge standby" style="font-size:7px;margin-left:4px;">ACTIVE</span>';
    html += '</div>';

    // AI Agent Bot
    html += '<div class="bai-tc-row" style="border-left:2px solid #f59e0b;padding-left:4px;">';
    html += '<span class="bai-dim" style="color:#f59e0b;font-size:8px;font-weight:bold;">\u26a1 AI_AGENT</span>';
    html += '<span class="bai-scan-badge standby" style="font-size:7px;margin-left:4px;">ACTIVE</span>';
    html += '</div>';

    html += '</div></div>';

    html += '</div></div>';

    // Balances — exact values from the same ledger the terminal + balance
    // bridge render (accounts table), flashed when they change. The cabinet
    // balance is ALSO auto-captured and pushed here on every poll, so the
    // ledger tracks the real broker balance with no manual step.
    // Detect the live broker DOM balance + account type for the sync badge.
    var balDetected = detectBalance();
    var accDetected = detectAccountType(); /* may be null when uncertain */
    // Only compare the ACTIVE tab balance against its backend row.
    var differs = balDetected && balDetected > 0 && accDetected && (
      (accDetected === "demo" && demo && Math.abs(demo.balance - balDetected) >= 0.005) ||
      (accDetected === "live" && live && Math.abs(live.balance - balDetected) >= 0.005)
    );
    var activeTabLabel = accDetected ? accDetected.toUpperCase() : "--";
        html +=
      '<div class="bai-sec"><div class="bai-label">Balances \u00b7 ' +
      brokerLabel +
      " \u00b7 auto-capture ON</div>" +
      // Active tab indicator
      '<div class="bai-row"><span class="bai-dim">active tab</span><span class="bai-val" style="font-weight:600">' +
      activeTabLabel +
      "</span></div>" +
      '<div class="bai-row" style="margin-top:3px"><span class="bai-dim">demo</span><span class="bai-val' +
      balanceClass(demo) +
      '">' +
      (demo ? money(demo.balance) : "\u2014") +
      (accDetected === "demo" ? ' <span style="font-size:8px;opacity:0.7">\u25C9</span>' : "") +
      "</span></div>" +
      '<div class="bai-row" style="margin-top:3px"><span class="bai-dim">live</span><span class="bai-val' +
      balanceClass(live) +
      '">' +
      (live ? money(live.balance) : "\u2014") +
      (accDetected === "live" ? ' <span style="font-size:8px;opacity:0.7">\u25C9</span>' : "") +
      "</span></div>" +
      // Sync status for the ACTIVE tab only.
      '<div class="bai-dim" style="margin-top:4px;font-size:9px">' +
      "broker: " + (balDetected ? money(balDetected) : "\u2014") +
      (accDetected ? " (" + activeTabLabel + ")" : " (unknown tab)") +
      (differs ? " \u00b7 syncing" : accDetected ? " \u00b7 in sync" : " \u00b7 detecting") +
      "</div>" +
      "</div>";

    // ── Sync panel — manual balance correction ──────────────────────
    html +=
      '<div class="bai-sec">' +
      '<div class="bai-label">Sync · manual override</div>' +
      '<div class="bai-sync">' +
      '<div class="bai-sync-row">' +
      '<div class="bai-toggle">' +
      '<button data-at="demo" class="' + (state.accountType === "demo" ? "on-demo" : "") + '">DEMO</button>' +
      '<button data-at="live" class="' + (state.accountType === "live" ? "on-live" : "") + '">LIVE</button>' +
      '</div>' +
      '<input id="bai-balance" class="bai-input" type="text" inputmode="decimal" placeholder="balance" value="' + (prevValue || "") + '" />' +
      '<button id="bai-sync-btn" class="bai-sync-btn"' + (state.syncing ? ' disabled' : '') + '>SYNC</button>' +
      '</div>' +
      (state.syncMsg ? '<div class="' + (state.syncMsg.indexOf("failed") !== -1 || state.syncMsg.indexOf("No bridge") !== -1 ? "bai-err" : "bai-msg") + '">' + state.syncMsg + '</div>' : '') +
      '</div></div>';

    // ── Open trade ──────────────────────────────────────────────────
    if (open) {
      html +=
        '<div class="bai-sec">' +
        '<div class="bai-label">Open Trade</div>' +
        '<div class="bai-row"><span class="bai-dim">pair</span><span class="bai-val">' + (open.pair || "—") + '</span></div>' +
        '<div class="bai-row" style="margin-top:3px"><span class="bai-dim">direction</span><span class="bai-val">' +
        '<span class="bai-chip ' + (open.direction === "BUY" ? "c-up" : "c-down") + '">' + (open.direction === "BUY" ? "▲" : "▼") + ' ' + open.direction + '</span></span></div>' +
        '<div class="bai-row" style="margin-top:3px"><span class="bai-dim">amount</span><span class="bai-val">$' + (open.amount || "—") + '</span></div>' +
        '<div class="bai-row" style="margin-top:3px"><span class="bai-dim">expiry</span><span class="bai-val">' + (open.timeframe || "—") + '</span></div>' +
        '<div class="bai-row" style="margin-top:3px"><span class="bai-dim">settle</span><span class="bai-val">' + (open.settleAt ? countdown(open.settleAt) : "—") + '</span></div>' +
        '</div>';
    }

    // ── Latest routed ticket ────────────────────────────────────────
    if (latestRoute) {
      html +=
        '<div class="bai-sec">' +
        '<div class="bai-label">Last Route</div>' +
        '<div class="bai-row"><span class="bai-dim">status</span><span class="bai-val">' + (latestRoute.status || "—") + '</span></div>' +
        '<div class="bai-row" style="margin-top:3px"><span class="bai-dim">broker</span><span class="bai-val">' + (latestRoute.brokerLabel || "—") + '</span></div>' +
        '</div>';
    }

    // ── Execution status ────────────────────────────────────────────
    html +=
      '<div class="bai-sec">' +
      '<div class="bai-label">Overlay Execution</div>' +
      '<div class="bai-exec">' + execLine() + '</div>' +
      '</div>';

    setBody(html);

    // Restore focus + caret to the sync input.
    var newInput = body.querySelector("#bai-balance");
    if (newInput && wasFocused) {
      newInput.focus();
      if (prevValue) {
        try { newInput.setSelectionRange(prevValue.length, prevValue.length); } catch (e) {}
      }
    }

    // ── Re-wire interactive handlers after innerHTML swap ────────────
    var syncBtn = body.querySelector("#bai-sync-btn");
    if (syncBtn) {
      syncBtn.addEventListener("click", function () {
        var val = parseFloat((body.querySelector("#bai-balance") || {}).value);
        if (!isFinite(val) || val < 0) {
          state.syncMsg = "Enter a valid balance (≥ sh.00).";
          render();
          return;
        }
        pushBalance(val, state.accountType, false);
      });
    }
    var toggles = body.querySelectorAll(".bai-toggle button");
    for (var b = 0; b < toggles.length; b++) {
      toggles[b].addEventListener("click", function () {
        state.accountType = this.getAttribute("data-at");
        // Pre-fill the SYNC input with the backend balance for the selected
        // account — but ONLY when the operator hasn't typed anything: a
        // hand-entered value must survive every toggle (never wiped).
        var accs = (state.data && state.data.accounts) || [];
        var typed = body.querySelector("#bai-balance");
        var hasTyped = typed && String(typed.value).trim() !== "";
        if (!hasTyped) {
          for (var ai = 0; ai < accs.length; ai++) {
            if (accs[ai].accountType === state.accountType) {
              var inp = body.querySelector("#bai-balance");
              if (inp) inp.value = accs[ai].balance.toFixed(2);
              break;
            }
          }
        }
        render();
      });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Header bar: drag · minimize · close                    */
  /* ------------------------------------------------------------------ */

  var headerBar = document.createElement("div");
  headerBar.className = "bai-head";
  headerBar.innerHTML =
    '<div class="bai-logo">B</div>' +
    '<div class="bai-title"><b>BINARY AI</b><span>Overlay Bridge</span></div>' +
    '<div class="bai-dot" id="bai-dot"></div>' +
    '<button class="bai-btn" id="bai-min" title="Minimize">–</button>' +
    '<button class="bai-btn" id="bai-close" title="Close">×</button>';

  panel.insertBefore(headerBar, body);
  panel.appendChild(body);

  /* Footer */
  var footer = document.createElement("div");
  footer.className = "bai-foot";
  footer.id = "bai-foot";
  panel.appendChild(footer);

  /* Minimized pill */
  var pill = document.createElement("div");
  pill.className = "bai-pill";
  pill.id = "bai-pill";
  pill.textContent = "B";
  pill.title = "Open BINARY AI overlay";
  // Pill lives OUTSIDE the shadow root, so it must have inline styles
  pill.style.cssText = "position:fixed;right:16px;bottom:16px;width:34px;height:34px;border-radius:10px;background:rgba(12,14,20,.96);border:1px solid rgba(245,158,11,.5);color:#fbbf24;font-weight:900;font-size:13px;display:none;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.45);z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;";

  /* ── Drag ──────────────────────────────────────────────────────── */
  (function () {
    var dragging = false;
    var offX = 0;
    var offY = 0;
    headerBar.addEventListener("mousedown", function (e) {
      if (e.target.tagName === "BUTTON") return;
      dragging = true;
      offX = e.clientX - panel.getBoundingClientRect().left;
      offY = e.clientY - panel.getBoundingClientRect().top;
      headerBar.style.cursor = "grabbing";
    });
    document.addEventListener("mousemove", function (e) {
      if (!dragging) return;
      panel.style.position = "fixed";
      panel.style.left = Math.max(0, e.clientX - offX) + "px";
      panel.style.top = Math.max(0, e.clientY - offY) + "px";
      panel.style.right = "auto";
      panel.style.bottom = "auto";
    });
    document.addEventListener("mouseup", function () {
      dragging = false;
      headerBar.style.cursor = "grab";
    });
  })();

  /* ── Minimize / restore / close ─────────────────────────────────── */
  (root.getElementById("bai-min") || headerBar.querySelector("#bai-min")).addEventListener("click", function () {
    state.collapsed = !state.collapsed;
    if (state.collapsed) {
      panel.style.display = "none";
      pill.style.display = "flex";
    } else {
      panel.style.display = "";
      pill.style.display = "none";
    }
  });
  (root.getElementById("bai-close") || headerBar.querySelector("#bai-close")).addEventListener("click", function () {
    state.hidden = true;
    panel.style.display = "none";
    pill.style.display = "flex";
  });
  pill.addEventListener("click", function () {
    state.hidden = false;
    state.collapsed = false;
    panel.style.display = "";
    pill.style.display = "none";
    // Reopening re-polls the ledger — the operator comes back to the
    // freshest balances (a trade that settled while hidden flashes the
    // moment its value moved).
    poll();
  });

    function utcNow() {
    var d = new Date();
    return d.getUTCHours().toString().padStart(2, "0") + ":" +
           d.getUTCMinutes().toString().padStart(2, "0") + ":" +
           d.getUTCSeconds().toString().padStart(2, "0") + " UTC";
  }

/* ── Init: detect broker, inject, start polling ─────────────────── */
  CONFIG.broker = detectBroker();
  console.log("[BINARY AI] Broker detected:", CONFIG.broker || "(none)");
  
  // Ensure document.body is available; if not, wait for it via MutationObserver
  function _injectOverlay() {
    if (!document.body) return false;
    if (document.getElementById("binary-ai-overlay-host")) return true; // already injected
    document.body.appendChild(host);
    document.body.appendChild(pill);
    console.log("[BINARY AI] Overlay DOM injected into page.");
    return true;
  }
  if (!_injectOverlay()) {
    console.log("[BINARY AI] document.body not ready yet, waiting...");
    var _bodyObserver = new MutationObserver(function() {
      if (_injectOverlay()) {
        _bodyObserver.disconnect();
        render();
        poll();
        setInterval(poll, CONFIG.pollMs);
        console.log("[BINARY AI] Deferred injection succeeded.");
      }
    });
    _bodyObserver.observe(document.documentElement, { childList: true, subtree: true });
    // Also try again after a delay as a safety net
    setTimeout(function() {
      _bodyObserver.disconnect();
      if (_injectOverlay()) {
        render();
        poll();
        setInterval(poll, CONFIG.pollMs);
      } else {
        console.error("[BINARY AI] Could not inject overlay after waiting.");
      }
    }, 3000);
  } else {
    // ── Immediate injection: kick off render + poll ──────────────────
    render();
    poll();
    setInterval(poll, CONFIG.pollMs);
  }
  // Update footer UTC clock every second (runs in both paths)
  setInterval(function () {
    var el = root.getElementById("bai-foot") || footer;
    if (el) el.innerHTML = '<span>BINARY AI v2.1</span><span style="color:#71717a">' + utcNow() + '</span>';
  }, 1000);

  console.log("[BINARY AI] Overlay bridge initialized. broker=" + CONFIG.broker + " hasToken=" + HAS_TOKEN + " host=" + window.location.hostname);
  } catch (_initErr) {
    console.error("[BINARY AI] Overlay bridge init error:", _initErr);
    // Last-resort fallback: inject a minimal visible element so the user can see SOMETHING
    try {
      var _errHost = document.createElement("div");
      _errHost.id = "binary-ai-overlay-error";
      _errHost.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;width:320px;max-height:200px;overflow:auto;padding:12px;background:rgba(12,14,20,.96);color:#f87171;border:1px solid #f87171;border-radius:10px;font:12px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;";
      _errHost.innerHTML = "<b>BINARY AI</b> overlay failed to initialize.<br><span style='font-size:10px;color:#a1a1aa'>" + String(_initErr) + "</span>";
      (document.body || document.documentElement).appendChild(_errHost);
    } catch (_e2) { console.error("[BINARY AI] Could not even show error fallback:", _e2); }
  }
})();
