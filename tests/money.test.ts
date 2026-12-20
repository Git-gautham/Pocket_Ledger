import { describe, expect, it } from "vitest";
import { equalShares, formatPaise, parseRupeesToPaise } from "@/lib/money";
import { parseDdMmYy } from "@/lib/dates";

describe("money", () => {
  it("splits a bill equally, keeping odd paise with you", () => {
    expect(equalShares(100000, 3)).toEqual({ eachPaise: 25000, minePaise: 25000 });
    expect(equalShares(100001, 2)).toEqual({ eachPaise: 33333, minePaise: 33335 });
    expect(equalShares(5000, 0)).toEqual({ eachPaise: 0, minePaise: 5000 });
  });
  it("parses without floats", () => {
    expect(parseRupeesToPaise("1,23,456.78")).toBe(12345678);
    expect(parseRupeesToPaise("0.1")).toBe(10);
    expect(parseRupeesToPaise("165")).toBe(16500);
    expect(() => parseRupeesToPaise("1.234")).toThrow();
  });
  it("formats with Indian grouping", () => {
    expect(formatPaise(12345678)).toBe("₹1,23,456.78");
    expect(formatPaise(100)).toBe("₹1.00");
    expect(formatPaise(-75330)).toBe("−₹753.30");
    expect(formatPaise(1234567890)).toBe("₹1,23,45,678.90");
  });
  it("DD/MM/YY dates", () => {
    expect(parseDdMmYy("28/11/26")).toBe("2026-11-28");
    expect(() => parseDdMmYy("31/02/26")).toThrow();
  });
});
