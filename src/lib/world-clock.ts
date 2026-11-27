/**
 * World-clock formatting helpers — pure functions shared by the WorldClock
 * component and its tests. Kept out of the component file so that module only
 * exports components (react-refresh can then hot-swap it cleanly).
 */

const MONTHS = [
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
];

const pad = (n: number) => String(n).padStart(2, "0");

/** Human label for a UTC offset: `UTC`, `UTC+2`, `UTC-5`. */
export function utcOffsetLabel(offset: number) {
  if (offset === 0) return "UTC";
  return `UTC${offset > 0 ? "+" : ""}${offset}`;
}

/** Split a timestamp into time + date parts for a given UTC offset. */
export function worldClockParts(now: number, offset: number) {
  const d = new Date(now + offset * 3_600_000);
  return {
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`,
    date: `${MONTHS[d.getUTCMonth()]}:${pad(d.getUTCDate())}:${d.getUTCFullYear()}`,
  };
}
