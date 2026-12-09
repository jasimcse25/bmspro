import { describe, expect, it } from "vitest";
import { cn, formatNumber } from "../utils";

describe("cn", () => {
  it("merges class names", () => {
    expect(cn("px-2", "py-1")).toBe("px-2 py-1");
  });

  it("deduplicates conflicting Tailwind classes, last wins", () => {
    expect(cn("px-2", "px-4")).toBe("px-4");
  });

  it("ignores falsy conditional classes", () => {
    expect(cn("base", false && "hidden", undefined, "visible")).toBe("base visible");
  });
});

describe("formatNumber", () => {
  it("formats with thousands separators", () => {
    expect(formatNumber(1234567)).toBe("1,234,567");
  });
});
