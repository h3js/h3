import { describe, it, vi, expect } from "vitest";
import { H3 } from "../../src/h3.ts";

describe("H3", () => {
  it("plugins work", () => {
    const pluginA = vi.fn();
    const pluginB = vi.fn();
    const app = new H3({ plugins: [pluginA] }).register(pluginB);
    expect(pluginA).toHaveBeenCalledWith(app);
    expect(pluginB).toHaveBeenCalledWith(app);
  });
});

describe("H3 onResponse hook", () => {
  it("runs a sync hook before fetch() returns a plain Response", () => {
    const calls: string[] = [];
    const app = new H3({ onResponse: () => void calls.push("onResponse") });
    app.get("/", () => "ok");

    const res = app.fetch(new Request("http://localhost/"));
    calls.push("returned");

    expect(res).toBeInstanceOf(Response);
    expect(calls).toEqual(["onResponse", "returned"]);
  });

  it("absorbs a sync throw and still returns the response synchronously", async () => {
    const hookError = new Error("boom");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = new H3({
      onResponse: () => {
        throw hookError;
      },
    });
    app.get("/", () => "ok");

    const res = app.fetch(new Request("http://localhost/")) as Response;

    expect(res).toBeInstanceOf(Response);
    expect(await res.text()).toBe("ok");
    expect(consoleError).toHaveBeenCalledWith(hookError);
    consoleError.mockRestore();
  });

  it("waits for an async hook before resolving the response", async () => {
    const calls: string[] = [];
    const app = new H3({
      onResponse: async () => {
        await new Promise((r) => setTimeout(r, 1));
        calls.push("onResponse");
      },
    });
    app.get("/", () => "ok");

    const res = app.fetch(new Request("http://localhost/"));
    expect(res).toBeInstanceOf(Promise);
    expect(await (await res).text()).toBe("ok");
    expect(calls).toEqual(["onResponse"]);
  });

  it("absorbs a rejected async hook and still returns the response", async () => {
    const hookError = new Error("async boom");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = new H3({ onResponse: () => Promise.reject(hookError) });
    app.get("/", () => "ok");

    const res = await app.fetch(new Request("http://localhost/"));

    expect(await res.text()).toBe("ok");
    expect(consoleError).toHaveBeenCalledWith(hookError);
    consoleError.mockRestore();
  });

  it("absorbs a hook result whose `then` getter throws", () => {
    const hookError = new Error("then getter");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = new H3({
      onResponse: () =>
        ({
          // oxlint-disable-next-line unicorn/no-thenable -- intentionally hostile thenable
          get then() {
            throw hookError;
          },
        }) as any,
    });
    app.get("/", () => "ok");

    const res = app.fetch(new Request("http://localhost/"));

    expect(res).toBeInstanceOf(Response);
    expect(consoleError).toHaveBeenCalledWith(hookError);
    consoleError.mockRestore();
  });
});
