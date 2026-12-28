import { describe, expect, it } from "vitest";
import { RateLimiter } from "../src/rateLimit.js";

describe("RateLimiter", () => {
  it("allows max requests, then says how long to wait", () => {
    let now = 0;
    const limiter = new RateLimiter(2, 60_000, () => now);
    expect(limiter.hit("a")).toBe(0);
    expect(limiter.hit("a")).toBe(0);
    now = 20_000;
    expect(limiter.hit("a")).toBe(40);
  });

  it("starts fresh when the window ends", () => {
    let now = 0;
    const limiter = new RateLimiter(1, 60_000, () => now);
    limiter.hit("a");
    expect(limiter.hit("a")).toBeGreaterThan(0);
    now = 60_000;
    expect(limiter.hit("a")).toBe(0);
  });

  it("counts each visitor separately", () => {
    const limiter = new RateLimiter(1, 60_000, () => 0);
    expect(limiter.hit("a")).toBe(0);
    expect(limiter.hit("b")).toBe(0);
  });

  it("is off when max is 0", () => {
    const limiter = new RateLimiter(0, 60_000, () => 0);
    for (let i = 0; i < 50; i++) expect(limiter.hit("a")).toBe(0);
  });
});
