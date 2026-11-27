import { describe, expect, it, vi } from "vitest";
import http from "node:http";
import { once } from "node:events";

// Import the real CLI module. `main` is only auto-run when the file is
// invoked directly (`node cli/binary-ai.mjs …`) — importing it here is safe.
const cli = await import("../../cli/binary-ai.mjs");

/** Start a throwaway HTTP server that mimics the documented HTTP contract. */
async function startMockServer(handler) {
  const server = http.createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  return {
    site: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Capture console.log output emitted while `fn` runs. */
async function withLogCapture(fn) {
  const lines = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...args) => {
    lines.push(args.map(String).join(" "));
  });
  try {
    await fn();
  } finally {
    spy.mockRestore();
  }
  return lines.join("\n");
}

describe("CLI parseArgs", () => {
  it("parses the command + flags with values and bare flags", () => {
    const args = cli.parseArgs([
      "status",
      "--site",
      "https://a.convex.site",
      "--token",
      "abc123",
      "--broker",
      "pocketoption",
    ]);
    expect(args._).toEqual(["status"]);
    expect(args.site).toBe("https://a.convex.site");
    expect(args.token).toBe("abc123");
    expect(args.broker).toBe("pocketoption");
  });

  it("treats a trailing flag with no value as a boolean", () => {
    const args = cli.parseArgs(["status", "--json", "--help"]);
    expect(args.json).toBe(true);
    expect(args.help).toBe(true);
    expect(args._).toEqual(["status"]);

    // A flag followed by a value consumes it (documented CLI contract); a
    // flag at the end of the line is boolean.
    const withValue = cli.parseArgs(["status", "--token", "abc", "--broker"]);
    expect(withValue.token).toBe("abc");
    expect(withValue.broker).toBe(true);
  });
});

describe("CLI activate (real POST /activate round trip)", () => {
  it("prints the activation result with the deep-link step-by-step flow", async () => {
    const server = await startMockServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const payload = JSON.parse(body);
        res.setHeader("Content-Type", "application/json");
        if (payload.os === "linux" && payload.password === "RealKey-2026-Abc") {
          res.end(
            JSON.stringify({
              ok: true,
              activated: true,
              already: false,
              downloadId: "downloads:1",
              launcherToken: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6", // gitleaks:allow — fake fixture
            }),
          );
        } else {
          res.statusCode = 401;
          res.end(JSON.stringify({ ok: false, error: "Invalid activation password for this platform." }));
        }
      });
    });

    const out = await withLogCapture(() =>
      cli.cmdActivate({
        site: server.site,
        os: "linux",
        password: "RealKey-2026-Abc",
      }),
    );
    expect(out).toContain("desktop activation");
    expect(out).toContain("OS          : linux");
    expect(out).toContain("Activated   : yes");
    expect(out).toContain("Download ID : downloads:1");
    // The step-by-step desktop flow (landing → auth → terminal).
    expect(out).toContain("1. Landing page");
    expect(out).toContain("2. Sign-in");
    expect(out).toContain("3. Terminal");

    // A wrong key fails loudly (HTTP 401 → thrown Error).
    await expect(
      cli.cmdActivate({ site: server.site, os: "linux", password: "WrongKey-2026-Abc" }), // gitleaks:allow — wrong-key fixture
    ).rejects.toThrow(/Activation failed/);
    await server.close();
  });
});

describe("CLI status (real GET /overlay-state round trip)", () => {
  it("prints real per-broker balances, signal, open trade, settings and pending commands", async () => {
    const server = await startMockServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      const url = new URL(req.url, "http://x");
      if (url.searchParams.get("token") !== "valid-token-1234") {
        res.statusCode = 401;
        res.end(JSON.stringify({ ok: false, error: "Unknown bridge token" }));
        return;
      }
      res.end(
        JSON.stringify({
          ok: true,
          now: Date.now(),
          accounts: [
            { broker: "pocketoption", brokerLabel: "POCKET OPTION", accountType: "demo", balance: 2450.5, connected: true, syncedAt: Date.now(), syncedFrom: "overlay" },
            { broker: "pocketoption", brokerLabel: "POCKET OPTION", accountType: "live", balance: 1330.25, connected: true, syncedAt: Date.now(), syncedFrom: "overlay" },
          ],
          signal: { direction: "BUY", consensus: 92, agents: [], at: Date.now() },
          openTrade: { direction: "BUY", pair: "Gold OTC", amount: 5, payoutPct: 85, confidence: 92, settleAt: Date.now() + 30_000 },
          routes: [],
          settings: { pair: "Gold OTC", timeframe: "1m", riskAmount: 5, mode: "auto", running: true, confidenceGate: 90, feedMode: "live" },
          pendingActions: [
            { type: "placeTrade", mode: "manual", status: "pending", ackedAt: null },
            { type: "selectTimeframe", mode: null, status: "acknowledged", ackedAt: Date.now() },
          ],
        }),
      );
    });

    const out = await withLogCapture(() =>
      cli.cmdStatus({ site: server.site, token: "valid-token-1234" }),
    );
    expect(out).toContain("terminal status");
    expect(out).toContain("POCKET OPTION");
    expect(out).toContain("DEMO");
    expect(out).toContain("$2,450.50");
    expect(out).toContain("$1,330.25");
    expect(out).toContain("synced overlay");
    expect(out).toContain("BUY @ 92% consensus");
    expect(out).toContain("Gold OTC");
    expect(out).toContain("85% payout");
    expect(out).toContain("auto mode");
    expect(out).toContain("RUNNING");
    expect(out).toContain("gate ≥90%");
    expect(out).toContain("2 broker command(s)");

    // A bad token is surfaced as a real error, not silence.
    await expect(
      cli.cmdStatus({ site: server.site, token: "bad-token" }),
    ).rejects.toThrow(/Status failed/);
    await server.close();
  });
});

describe("CLI signals + trades", () => {
  it("signals prints the consensus and every agent's vote", async () => {
    const server = await startMockServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          ok: true,
          signal: {
            direction: "SELL",
            consensus: 88,
            at: Date.now(),
            agents: [
              { name: "Claude", vote: "SELL", confidence: 90 },
              { name: "DeepSeek", vote: "BUY", confidence: 60 },
              { name: "Gemini", vote: "HOLD", confidence: 55 },
            ],
          },
        }),
      );
    });

    const out = await withLogCapture(() =>
      cli.cmdSignals({ site: server.site, token: "valid-token-1234" }),
    );
    expect(out).toContain("SELL @ 88%");
    expect(out).toContain("Claude");
    expect(out).toContain("DeepSeek");
    expect(out).toContain("Gemini");
    await server.close();
  });

  it("trades prints routed tickets with their confirmation state", async () => {
    const server = await startMockServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          ok: true,
          routes: [
            { broker: "quotex", brokerLabel: "QUOTEX", pair: "Gold OTC", direction: "BUY", amount: 10, payoutPct: 85, expirySeconds: 60, routedAt: Date.now() - 1000, confirmedAt: Date.now() },
            { broker: "deriv", brokerLabel: "DERIV", pair: "Gold OTC", direction: "SELL", amount: 3, payoutPct: 80, expirySeconds: 30, routedAt: Date.now(), confirmedAt: null },
          ],
        }),
      );
    });

    const out = await withLogCapture(() =>
      cli.cmdTrades({ site: server.site, token: "valid-token-1234" }),
    );
    expect(out).toContain("BUY");
    expect(out).toContain("SELL");
    expect(out).toContain("$10.00");
    expect(out).toContain("QUOTEX");
    expect(out).toContain("DERIV");
    expect(out).toContain("confirmed");
    expect(out).toContain("unconfirmed");
    await server.close();
  });
});

describe("CLI main", () => {
  it("--help prints usage and exits cleanly", async () => {
    const out = await withLogCapture(() => cli.main(["--help"]));
    expect(out).toContain("Usage:");
    expect(out).toContain("activate");
  });

  it("an unknown command throws a descriptive error", async () => {
    await expect(cli.main(["frobnicate"])).rejects.toThrow(/Unknown command/);
  });

  it("missing --site is a descriptive error, not a crash", async () => {
    await expect(cli.main(["status"])).rejects.toThrow(/--site must be a full http\(s\) URL/);
  });
});

