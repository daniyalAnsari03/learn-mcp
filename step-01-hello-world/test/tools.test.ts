import { describe, expect, it } from "vitest";
import { greet, greetInput } from "../src/tools/greet";
import { getTime, UnknownTimezoneError } from "../src/tools/get-time";

// Plain unit tests: the tool logic has no MCP or Cloudflare in it.
describe("greet", () => {
  it("greets by name", () => {
    expect(greet({ name: "Daniyal" }).greeting).toBe("Hello, Daniyal! Welcome to Stockroom's MCP server.");
  });

  it("rejects an empty or whitespace-only name", () => {
    expect(greetInput.safeParse({ name: "   " }).success).toBe(false);
  });
});

describe("get_time", () => {
  const fixed = new Date("2026-12-03T12:00:00Z");

  it("uses UTC when no time zone is given", () => {
    expect(getTime({}, fixed)).toMatchObject({ timezone: "UTC", iso: "2026-12-03T12:00:00.000Z" });
  });

  it("formats the time in the requested zone", () => {
    // Karachi is UTC+5, so 12:00 UTC is 17:00 there.
    expect(getTime({ timezone: "Asia/Karachi" }, fixed).local).toContain("17:00:00");
  });

  it("throws a clear error for an unknown zone", () => {
    expect(() => getTime({ timezone: "Mars/Base" }, fixed)).toThrow(UnknownTimezoneError);
  });
});
