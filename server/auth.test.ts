import { describe, expect, test } from "vitest";
import { RateLimiter } from "./auth";

describe("the rate limiter", () => {
  test("refuses past the limit within a window, per key", () => {
    const limiter = new RateLimiter(2, 60_000);
    limiter.hit("a");
    limiter.hit("a");
    expect(() => limiter.hit("a")).toThrow(/Too many attempts/);
    expect(() => limiter.hit("b")).not.toThrow();
  });

  test("holds a bounded number of keys, however many distinct ones arrive", () => {
    const limiter = new RateLimiter(5, 60_000, 3);
    for (const key of ["a", "b", "c", "d", "e"]) limiter.hit(key);
    expect(limiter.size).toBeLessThanOrEqual(3);
    // The newest keys are the ones kept.
    limiter.hit("e");
    limiter.hit("e");
    limiter.hit("e");
    limiter.hit("e");
    expect(() => limiter.hit("e")).toThrow(/Too many attempts/);
  });
});
