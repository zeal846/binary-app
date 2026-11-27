import { api, internal } from "@/convex/_generated/api";
import { decryptSecret } from "@/convex/lib/crypto";
import { makeTestBackend } from "@/test/convex-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";

// The request action emails the operator through the shared mail channel —
// mock the channel so delivery resolves deterministically instead of touching
// the wire (same approach as the alerts suite).
vi.mock("axios", () => ({
  default: { post: vi.fn(async () => ({ status: 200 })) },
}));

/**
 * REAL desktop-download tests — an actual in-memory Convex backend (real
 * schema, real modules, real storage). The request action genuinely encrypts
 * the per-download password, stores a launcher file, emails the operator and
 * records the row; _activate decrypts and constant-time matches; list /
 * revealPassword are operator-gated.
 *
 * The backend only recognizes subscriber emails stored from the access-gate
 * subscribe flow for desktop downloads — every request below therefore uses
 * an email that is registered in the `subscribers` table first.
 */
const SUB_EMAIL = "someone@example.com";

describe("Desktop downloads (real backend)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function seedOperator() {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();
    await t.run(async (ctx) => {
      ctx.db.insert("terminalOperator", {
        email: "tester@binary.ai",
        passphraseEncrypted: "stub",
        updatedAt: Date.now(),
      });
      // Registered subscribers — the ONLY emails the backend recognizes for
      // desktop downloads (stored from the access-gate subscribe flow).
      ctx.db.insert("subscribers", {
        email: SUB_EMAIL,
        passCodeHash: "stub",
        passCodeEncrypted: "stub",
        status: "active",
        subscribedAt: Date.now(),
        codeUpdatedAt: Date.now(),
      });
      ctx.db.insert("subscribers", {
        email: "flood@example.com",
        passCodeHash: "stub",
        passCodeEncrypted: "stub",
        status: "active",
        subscribedAt: Date.now(),
        codeUpdatedAt: Date.now(),
      });
    });
    return { t, harness, userId };
  }

  it("issues a launcher row with an encrypted password — never returned, emailed to the operator", async () => {
    const { t, harness } = await seedOperator();

    const res = await harness.action(api.downloads.request, {
      os: "linux",
      email: SUB_EMAIL,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });

    expect(res.ok).toBe(true);
    expect(res.filename).toBe("binary-ai.sh");
    expect(res.downloadUrl).toMatch(/^https?:\/\//);
    // The password NEVER leaves the backend in the response.
    expect((res as Record<string, unknown>).password).toBeUndefined();

    const rows = await t.run((ctx) => ctx.db.query("downloads").collect());
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.os).toBe("linux");
    expect(row.status).toBe("issued");
    expect(row.operatorNotified).toBe(true); // emailed to the operator
    expect(row.email).toBe("someone@example.com");
    expect(row.downloadUrl).toBe(res.downloadUrl);
    // Every new password starts its own exact 72-hour activation window.
    expect(row.expiresAt).toBeTypeOf("number");
    expect(row.expiresAt! - row.issuedAt).toBe(72 * 60 * 60 * 1000);
    // Encrypted at rest — an <iv hex>.<cipher hex> payload, never plaintext.
    expect(row.passwordEncrypted).toMatch(/^[0-9a-f]+\.[0-9a-f]+$/);

    // The password is a fresh random 20-char unambiguous token.
    const password = await decryptSecret(row.passwordEncrypted);
    expect(password).toHaveLength(20);
    expect(password).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789]+$/);
  });

  it("_activate accepts the real password once, is idempotent, and rejects wrong keys", async () => {
    const { t, harness } = await seedOperator();

    const res = await harness.action(api.downloads.request, {
      os: "macos",
      email: SUB_EMAIL,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });
    const rows = await t.run((ctx) => ctx.db.query("downloads").collect());
    const password = await decryptSecret(rows[0].passwordEncrypted);

    const bad = await t.mutation(internal.downloads._activate, {
      os: "macos",
      password: "WRONGPASSWORD123",
    });
    expect(bad.ok).toBe(false);

    const first = await t.mutation(internal.downloads._activate, {
      os: "macos",
      password,
    });
    expect(first.ok).toBe(true);
    expect(first.activated).toBe(true);
    expect(first.already).toBe(false);

    const again = await t.mutation(internal.downloads._activate, {
      os: "macos",
      password,
    });
    expect(again.ok).toBe(true);
    expect(again.already).toBe(true); // re-installs keep working

    const after = await t.run((ctx) => ctx.db.query("downloads").collect());
    expect(after[0].status).toBe("activated");
    expect(after[0].activatedAt).toBeTypeOf("number");
  });

  it("list and revealPassword are operator-only — subscribers never see passwords", async () => {
    const { t, harness, userId } = await seedOperator();
    await harness.action(api.downloads.request, {
      os: "windows",
      email: SUB_EMAIL,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });

    // A different signed-in user (subscriber, distinct email) sees nothing
    // and can't reveal.
    const otherId = await t.run((ctx) =>
      ctx.db.insert("users", {
        name: "Other",
        email: "other@example.com",
        role: "user",
      }),
    );
    const otherHarness = t.withIdentity({ subject: otherId });
    const asOther = await otherHarness.query(api.downloads.list, {});
    expect(asOther).toEqual([]);
    const rows = await t.run((ctx) => ctx.db.query("downloads").collect());
    await expect(
      otherHarness.mutation(api.downloads.revealPassword, { downloadId: rows[0]._id }),
    ).rejects.toThrow(/Unauthorized/);

    // The operator sees the list (without passwords) and can reveal.
    const opList = (await harness.query(api.downloads.list, {})) as unknown as {
      os: string;
      status: string;
      email: string | null;
      downloadUrl: string | null;
      id: string;
    }[];
    expect(opList).toHaveLength(1);
    expect(opList[0].os).toBe("windows");
    expect(opList[0].status).toBe("issued");
    expect(opList[0].email).toBe(SUB_EMAIL); // bound to the registered subscriber
    expect((opList[0] as unknown as Record<string, unknown>).passwordEncrypted).toBeUndefined();

    const revealed = await harness.mutation(api.downloads.revealPassword, {
      downloadId: rows[0]._id,
    });
    expect(revealed.os).toBe("windows");
    expect(revealed.password).toHaveLength(20);

    // The revealed password is the real one that activates the download.
    const act = await t.mutation(internal.downloads._activate, {
      os: "windows",
      password: revealed.password,
    });
    expect(act.activated).toBe(true);

    void userId;
  });

  it("rejects unsupported OSes and non-http(s) URLs before issuing anything", async () => {
    const { t, harness } = await seedOperator();

    await expect(
      harness.action(api.downloads.request, {
        os: "plan9",
        email: SUB_EMAIL,
        appUrl: "https://app.example.com",
        siteUrl: "https://proper-sheep-175.convex.site",
      }),
    ).rejects.toThrow(/Unsupported operating system/);

    await expect(
      harness.action(api.downloads.request, {
        os: "linux",
        email: SUB_EMAIL,
        appUrl: "ftp://not-http.example.com",
        siteUrl: "https://proper-sheep-175.convex.site",
      }),
    ).rejects.toThrow(/Invalid app URL/);

    // An invalid siteUrl can never be baked in: the backend falls back to the
    // real deployment env, and with none configured the request is rejected
    // outright (deterministic here — no deployment envs in the test runner).
    delete process.env.SITE_URL;
    delete process.env.CONVEX_SITE_URL;
    delete process.env.CONVEX_URL;
    await expect(
      harness.action(api.downloads.request, {
        os: "linux",
        email: SUB_EMAIL,
        appUrl: "https://app.example.com",
        siteUrl: "not-a-url",
      }),
    ).rejects.toThrow(/Could not resolve the activation service URL/);

    const rows = await t.run((ctx) => ctx.db.query("downloads").collect());
    expect(rows).toHaveLength(0);
  });

  it("block stops activation, unblock restores it (operator-only)", async () => {
    const { t, harness } = await seedOperator();
    await harness.action(api.downloads.request, {
      os: "linux",
      email: SUB_EMAIL,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });
    const rows = await t.run((ctx) => ctx.db.query("downloads").collect());
    const row = rows[0];
    const password = await decryptSecret(row.passwordEncrypted);

    // A subscriber can never block a download.
    const otherId = await t.run((ctx) =>
      ctx.db.insert("users", {
        name: "Other",
        email: "other@example.com",
        role: "user",
      }),
    );
    const otherHarness = t.withIdentity({ subject: otherId });
    await expect(
      otherHarness.mutation(api.downloads.blockDownload, { downloadId: row._id }),
    ).rejects.toThrow(/Unauthorized/);

    const blocked = await harness.mutation(api.downloads.blockDownload, {
      downloadId: row._id,
    });
    expect(blocked.ok).toBe(true);
    const afterBlock = await t.run((ctx) => ctx.db.get(row._id));
    expect(afterBlock?.status).toBe("blocked");
    expect(afterBlock?.blockedAt).toBeTypeOf("number");

    // A blocked password can NEVER activate — even the real one.
    const actBlocked = await t.mutation(internal.downloads._activate, {
      os: "linux",
      password,
    });
    expect(actBlocked.ok).toBe(false);

    await harness.mutation(api.downloads.unblockDownload, { downloadId: row._id });
    const afterUnblock = await t.run((ctx) => ctx.db.get(row._id));
    expect(afterUnblock?.status).toBe("issued");
    expect(afterUnblock?.blockedAt).toBeUndefined();
    // Unblocking an unused key re-opens its 72-hour window.
    expect(afterUnblock?.expiresAt).toBeTypeOf("number");
    expect(afterUnblock!.expiresAt! - Date.now()).toBeGreaterThan(71 * 60 * 60 * 1000);

    const actAgain = await t.mutation(internal.downloads._activate, {
      os: "linux",
      password,
    });
    expect(actAgain.activated).toBe(true);
  });

  it("update generates a fresh encrypted password and emails it instantly", async () => {
    const { t, harness } = await seedOperator();
    await harness.action(api.downloads.request, {
      os: "macos",
      email: SUB_EMAIL,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });
    const before = await t.run((ctx) => ctx.db.query("downloads").collect());
    const oldPassword = await decryptSecret(before[0].passwordEncrypted);

    await harness.action(api.downloads.updateDownloadPassword, {
      downloadId: before[0]._id,
    });

    const after = await t.run((ctx) => ctx.db.get(before[0]._id));
    const newPassword = await decryptSecret(after!.passwordEncrypted);
    expect(newPassword).toHaveLength(20);
    expect(newPassword).not.toBe(oldPassword);
    expect(after!.passwordChangedAt).toBeTypeOf("number");
    // A NEW password restarts its own 72-hour window (fresh expiry).
    expect(after!.expiresAt).toBeTypeOf("number");
    expect(after!.expiresAt! - Date.now()).toBeGreaterThan(71 * 60 * 60 * 1000);
    expect(after!.expiresAt! - Date.now()).toBeLessThanOrEqual(72 * 60 * 60 * 1000);

    // The old key is dead; the new one activates.
    const oldAct = await t.mutation(internal.downloads._activate, {
      os: "macos",
      password: oldPassword,
    });
    expect(oldAct.ok).toBe(false);
    const newAct = await t.mutation(internal.downloads._activate, {
      os: "macos",
      password: newPassword,
    });
    expect(newAct.activated).toBe(true);

    // The new password was emailed to the operator (mailbox audit trail).
    const mail = await t.run((ctx) => ctx.db.query("operatorMailbox").collect());
    const downloadMails = mail.filter((m) => m.kind === "desktop-download");
    expect(downloadMails.length).toBeGreaterThanOrEqual(2); // request + update
    expect(downloadMails.some((m) => m.passCode === newPassword)).toBe(true);
  });

  it("change flow: emailed code opens a 10s window; a changed password is emailed, an unchanged one is not", async () => {
    const { t, harness } = await seedOperator();
    await harness.action(api.downloads.request, {
      os: "windows",
      email: SUB_EMAIL,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });
    const before = await t.run((ctx) => ctx.db.query("downloads").collect());
    const rowId = before[0]._id;

    // Step 1: the code is emailed to the operator and logged.
    await harness.action(api.downloads.requestDownloadChangeCode, { downloadId: rowId });
    const mail = await t.run((ctx) => ctx.db.query("operatorMailbox").collect());
    const codeRow = mail.find((m) => m.kind === "download-change-code");
    expect(codeRow).toBeDefined();
    expect(codeRow!.downloadId).toBe(rowId);
    const code = codeRow!.passCode!;
    expect(code).toMatch(/^\d{6}$/);

    // A wrong code can never open this window.
    await expect(
      harness.mutation(api.downloads.verifyDownloadChangeCode, {
        downloadId: rowId,
        code: "000000",
      }),
    ).rejects.toThrow(/Invalid or expired/);

    // Step 2: verifying the real code reveals the password for exactly 10s.
    const verified = await harness.mutation(api.downloads.verifyDownloadChangeCode, {
      downloadId: rowId,
      code,
    });
    expect(verified.ok).toBe(true);
    expect(verified.password).toHaveLength(20);
    const windowMs = verified.visibleUntil - Date.now();
    expect(windowMs).toBeGreaterThan(0);
    expect(windowMs).toBeLessThanOrEqual(10_000);

    // Step 3a: a real change is applied within the window + emailed.
    const newPw = "MyNewPw-2026-Activation";
    const changed = await harness.action(api.downloads.applyDownloadChange, {
      downloadId: rowId,
      newPassword: newPw,
    });
    expect(changed.changed).toBe(true);
    const afterChange = await t.run((ctx) => ctx.db.get(rowId));
    expect(await decryptSecret(afterChange!.passwordEncrypted)).toBe(newPw);
    expect(afterChange!.changeVisibleUntil).toBeUndefined();
    const mailsAfter = await t.run((ctx) => ctx.db.query("operatorMailbox").collect());
    expect(
      mailsAfter.some(
        (m) => m.passCode === newPw && m.kind === "desktop-download",
      ),
    ).toBe(true);

    // Step 3b: after the window closes, further edits are refused (no email).
    const before2 = await t.run((ctx) => ctx.db.query("operatorMailbox").collect());
    await expect(
      harness.action(api.downloads.applyDownloadChange, {
        downloadId: rowId,
        newPassword: "Another-Pw-2026",
      }),
    ).rejects.toThrow(/window has elapsed/);
    const after2 = await t.run((ctx) => ctx.db.query("operatorMailbox").collect());
    expect(after2.length).toBe(before2.length);
  });

  it("send re-emails the current password and delete removes the row + launcher", async () => {
    const { t, harness } = await seedOperator();
    await harness.action(api.downloads.request, {
      os: "linux",
      email: SUB_EMAIL,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });
    const before = await t.run((ctx) => ctx.db.query("downloads").collect());
    const rowId = before[0]._id;
    const password = await decryptSecret(before[0].passwordEncrypted);
    const storageId = before[0].storageId;
    expect(storageId).toBeDefined();

    const beforeMail = await t.run((ctx) => ctx.db.query("operatorMailbox").collect());
    await harness.action(api.downloads.sendDownloadPassword, { downloadId: rowId });
    const afterMail = await t.run((ctx) => ctx.db.query("operatorMailbox").collect());
    expect(afterMail.length).toBe(beforeMail.length + 1);
    expect(
      afterMail.some(
        (m) => m.passCode === password && m.kind === "desktop-download",
      ),
    ).toBe(true);

    // Delete removes the row AND the stored launcher file.
    await harness.action(api.downloads.deleteDownload, { downloadId: rowId });
    const after = await t.run((ctx) => ctx.db.query("downloads").collect());
    expect(after).toHaveLength(0);
    const stored = await t.run((ctx) => ctx.storage.get(storageId!));
    expect(stored).toBeNull();
  });

  it("an unused password expires after 72h — activation refuses it and lazily flags it", async () => {
    const { t, harness } = await seedOperator();
    await harness.action(api.downloads.request, {
      os: "linux",
      email: SUB_EMAIL,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });
    const before = await t.run((ctx) => ctx.db.query("downloads").collect());
    const row = before[0];
    const password = await decryptSecret(row.passwordEncrypted);

    // Simulate the clock: the key was never used and its window lapsed.
    await t.run((ctx) =>
      ctx.db.patch(row._id, { expiresAt: Date.now() - 1000 }),
    );

    // Activation refuses the expired key and lazily tags it EXPIRED — even
    // before the hourly cron has run.
    const act = await t.mutation(internal.downloads._activate, {
      os: "linux",
      password,
    });
    expect(act.ok).toBe(false);
    expect(String(act.error).toLowerCase()).toContain("expired");

    const after = await t.run((ctx) => ctx.db.get(row._id));
    expect(after?.status).toBe("expired");
    expect(after?.expiredAt).toBeTypeOf("number");
  });

  it("the hourly cron tags stale issued keys expired and emails the operator once", async () => {
    const { t, harness } = await seedOperator();
    // Two keys: linux (stale) + macos (still within its window).
    await harness.action(api.downloads.request, {
      os: "linux",
      email: SUB_EMAIL,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });
    await harness.action(api.downloads.request, {
      os: "macos",
      email: SUB_EMAIL,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });
    const before = await t.run((ctx) => ctx.db.query("downloads").collect());
    const linux = before.find((r) => r.os === "linux")!;
    await t.run((ctx) =>
      ctx.db.patch(linux._id, { expiresAt: Date.now() - 1000 }),
    );

    const res = await t.action(internal.downloads.expireDownloadPasswords, {});
    expect(res.expired).toBe(1);

    const after = await t.run((ctx) => ctx.db.query("downloads").collect());
    const linuxAfter = after.find((r) => r.os === "linux")!;
    const macosAfter = after.find((r) => r.os === "macos")!;
    expect(linuxAfter.status).toBe("expired");
    expect(linuxAfter.expiredAt).toBeTypeOf("number");
    expect(macosAfter.status).toBe("issued"); // fresh window untouched

    // The operator was notified through the mailbox audit trail.
    const mail = await t.run((ctx) => ctx.db.query("operatorMailbox").collect());
    const expiryMails = mail.filter((m) => m.kind === "download-expiry");
    expect(expiryMails.length).toBe(1);
    expect(expiryMails[0].to).toBe("tester@binary.ai");
    expect(expiryMails[0].subject).toContain("EXPIRED");
  });

  it("a password used once stays active for re-runs — it never expires", async () => {
    const { t, harness } = await seedOperator();
    await harness.action(api.downloads.request, {
      os: "macos",
      email: SUB_EMAIL,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });
    const before = await t.run((ctx) => ctx.db.query("downloads").collect());
    const row = before[0];
    const password = await decryptSecret(row.passwordEncrypted);

    // Used once, inside the window.
    const first = await t.mutation(internal.downloads._activate, {
      os: "macos",
      password,
    });
    expect(first.activated).toBe(true);

    // Long after any 72-hour window, the same key still re-runs the app.
    await t.run((ctx) =>
      ctx.db.patch(row._id, { expiresAt: Date.now() - 10 * 24 * 60 * 60 * 1000 }),
    );
    const rerun = await t.mutation(internal.downloads._activate, {
      os: "macos",
      password,
    });
    expect(rerun.ok).toBe(true);
    expect(rerun.already).toBe(true);
  });

  it("activation mints a one-time launcher deep-link token — redeem once, then dead", async () => {
    const { t, harness } = await seedOperator();
    await harness.action(api.downloads.request, {
      os: "windows",
      email: SUB_EMAIL,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });
    const rows = await t.run((ctx) => ctx.db.query("downloads").collect());
    const password = await decryptSecret(rows[0].passwordEncrypted);

    const first = await t.mutation(internal.downloads._activate, {
      os: "windows",
      password,
    });
    expect(first.ok).toBe(true);
    expect(first.already).toBe(false);
    expect(first.launcherToken).toMatch(/^[0-9a-f]{32}$/);
    const firstToken = first.launcherToken!;

    // Stored ONLY as a sha-256 hash — plaintext never touches the row.
    const afterActivate = await t.run((ctx) => ctx.db.get(rows[0]._id));
    expect(afterActivate?.launcherTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      (afterActivate as unknown as Record<string, unknown>).launcherToken,
    ).toBeUndefined();

    // Redeem works exactly once, from any session (the token IS the credential).
    const ok1 = await harness.mutation(api.launcher.redeemLauncherToken, {
      token: firstToken,
    });
    expect(ok1.ok).toBe(true);
    const ok2 = await harness.mutation(api.launcher.redeemLauncherToken, {
      token: firstToken,
    });
    expect(ok2.ok).toBe(false);
    expect(ok2.reason).toBe("used");

    // A re-run mints a FRESH token — re-installs keep working.
    const again = await t.mutation(internal.downloads._activate, {
      os: "windows",
      password,
    });
    expect(again.ok).toBe(true);
    expect(again.already).toBe(true);
    expect(again.launcherToken).not.toBe(firstToken);
    const againToken = again.launcherToken!;

    // An expired token can never redeem.
    await t.run((ctx) =>
      ctx.db.patch(rows[0]._id, { launcherTokenExpiresAt: Date.now() - 1000 }),
    );
    const expired = await harness.mutation(api.launcher.redeemLauncherToken, {
      token: againToken,
    });
    expect(expired.ok).toBe(false);
    expect(expired.reason).toBe("expired");

    // A random token is refused outright.
    const bogus = await harness.mutation(api.launcher.redeemLauncherToken, {
      token: "deadbeefdeadbeefdeadbeefdeadbeef",
    });
    expect(bogus.ok).toBe(false);
    expect(bogus.reason).toBe("invalid");
  });

  it("first-time activation notifies the operator (email + mailbox audit)", async () => {
    const { t, harness } = await seedOperator();
    await harness.action(api.downloads.request, {
      os: "macos",
      email: SUB_EMAIL,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });
    const rows = await t.run((ctx) => ctx.db.query("downloads").collect());

    const notified = await t.action(internal.downloads._notifyActivation, {
      downloadId: rows[0]._id,
      os: "macos",
      activatedAt: Date.now(),
    });
    expect(notified.notified).toBe(true);

    const mail = await t.run((ctx) => ctx.db.query("operatorMailbox").collect());
    const activationMails = mail.filter((m) => m.kind === "download-activation");
    expect(activationMails.length).toBe(1);
    expect(activationMails[0].to).toBe("tester@binary.ai");
    expect(activationMails[0].subject).toContain("ACTIVATED");
    expect(activationMails[0].subject).toContain("MACOS");
  });

  it("rate-limits per email (10 requests per hour window)", async () => {
    const { t, harness } = await seedOperator();
    for (let i = 0; i < 10; i++) {
      await harness.action(api.downloads.request, {
        os: "linux",
        email: "flood@example.com",
        appUrl: "https://app.example.com",
        siteUrl: "https://proper-sheep-175.convex.site",
      });
    }
    await expect(
      harness.action(api.downloads.request, {
        os: "linux",
        email: "flood@example.com",
        appUrl: "https://app.example.com",
        siteUrl: "https://proper-sheep-175.convex.site",
      }),
    ).rejects.toThrow(/Too many download requests/);

    const rows = await t.run((ctx) => ctx.db.query("downloads").collect());
    expect(rows).toHaveLength(10);
  });

  it("REAL desktop flow: access-gate subscribe → launcher request → operator console → HTTP /activate → deep-link redeem", async () => {
    const { t, harness } = await seedOperator();

    // 1) Subscribe on the access gate — a REAL subscriber row with a REAL
    //    pass code is stored in the backend (same action the gate popup runs).
    const subEmail = "gold.subscriber@example.com";
    const sub = await harness.action(api.subscriptions.submitSubscription, {
      fullName: "Gold Subscriber",
      email: subEmail,
      location: "Lagos, Nigeria",
      subject: "Request a passcode",
      message: "Please issue my unique pass code",
    });
    expect(sub.passCodeIssued).toBe(true);
    const subs = await t.run((ctx) => ctx.db.query("subscribers").collect());
    expect(subs.some((s) => s.email === subEmail)).toBe(true);

    // 2) Request a desktop launcher with THAT same subscriber email — the
    //    backend recognizes it and issues a real launcher + encrypted password.
    const res = await harness.action(api.downloads.request, {
      os: "windows",
      email: subEmail,
      appUrl: "https://app.example.com",
      siteUrl: "https://proper-sheep-175.convex.site",
    });
    expect(res.ok).toBe(true);
    expect(res.filename).toBe("binary-ai.ps1");

    // 3) The operator console sees exactly ONE download, bound to that email.
    const opList = (await harness.query(api.downloads.list, {})) as unknown as {
      id: string;
      os: string;
      status: string;
      email: string | null;
    }[];
    expect(opList).toHaveLength(1);
    expect(opList[0].os).toBe("windows");
    expect(opList[0].status).toBe("issued");
    expect(opList[0].email).toBe(subEmail);

    // 4) The REAL HTTP route the launcher calls: POST /activate with the real
    //    password (decrypted from the encrypted backend row) activates it.
    const rows = await t.run((ctx) => ctx.db.query("downloads").collect());
    const password = await decryptSecret(rows[0].passwordEncrypted);
    const act = await t.fetch("/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ os: "windows", password }),
    });
    expect(act.status).toBe(200);
    const actBody = (await act.json()) as {
      ok: boolean;
      activated: boolean;
      already: boolean;
      launcherToken: string;
    };
    expect(actBody.ok).toBe(true);
    expect(actBody.activated).toBe(true);
    expect(actBody.already).toBe(false);
    expect(actBody.launcherToken).toMatch(/^[0-9a-f]{32}$/);

    // 5) The deep-link token redeems exactly once — the desktop app unlocks
    //    the gate and steps into Landing page → Sign-in → Terminal.
    const redeem = await harness.mutation(api.launcher.redeemLauncherToken, {
      token: actBody.launcherToken,
    });
    expect(redeem.ok).toBe(true);
    const redeemAgain = await harness.mutation(api.launcher.redeemLauncherToken, {
      token: actBody.launcherToken,
    });
    expect(redeemAgain.ok).toBe(false);
    expect(redeemAgain.reason).toBe("used");

    // 6) The row is now ACTIVATED — the key stays active for re-runs.
    const after = await t.run((ctx) => ctx.db.get(rows[0]._id));
    expect(after?.status).toBe("activated");
    expect(after?.activatedAt).toBeTypeOf("number");
  });

  it("only recognizes registered subscriber emails — missing, unregistered and blocked emails are refused", async () => {
    const { t, harness } = await seedOperator();

    // Missing email — refused outright.
    await expect(
      harness.action(api.downloads.request, {
        os: "linux",
        appUrl: "https://app.example.com",
        siteUrl: "https://proper-sheep-175.convex.site",
      }),
    ).rejects.toThrow(/subscriber email is required/i);

    // Unregistered email — the backend refuses it outright: no download row,
    // no password, nothing to manage later.
    await expect(
      harness.action(api.downloads.request, {
        os: "linux",
        email: "not-a-subscriber@example.com",
        appUrl: "https://app.example.com",
        siteUrl: "https://proper-sheep-175.convex.site",
      }),
    ).rejects.toThrow(/Only registered subscribers/);

    // Blocked subscriber email — recognized but frozen; also refused.
    await t.run((ctx) =>
      ctx.db.insert("subscribers", {
        email: "blocked@example.com",
        passCodeHash: "stub",
        passCodeEncrypted: "stub",
        status: "blocked",
        subscribedAt: Date.now(),
        codeUpdatedAt: Date.now(),
      }),
    );
    await expect(
      harness.action(api.downloads.request, {
        os: "macos",
        email: "blocked@example.com",
        appUrl: "https://app.example.com",
        siteUrl: "https://proper-sheep-175.convex.site",
      }),
    ).rejects.toThrow(/blocked/);

    // Nothing was issued for any of the refused attempts.
    const rows = await t.run((ctx) => ctx.db.query("downloads").collect());
    expect(rows).toHaveLength(0);
  });
});
