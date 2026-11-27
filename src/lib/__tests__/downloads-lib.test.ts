import {
  DOWNLOAD_OS_LABEL,
  generatePassword,
  isOs,
  isPlausibleEmail,
  passwordsMatch,
} from "@/convex/lib/downloadPass";
import { buildLauncher, isValidHttpUrl } from "@/convex/lib/launchers";
import { describe, expect, it } from "vitest";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

describe("downloadPass", () => {
  it("generates a cryptographically random password of the requested length", () => {
    const a = generatePassword();
    const b = generatePassword();
    expect(a).toHaveLength(20);
    expect(b).toHaveLength(20);
    expect(a).not.toBe(b);
    for (const ch of a) expect(ALPHABET).toContain(ch);
    expect(generatePassword(8)).toHaveLength(8);
  });

  it("matches constant-time style (equality semantics)", () => {
    const pw = generatePassword();
    expect(passwordsMatch(pw, pw)).toBe(true);
    expect(passwordsMatch(pw, generatePassword())).toBe(false);
    expect(passwordsMatch("abc", "abd")).toBe(false);
    expect(passwordsMatch("abc", "abc")).toBe(true);
    // Different lengths never match.
    expect(passwordsMatch("short", "longer")).toBe(false);
  });

  it("classifies operating systems and emails", () => {
    expect(isOs("linux")).toBe(true);
    expect(isOs("macos")).toBe(true);
    expect(isOs("windows")).toBe(true);
    expect(isOs("plan9")).toBe(false);
    expect(isOs(undefined)).toBe(false);

    expect(isPlausibleEmail("a@b.co")).toBe(true);
    expect(isPlausibleEmail("someone@example.com")).toBe(true);
    expect(isPlausibleEmail("not-an-email")).toBe(false);
    expect(isPlausibleEmail("a@b")).toBe(false);
    expect(isPlausibleEmail(123)).toBe(false);
    expect(DOWNLOAD_OS_LABEL.linux).toBe("Linux");
    expect(DOWNLOAD_OS_LABEL.macos).toBe("macOS");
    expect(DOWNLOAD_OS_LABEL.windows).toBe("Windows");
  });
});

describe("launchers", () => {
  const appUrl = "https://binary-ai.example.com";
  const siteUrl = "https://proper-sheep-175.convex.site";

  it("bakes the real URLs into a Linux launcher and posts os=$OS", () => {
    const f = buildLauncher("linux", appUrl, siteUrl);
    expect(f.filename).toBe("binary-ai.sh");
    expect(f.contentType).toBe("application/x-sh");
    expect(f.content).toContain(appUrl);
    expect(f.content).toContain(siteUrl);
    // The launcher sets the OS literal and POSTs it via the shell variable
    // (the payload quotes are shell-escaped in the generated script).
    expect(f.content).toContain('OS="linux"');
    expect(f.content).toContain('\\"os\\":\\"$OS\\"');
    // The password is NEVER embedded.
    expect(f.content).not.toMatch(/password[^:]*:[\s]*["'][A-Za-z0-9]{8,}/i);
  });

  it("builds the macOS command variant with the launcher deep-link flow", () => {
    const f = buildLauncher("macos", appUrl, siteUrl);
    expect(f.filename).toBe("binary-ai.command");
    expect(f.content).toContain('OS="macos"');
    expect(f.content).toContain('open "$OPEN_URL"');
    // The one-time deep-link token is appended to the app URL (with a `?`
    // or `&` separator depending on whether the URL already has a query).
    expect(f.content).toContain('?launcher=${TOKEN}');
    expect(f.content).toContain('&launcher=${TOKEN}');
    // The step-by-step desktop flow is printed after activation.
    expect(f.content).toContain("1. Landing page");
    expect(f.content).toContain("2. Sign-in");
    expect(f.content).toContain("3. Terminal");
  });

  it("builds the Windows PowerShell variant with the launcher deep-link flow", () => {
    const f = buildLauncher("windows", appUrl, siteUrl);
    expect(f.filename).toBe("binary-ai.ps1");
    expect(f.content).toContain('$Os = "windows"');
    expect(f.content).toContain("ConvertTo-Json");
    expect(f.content).toContain("/activate");
    // Deep-links with the one-time token and prints the step-by-step flow.
    expect(f.content).toContain("launcher=$token");
    expect(f.content).toContain("1. Landing page");
    expect(f.content).toContain("3. Terminal");
  });

  it("rejects non-http(s) URLs so a malformed origin can never be baked in", () => {
    expect(() => buildLauncher("linux", "ftp://x", siteUrl)).toThrow(/Invalid app URL/);
    expect(() => buildLauncher("linux", appUrl, "not-a-url")).toThrow(/Invalid site URL/);
    expect(isValidHttpUrl("https://ok.example.com")).toBe(true);
    expect(isValidHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isValidHttpUrl("file:///etc/passwd")).toBe(false);
  });
});
