#!/usr/bin/env node
/**
 * Binary AI — InstaForex EA Bridge Server
 *
 * Sits between the Binary AI Convex backend and the MQL5 Expert Advisor
 * running inside the InstaForex MT4/5 terminal. Accepts HTTP requests
 * from Convex actions and relays trade commands to the EA via TCP socket.
 *
 * ARCHITECTURE:
 *   Convex Action (eaBridge.ts)
 *     → POST /execute (this server)
 *       → TCP Socket → MQL5 Expert Advisor
 *         → InstaForex MT4/5 Terminal
 *           → Real trade execution
 *
 * SETUP:
 *   1. npm install (no dependencies — uses Node.js built-in http/net)
 *   2. Set env vars: BRIDGE_PORT, BRIDGE_SECRET, EA_HOST, EA_PORT
 *   3. Run: node bridge-server.js
 *   4. Attach the MQL5 EA to a Gold (XAUUSD) chart on InstaForex
 *   5. Set INSTAFX_EA_BRIDGE_URL in Convex env to this server's URL
 */

const http = require("http");
const net = require("net");

// --- Configuration ---
const BRIDGE_PORT = parseInt(process.env.BRIDGE_PORT || "9876", 10);
const BRIDGE_SECRET = process.env.BRIDGE_SECRET || "";
const EA_HOST = process.env.EA_HOST || "127.0.0.1";
const EA_PORT = parseInt(process.env.EA_PORT || "9877", 10);
const EA_CONNECT_TIMEOUT = 5000;

// --- State ---
let eaSocket = null;
let eaConnected = false;
let uptime = Date.now();
const pendingCommands = new Map(); // actionId → { command, status, result }
const completedActions = new Map(); // actionId → result (last 100)

// --- EA Socket Connection ---
function connectToEA() {
  if (eaSocket && eaConnected) return;

  eaSocket = new net.Socket();
  eaSocket.setTimeout(EA_CONNECT_TIMEOUT);

  eaSocket.connect(EA_PORT, EA_HOST, () => {
    eaConnected = true;
    console.log(`[Bridge] Connected to EA at ${EA_HOST}:${EA_PORT}`);
  });

  eaSocket.on("data", (data) => {
    try {
      const msg = JSON.parse(data.toString());
      handleEAResponse(msg);
    } catch (e) {
      console.warn("[Bridge] Invalid EA response:", e.message);
    }
  });

  eaSocket.on("close", () => {
    eaConnected = false;
    console.log("[Bridge] EA connection closed — reconnecting in 5s...");
    setTimeout(connectToEA, 5000);
  });

  eaSocket.on("error", (err) => {
    eaConnected = false;
    console.error("[Bridge] EA socket error:", err.message);
  });

  eaSocket.on("timeout", () => {
    eaSocket.destroy();
    eaConnected = false;
    console.warn("[Bridge] EA connection timeout");
  });
}

// --- Handle EA Responses ---
function handleEAResponse(msg) {
  if (msg.type === "tradeResult" && msg.actionId) {
    const pending = pendingCommands.get(msg.actionId);
    if (pending) {
      pending.status = msg.ok ? "done" : "failed";
      pending.result = msg;
      completedActions.set(msg.actionId, { ...pending, completedAt: Date.now() });
      pendingCommands.delete(msg.actionId);
      console.log(`[Bridge] Trade ${msg.ok ? "completed" : "failed"}: ${msg.actionId}`);
    }
  }
}

// --- Send Command to EA ---
function sendToEA(command) {
  return new Promise((resolve, reject) => {
    if (!eaSocket || !eaConnected) {
      reject(new Error("EA not connected"));
      return;
    }
    eaSocket.write(JSON.stringify(command) + "\n", (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

// --- HTTP Server ---
function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function sendJSON(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  // CORS headers
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Bridge-Secret");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  // Secret verification
  if (BRIDGE_SECRET) {
    const provided = req.headers["x-bridge-secret"];
    if (provided !== BRIDGE_SECRET) {
      return sendJSON(res, 401, { error: "Invalid bridge secret" });
    }
  }

  const url = new URL(req.url, `http://localhost:${BRIDGE_PORT}`);

  try {
    // --- Health Check ---
    if (url.pathname === "/health" && req.method === "GET") {
      return sendJSON(res, 200, {
        ok: true,
        eaConnected,
        mt45Terminal: eaConnected ? "connected" : "disconnected",
        uptime: Math.floor((Date.now() - uptime) / 1000),
        pendingCommands: pendingCommands.size,
      });
    }

    // --- Execute Trade ---
    if (url.pathname === "/execute" && req.method === "POST") {
      const body = await parseBody(req);
      const { actionId, type, direction, amount, symbol, expirySeconds, payoutPct, pair, accountType } = body;

      if (!actionId || !type) {
        return sendJSON(res, 400, { error: "Missing actionId or type" });
      }

      // Forward to EA
      try {
        await sendToEA({
          type: "tradeCommand",
          actionId,
          commandType: type,
          direction,
          amount,
          symbol: symbol || "XAUUSD",
          expirySeconds,
          payoutPct,
          pair,
          accountType,
          timestamp: Date.now(),
        });

        pendingCommands.set(actionId, {
          command: body,
          status: "pending",
          sentAt: Date.now(),
        });

        return sendJSON(res, 200, { ok: true, orderId: actionId });
      } catch (err) {
        return sendJSON(res, 502, { ok: false, error: `EA communication failed: ${err.message}` });
      }
    }

    // --- Action Ack (from EA) ---
    if (url.pathname === "/action-ack" && req.method === "POST") {
      const body = await parseBody(req);
      const pending = pendingCommands.get(body.actionId);
      if (pending) {
        pending.status = "acknowledged";
        pending.ackedAt = Date.now();
      }
      return sendJSON(res, 200, { ok: true });
    }

    // --- Action Result (from EA) ---
    if (url.pathname === "/action-result" && req.method === "POST") {
      const body = await parseBody(req);
      const pending = pendingCommands.get(body.actionId);
      if (pending) {
        pending.status = body.ok ? "done" : "failed";
        pending.result = body;
        pending.completedAt = Date.now();
        completedActions.set(body.actionId, { ...pending });
        pendingCommands.delete(body.actionId);
      }
      return sendJSON(res, 200, { ok: true });
    }

    // --- Get Pending Commands (polled by EA) ---
    if (url.pathname === "/commands" && req.method === "GET") {
      const broker = url.searchParams.get("broker") || "instaforex";
      const limit = parseInt(url.searchParams.get("limit") || "3", 10);
      const commands = [...pendingCommands.values()]
        .filter((c) => c.command.broker === broker || !c.command.broker)
        .slice(0, limit);
      return sendJSON(res, 200, commands.map((c) => ({ ...c.command, status: c.status })));
    }

    // --- Balance Update (from EA) ---
    if (url.pathname === "/balance-update" && req.method === "POST") {
      const body = await parseBody(req);
      // Store for Convex to pick up
      console.log(`[Bridge] Balance update: ${body.broker} ${body.accountType} = $${body.balance}`);
      return sendJSON(res, 200, { ok: true });
    }

    // --- 404 ---
    sendJSON(res, 404, { error: "Not found" });
  } catch (err) {
    console.error("[Bridge] Request error:", err);
    sendJSON(res, 500, { error: err.message });
  }
});

// --- Start ---
server.listen(BRIDGE_PORT, () => {
  console.log(`[Bridge] InstaForex EA Bridge Server running on port ${BRIDGE_PORT}`);
  console.log(`[Bridge] Waiting for EA connection on ${EA_HOST}:${EA_PORT}`);
  connectToEA();
});

process.on("SIGINT", () => {
  console.log("[Bridge] Shutting down...");
  if (eaSocket) eaSocket.destroy();
  server.close();
  process.exit(0);
});
