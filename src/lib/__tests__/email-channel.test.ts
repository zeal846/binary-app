import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("axios", () => ({
  default: { post: vi.fn(async () => ({ status: 200 })) },
}));

import axios from "axios";
import {
  sendCodeEmail,
  sendTextEmail,
  trySendCodeEmail,
} from "@/convex/lib/email";

/**
 * Mail-channel regression tests — prove the shared helper keeps every normal
 * operator email intact across channels:
 *  - no keys          → the default secure OTP channel carries the real code
 *  - RESEND configured + verified sender → Resend receives the exact
 *    to/subject/code payload (no OTP co-send)
 *  - RESEND sandbox (no RESEND_FROM) → the OTP channel is CO-SENT so a
 *    silent provider drop can never lose the mail
 *  - BREVO configured + verified sender → Brevo receives the payload
 *  - provider broken  → falls back to the default channel, nothing dropped
 */
describe("mail channel (no disruption to normal operator emails)", () => {
  const axiosPost = axios.post as ReturnType<typeof vi.fn>;

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    axiosPost.mockReset();
    axiosPost.mockResolvedValue({ status: 200 });
  });

  it("default channel: code emails carry the real code + subject intact", async () => {
    await sendCodeEmail({
      to: "operator@binary.ai",
      code: "482913",
      appName: "Your BINARY AI terminal operator pass code",
    });
    expect(axiosPost).toHaveBeenCalledTimes(1);
    const [url, payload, opts] = axiosPost.mock.calls[0];
    expect(url).toContain("send_otp");
    expect(payload).toMatchObject({
      to: "operator@binary.ai",
      otp: "482913",
      appName: "Your BINARY AI terminal operator pass code",
    });
    // The key comes from the deployment environment, never from the source.
    expect(opts.headers["x-api-key"]).toBe(process.env.MAIL_API_KEY);
  });

  it("Resend (verified sender): exact payload intact — no OTP co-send", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubEnv("RESEND_FROM", "BINARY AI <alerts@binary-ai.app>");
    const fetchMock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        ({ ok: true, status: 200 }) as Response,
    );
    vi.stubGlobal("fetch", fetchMock);

    await sendCodeEmail({
      to: "subscriber@binary.ai",
      code: "771204",
      appName: "Your BINARY AI subscriber pass code",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    const init2 = init as unknown as {
      headers: Record<string, string>;
      body: string;
    };
    expect(url).toBe("https://api.resend.com/emails");
    expect(init2.headers.Authorization).toBe("Bearer re_test_key");
    const body = JSON.parse(init2.body);
    expect(body.from).toBe("BINARY AI <alerts@binary-ai.app>");
    expect(body.to).toEqual(["subscriber@binary.ai"]);
    expect(body.subject).toBe("Your BINARY AI subscriber pass code");
    expect(body.text).toContain("771204");
    expect(body.html).toContain("771204");
    // Verified sender → the provider is trusted; the default channel is not
    // touched when Resend works.
    expect(axiosPost).not.toHaveBeenCalled();
  });

  it("Resend sandbox (no RESEND_FROM): OTP channel is CO-SENT so a silent provider drop can never lose the mail", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_sandbox_key");
    const fetchMock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        // Resend sandbox accepts every request with 200 — yet only delivers
        // to the account owner's inbox.
        ({ ok: true, status: 200 }) as Response,
    );
    vi.stubGlobal("fetch", fetchMock);

    const ok = await trySendCodeEmail({
      to: "operator@binary.ai",
      code: "339015",
      appName: "Your BINARY AI terminal operator pass code",
    });

    expect(ok).toBe(true);
    // Resend got the send AND the guaranteed OTP leg went out too.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(axiosPost).toHaveBeenCalledTimes(1);
    const [, payload] = axiosPost.mock.calls[0];
    expect(payload.to).toBe("operator@binary.ai");
    expect(payload.otp).toBe("339015");
  });

  it("Resend failure falls back to the default channel — mail is never dropped", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_broken_key");
    const fetchMock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        ({ ok: false, status: 500 }) as Response,
    );
    vi.stubGlobal("fetch", fetchMock);

    const ok = await trySendCodeEmail({
      to: "subscriber@binary.ai",
      code: "904422",
      appName: "Your BINARY AI subscriber pass code",
    });

    expect(ok).toBe(true);
    // Resend was attempted, failed, then the default channel delivered.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(axiosPost).toHaveBeenCalledTimes(1);
    const [, payload] = axiosPost.mock.calls[0];
    expect(payload.otp).toBe("904422");
  });

  it("Brevo (verified sender) is used when configured (optional channel, intact payload)", async () => {
    vi.stubEnv("BREVO_API_KEY", "xkeysib_brevo_test");
    vi.stubEnv("BREVO_SENDER_EMAIL", "alerts@binary-ai.app");
    const fetchMock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        ({ ok: true, status: 201 }) as Response,
    );
    vi.stubGlobal("fetch", fetchMock);

    await sendTextEmail({
      to: "operator@binary.ai",
      subject: "BINARY AI MARKET SCORE — GOLD OTC · 30s · 84/100",
      text: "Trade pair : GOLD OTC\nTimeframe : 30s",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    const init2 = init as unknown as {
      headers: Record<string, string>;
      body: string;
    };
    expect(url).toBe("https://api.brevo.com/v3/smtp/email");
    expect(init2.headers["api-key"]).toBe("xkeysib_brevo_test");
    const body = JSON.parse(init2.body);
    expect(body.to).toEqual([{ email: "operator@binary.ai" }]);
    expect(body.subject).toBe("BINARY AI MARKET SCORE — GOLD OTC · 30s · 84/100");
    expect(body.textContent).toContain("GOLD OTC");
    // Verified sender → the provider is trusted; no OTP co-send.
    expect(axiosPost).not.toHaveBeenCalled();
  });

  it("text emails via the default channel carry the subject marker AND the full body", async () => {
    await sendTextEmail({
      to: "operator@binary.ai",
      subject: "BINARY AI TRADE OUTCOME REPORT — GOLD OTC [POCKET OPTION]",
      text: "full dashboard body",
    });
    expect(axiosPost).toHaveBeenCalledTimes(1);
    const [, payload] = axiosPost.mock.calls[0];
    expect(payload.to).toBe("operator@binary.ai");
    expect(payload.appName).toBe(
      "BINARY AI TRADE OUTCOME REPORT — GOLD OTC [POCKET OPTION]",
    );
    expect(payload.otp).toBe("MESSAGE_RECEIVED");
    // The operator reads the actual message on the default channel too.
    expect(payload.body).toBe("full dashboard body");
  });
});
