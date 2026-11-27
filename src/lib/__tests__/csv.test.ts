import { describe, expect, it } from "vitest";
import { csvField, csvTimestamp, toCsv } from "@/lib/csv";

describe("csvField", () => {
  it("passes plain values through", () => {
    expect(csvField("hello")).toBe("hello");
    expect(csvField(42)).toBe("42");
    expect(csvField(null)).toBe("");
    expect(csvField(undefined)).toBe("");
    expect(csvField(false)).toBe("false");
  });

  it("quotes fields with commas, quotes or line breaks", () => {
    expect(csvField("a,b")).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField("line1\nline2")).toBe('"line1\nline2"');
    expect(csvField("a\r\nb")).toBe('"a\r\nb"');
  });
});

describe("toCsv", () => {
  it("writes a header + rows in the given column order", () => {
    const csv = toCsv(
      [
        { to: "a@x.com", delivered: true },
        { to: "b@x.com", delivered: false },
      ],
      ["to", "delivered"],
    );
    expect(csv).toBe(
      "to,delivered\r\na@x.com,true\r\nb@x.com,false",
    );
  });

  it("derives columns from the first row when none are given", () => {
    const csv = toCsv([{ a: 1, b: 2 }]);
    expect(csv).toBe("a,b\r\n1,2");
  });

  it("handles missing keys and empty rows", () => {
    const csv = toCsv([{ a: 1 }, { a: 2 }], ["a", "b"]);
    expect(csv).toBe("a,b\r\n1,\r\n2,");
    expect(toCsv([])).toBe("");
    expect(toCsv([], ["x"])).toBe("x");
  });

  it("round-trips embedded commas and quotes in message bodies", () => {
    const csv = toCsv(
      [{ subject: 'Reminder, "final"', body: "line1\nline2" }],
      ["subject", "body"],
    );
    expect(csv).toBe(
      'subject,body\r\n"Reminder, ""final""","line1\nline2"',
    );
  });
});

describe("csvTimestamp", () => {
  it("formats a safe filename timestamp", () => {
    const d = new Date(2026, 7, 18, 1, 15); // Aug 18 01:15 local
    expect(csvTimestamp(d)).toBe("2026-08-18-0115");
  });
});
