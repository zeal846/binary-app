import "@testing-library/jest-dom/vitest";

// jsdom does not implement ResizeObserver — the candle chart's resize hook
// needs it, so provide a minimal no-op stub for tests.
if (!("ResizeObserver" in globalThis)) {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver =
    ResizeObserverStub;
}

// next-themes consults matchMedia when resolving system themes; jsdom lacks
// it, so provide a minimal non-matching stub for the theme-persistence test.
if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

// ──────────────────────────────────────────────────────────────────────────
// Deployment secrets in tests
//
// The suite runs the REAL backend modules, so the secrets they read must be
// defined for the test process — but they must never be the live ones. These
// throwaway values are only applied when the ambient environment has none, so
// a developer's real .env is never overwritten.
// ──────────────────────────────────────────────────────────────────────────
const testSecretDefaults: Record<string, string> = {
  MAIL_API_KEY: "test-mail-key",
  OPERATOR_PASSPHRASE: "test-operator-passphrase",
  GUEST_PASSPHRASE: "test-guest-passphrase",
};
for (const [name, value] of Object.entries(testSecretDefaults)) {
  if (!process.env[name]) process.env[name] = value;
}

// Tests must never reach the operator's real Telegram channel: the alert
// pipeline is asserted against the honest "unconfigured → skipped" path, and
// a test run is not allowed to send the operator a message.
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.TELEGRAM_CHAT_ID;
