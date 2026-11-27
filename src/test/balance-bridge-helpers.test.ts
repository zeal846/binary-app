// @vitest-environment jsdom
import { httpOrigin, maskToken } from "@/components/dashboard/BalanceBridgePanel";
import { describe, expect, it } from "vitest";

/**
 * Pure helper tests for the Balance Bridge panel's endpoint derivation and
 * token masking — no Convex backend, no mocks, deterministic inputs.
 */
describe("BalanceBridgePanel helpers", () => {
  describe("httpOrigin", () => {
    it("rewrites the Functions API host (.convex.cloud) to the HTTP actions host (.convex.site)", () => {
      expect(httpOrigin("https://proper-sheep-175.convex.cloud")).toBe(
        "https://proper-sheep-175.convex.site",
      );
    });

    it("leaves a plain origin untouched", () => {
      expect(httpOrigin("http://127.0.0.1:3210")).toBe("http://127.0.0.1:3210");
    });

    it("strips trailing slashes", () => {
      expect(httpOrigin("https://foo.convex.cloud/")).toBe(
        "https://foo.convex.site",
      );
    });

    it("falls back to the window origin when no backend URL is configured", () => {
      expect(httpOrigin(null)).toBe(window.location.origin);
    });
  });

  describe("maskToken", () => {
    it("keeps the first 6 and last 4 characters", () => {
      expect(maskToken("abcdef1234567890")).toBe("abcdef…7890");
    });

    it("masks short tokens entirely", () => {
      expect(maskToken("short")).toBe("••••••••");
    });
  });
});
