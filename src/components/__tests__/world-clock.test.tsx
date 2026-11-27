// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PoweredByShcs } from "@/components/PoweredByShcs";
import { WorldClock } from "@/components/WorldClock";
import { utcOffsetLabel, worldClockParts } from "@/lib/world-clock";

const TIME_RE = /^\d{2}:\d{2}:\d{2}$/;
const DATE_RE = /^[A-Z]{3}:\d{2}:\d{4}$/;

describe("worldClockParts (real clock math)", () => {
  it("formats a real timestamp as HH:MM:SS + MON:DD:YYYY", () => {
    const now = Date.now(); // real wall-clock time, no mocking
    const { time, date } = worldClockParts(now, 0);
    expect(time).toMatch(TIME_RE);
    expect(date).toMatch(DATE_RE);
    // The date must equal the real UTC calendar date of the same instant.
    const d = new Date(now);
    const months = [
      "JAN", "FEB", "MAR", "APR", "MAY", "JUN",
      "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
    ];
    expect(date).toBe(
      `${months[d.getUTCMonth()]}:${String(d.getUTCDate()).padStart(2, "0")}:${d.getUTCFullYear()}`,
    );
  });

  it("shifts real time by the selected UTC offset", () => {
    const now = Date.now();
    // +2 offset: the UTC clock rolls forward by exactly two hours (the date
    // may roll into the next day, which the parts also reflect).
    const plusTwo = new Date(now + 2 * 3_600_000);
    const { time } = worldClockParts(now, 2);
    const [h, m, s] = time.split(":").map(Number);
    expect(h).toBe(plusTwo.getUTCHours());
    expect(m).toBe(plusTwo.getUTCMinutes());
    expect(s).toBe(plusTwo.getUTCSeconds());

    // -5 offset shifts the other way.
    const minusFive = new Date(now - 5 * 3_600_000);
    const minus = worldClockParts(now, -5);
    const [mh, mm, ms] = minus.time.split(":").map(Number);
    expect(mh).toBe(minusFive.getUTCHours());
    expect(mm).toBe(minusFive.getUTCMinutes());
    expect(ms).toBe(minusFive.getUTCSeconds());
  });

  it("labels offsets as UTC / UTC+2 / UTC-5", () => {
    expect(utcOffsetLabel(0)).toBe("UTC");
    expect(utcOffsetLabel(2)).toBe("UTC+2");
    expect(utcOffsetLabel(-5)).toBe("UTC-5");
  });
});

describe("WorldClock component (real time)", () => {
  afterEach(() => {
    window.localStorage.clear();
    cleanup();
  });

  it("shows the live time and date matching the real clock", () => {
    render(<WorldClock />);
    const timeEl = screen.getByTestId("world-clock-time");
    const dateEl = screen.getByTestId("world-clock-date");

    // Live rendering: the displayed time must be within a couple of seconds
    // of the REAL system clock — no mocked time anywhere in the pipeline.
    const shown = timeEl.textContent ?? "";
    const [timeStr, label] = shown.split(" ");
    expect(timeStr).toMatch(TIME_RE);
    expect(label).toBe("UTC");
    expect(dateEl.textContent).toMatch(DATE_RE);

    const [h, m, s] = timeStr.split(":").map(Number);
    const now = new Date();
    const diffMs = Math.abs(
      (h * 3600 + m * 60 + s) * 1000 -
        (now.getUTCHours() * 3600 + now.getUTCMinutes() * 60 + now.getUTCSeconds()) *
          1000,
    );
    // Handles the second-boundary wrap (e.g. rendered at xx:xx:59.999).
    expect(Math.min(diffMs, 86_400_000 - diffMs)).toBeLessThan(2500);
  });

  it("keeps ticking in real time", async () => {
    render(<WorldClock />);
    const first = screen.getByTestId("world-clock-time").textContent;
    // Wait for at least one real second to elapse.
    await waitFor(
      () => {
        const second = screen.getByTestId("world-clock-time").textContent;
        expect(second).not.toBe(first);
      },
      { timeout: 3000, interval: 250 },
    );
  });

  // Radix menus open on pointerdown; retry once in case the open is swallowed
  // by a re-render under load (same pattern as the account-menu tests). The
  // menu's role itself is unique, so it is the reliable "open" signal.
  const openOffsetMenu = async () => {
    const trigger = screen.getByTestId("world-clock-offset");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      fireEvent.pointerDown(trigger);
      try {
        await screen.findByRole("menu", undefined, { timeout: 1200 });
        return;
      } catch {
        // menu didn't open this attempt — fire again
      }
    }
    await screen.findByRole("menu");
  };

  it("offers a clickable dropdown arrow with every real UTC offset (+1, +2, +3, … included)", async () => {
    render(<WorldClock />);
    const trigger = screen.getByTestId("world-clock-offset");
    // The trigger is a real button — clicking the chip/arrow opens the menu.
    expect(trigger.tagName).toBe("BUTTON");
    await openOffsetMenu();

    const items = screen.getAllByRole("menuitem").map((el) => el.textContent?.trim() ?? "");
    // The common group pins UTC + every positive offset (+1, +2, +3, … +12)
    // at the top, and the full real range −12…+14 is listed below, so every
    // offset is selectable on every page.
    expect(items.slice(0, 13)).toEqual([
      "UTC",
      "UTC+1",
      "UTC+2",
      "UTC+3",
      "UTC+4",
      "UTC+5",
      "UTC+6",
      "UTC+7",
      "UTC+8",
      "UTC+9",
      "UTC+10",
      "UTC+11",
      "UTC+12",
    ]);
    for (const label of ["UTC", "UTC+1", "UTC+2", "UTC+3", "UTC+12", "UTC+14", "UTC-5"]) {
      expect(items).toContain(label);
    }
    expect(items).toHaveLength(13 + 27);
    expect(utcOffsetLabel(0)).toBe("UTC");
    expect(utcOffsetLabel(1)).toBe("UTC+1");
    expect(utcOffsetLabel(3)).toBe("UTC+3");
    expect(utcOffsetLabel(12)).toBe("UTC+12");
    expect(utcOffsetLabel(14)).toBe("UTC+14");
    expect(utcOffsetLabel(-5)).toBe("UTC-5");
  });

  it("shifts the clock when a UTC offset is selected", async () => {
    render(<WorldClock />);
    const now = Date.now();
    await openOffsetMenu();
    // UTC+2 appears in both the Common and All-offsets groups — pick the
    // pinned common one.
    fireEvent.click(screen.getAllByRole("menuitem", { name: "UTC+2" })[0]);
    const timeEl = screen.getByTestId("world-clock-time");
    expect(timeEl.textContent).toContain("UTC+2");
    // Displayed time must equal the real clock shifted +2h (within a second).
    const expected = new Date(now + 2 * 3_600_000);
    const shown = (timeEl.textContent ?? "").split(" ")[0];
    const [h, m, s] = shown.split(":").map(Number);
    expect(h).toBe(expected.getUTCHours());
    expect(m).toBe(expected.getUTCMinutes());
    expect(s).toBe(expected.getUTCSeconds());
  });

  it("persists the chosen offset and restores it on remount", async () => {
    const { unmount } = render(<WorldClock />);
    await openOffsetMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "UTC-5" }));
    expect(window.localStorage.getItem("binary-ai-tz-offset")).toBe("-5");
    unmount();

    render(<WorldClock />);
    // The trigger chip shows the restored offset.
    expect(screen.getByTestId("world-clock-offset").textContent).toContain("UTC-5");
    expect(screen.getByTestId("world-clock-time").textContent).toContain("UTC-5");
  });
});

describe("PoweredByShcs footer", () => {
  afterEach(cleanup);

  it("renders the brand line with a colorful gradient treatment", () => {
    const { container } = render(<PoweredByShcs />);
    expect(screen.getByText("© Powered by SHCS")).toBeInTheDocument();
    const span = container.querySelector("span");
    expect(span?.className).toContain("bg-gradient-to-r");
    expect(span?.className).toContain("bg-clip-text");
    expect(span?.className).toContain("text-transparent");
    expect(span?.className).toContain("from-amber-300");
    expect(span?.className).toContain("to-emerald-400");
  });
});
