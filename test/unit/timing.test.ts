import { describe, it, expect, vi } from "vitest";
import { mockEvent, setServerTiming, withServerTiming } from "../../src/index.ts";

describe("server-timing (unit)", () => {
  it("sets server-timing header with name only", () => {
    const event = mockEvent("/");
    setServerTiming(event, "miss");
    expect(event.res.headers.get("server-timing")).toBe("miss");
  });

  it("sets server-timing header with duration", () => {
    const event = mockEvent("/");
    setServerTiming(event, "db", { dur: 53 });
    expect(event.res.headers.get("server-timing")).toBe("db;dur=53");
  });

  it("sets server-timing header with description", () => {
    const event = mockEvent("/");
    setServerTiming(event, "db", { desc: "Database query" });
    expect(event.res.headers.get("server-timing")).toBe('db;desc="Database query"');
  });

  it("sets server-timing header with duration and description", () => {
    const event = mockEvent("/");
    setServerTiming(event, "db", { dur: 53.2, desc: "Database" });
    expect(event.res.headers.get("server-timing")).toBe('db;desc="Database";dur=53.2');
  });

  it("appends multiple entries", () => {
    const event = mockEvent("/");
    setServerTiming(event, "db", { dur: 53 });
    setServerTiming(event, "cache", { dur: 1.2, desc: "Redis" });
    const header = event.res.headers.get("server-timing");
    expect(header).toContain("db;dur=53");
    expect(header).toContain('cache;desc="Redis";dur=1.2');
  });

  it("also stages entries for error responses", () => {
    const event = mockEvent("/");
    setServerTiming(event, "db", { dur: 53 });
    setServerTiming(event, "cache", { dur: 1.2 });
    expect(event.res.errHeaders.get("server-timing")).toBe("db;dur=53, cache;dur=1.2");
    expect(event.res.headers.get("server-timing")).toBe("db;dur=53, cache;dur=1.2");
  });

  it("stores timings in event.context.timing", () => {
    const event = mockEvent("/");
    setServerTiming(event, "db", { dur: 53, desc: "Query" });
    setServerTiming(event, "cache", { dur: 1.2 });
    expect((event.context as any).timing).toEqual([
      { name: "db", dur: 53, desc: "Query" },
      { name: "cache", dur: 1.2 },
    ]);
  });

  it("withServerTiming measures and appends timing", async () => {
    const event = mockEvent("/");
    const result = await withServerTiming(event, "work", async () => {
      await new Promise((r) => setTimeout(r, 10));
      return 42;
    });
    expect(result).toBe(42);
    const header = event.res.headers.get("server-timing");
    expect(header).toMatch(/^work;dur=\d/);
  });

  it("rejects an invalid timing name before running the measured function", async () => {
    const event = mockEvent("/");
    const work = vi.fn();

    await expect(withServerTiming(event, "invalid name", work)).rejects.toThrow(TypeError);
    expect(work).not.toHaveBeenCalled();
  });

  it("withServerTiming works with sync functions", async () => {
    const event = mockEvent("/");
    const result = await withServerTiming(event, "sync", () => "hello");
    expect(result).toBe("hello");
    expect(event.res.headers.get("server-timing")).toMatch(/^sync;dur=/);
  });

  it("withServerTiming records timing on sync error", async () => {
    const event = mockEvent("/");
    await expect(
      withServerTiming(event, "fail", () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(event.res.headers.get("server-timing")).toMatch(/^fail;dur=/);
  });

  it("rejects invalid metric name", () => {
    const event = mockEvent("/");
    expect(() => setServerTiming(event, "invalid name")).toThrow(TypeError);
    expect(() => setServerTiming(event, "bad;token")).toThrow(TypeError);
    expect(() => setServerTiming(event, "")).toThrow(TypeError);
  });

  it("rejects invalid duration", () => {
    const event = mockEvent("/");
    expect(() => setServerTiming(event, "db", { dur: NaN })).toThrow(TypeError);
    expect(() => setServerTiming(event, "db", { dur: Infinity })).toThrow(TypeError);
    expect(() => setServerTiming(event, "db", { dur: -1 })).toThrow(TypeError);
  });

  it("escapes quotes and backslashes in desc", () => {
    const event = mockEvent("/");
    setServerTiming(event, "db", { desc: 'say "hello"' });
    expect(event.res.headers.get("server-timing")).toBe('db;desc="say \\"hello\\""');
  });

  it("escapes backslashes in desc", () => {
    const event = mockEvent("/");
    setServerTiming(event, "db", { desc: "path\\to\\file" });
    expect(event.res.headers.get("server-timing")).toBe('db;desc="path\\\\to\\\\file"');
  });

  it("withServerTiming records timing on async error", async () => {
    const event = mockEvent("/");
    await expect(
      withServerTiming(event, "fail-async", async () => {
        await new Promise((r) => setTimeout(r, 10));
        throw new Error("async boom");
      }),
    ).rejects.toThrow("async boom");
    expect(event.res.headers.get("server-timing")).toMatch(/^fail-async;dur=\d/);
  });
});
