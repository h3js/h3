import { describe, expect, test, vi } from "vitest";
import { toMiddleware } from "../../src/middleware.ts";
import { defineHandler, defineJsonRpcHandler, H3, mockEvent } from "../../src/index.ts";

import type { Middleware } from "../../src/types/handler.ts";

describe("toMiddleware", () => {
  test("keeps middleware on a composed handler", () => {
    const handler = vi.fn(() => "secret");
    const authGuard: Middleware = (event, next) =>
      event.req.headers.has("authorization") ? next() : new Response(null, { status: 403 });
    const middleware = toMiddleware(defineHandler({ middleware: [authGuard], handler }));
    const next = vi.fn();

    expect(middleware(mockEvent("/"), next)).toMatchObject({ status: 403 });
    expect(handler).not.toHaveBeenCalled();
    const allowed = mockEvent("/", { headers: { authorization: "ok" } });
    expect(middleware(allowed, next)).toBe("secret");
    expect(handler).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
  });

  test("falls through on 404 and undefined from a composed handler", async () => {
    const guard = vi.fn();
    const handler = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 }));
    const middleware = toMiddleware(defineHandler({ middleware: [guard], handler }));
    const next = vi.fn(() => "fallback");

    expect(await middleware(mockEvent("/"), next)).toBe("fallback");
    expect(middleware(mockEvent("/"), next)).toBe("fallback");
    expect(guard).toHaveBeenCalledTimes(2);
    expect(next).toHaveBeenCalledTimes(2);
  });

  test("runs JSON-RPC middleware before dispatching a method", async () => {
    const method = vi.fn(() => "secret");
    const middleware = toMiddleware(
      defineJsonRpcHandler({
        middleware: [() => new Response(null, { status: 403 })],
        methods: { read: method },
      }),
    );
    const event = mockEvent("/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "read" }),
    });
    expect(await middleware(event, vi.fn())).toMatchObject({ status: 403 });
    expect(method).not.toHaveBeenCalled();
  });

  test.each([undefined, null])("treats %s as a noop", (input) => {
    const middleware = toMiddleware(input);
    const next = vi.fn(() => "fallback");
    expect(middleware.name).toBe("noopMiddleware");
    expect(middleware(mockEvent("/"), next)).toBe("fallback");
    expect(next).toHaveBeenCalledOnce();
  });

  test("uses fetch for a non-H3 object with a handler property", async () => {
    const input = {
      fetch: () => new Response("from-fetch"),
      handler: () => "raw",
    };
    for (const fetchable of [input, Object.assign(Object.create(null), input)]) {
      const result = await toMiddleware(fetchable)(mockEvent("/"), vi.fn());
      expect(await (result as Response).text()).toBe("from-fetch");
    }
  });

  test("uses the event handler of an H3 app", () => {
    const middleware = toMiddleware(new H3().get("/", () => "sub"));
    expect(middleware(mockEvent("/"), vi.fn())).toBe("sub");
  });

  test("fetchable", async () => {
    const middleware = toMiddleware({
      fetch() {
        return new Response("ok");
      },
    });
    const next = vi.fn();
    const res = await middleware(mockEvent("/"), next);
    expect(next).not.toHaveBeenCalled();
    expect(await (res as Response)!.text()).toBe("ok");
  });

  test("fetchable (404)", async () => {
    const middleware = toMiddleware({
      fetch() {
        return new Response("404", { status: 404 });
      },
    });
    const next = vi.fn();
    await middleware(mockEvent("/"), next);
    expect(next).toHaveBeenCalled();
  });

  test("handler", () => {
    const middleware = toMiddleware(() => "OK");
    const next = vi.fn();
    const res = middleware(mockEvent("/"), next);
    expect(next).not.toHaveBeenCalled();
    expect(res).toBe("OK");
  });

  test("handler (async)", async () => {
    const middleware = toMiddleware(async () => "OK");
    const next = vi.fn();
    const res = await middleware(mockEvent("/"), next);
    expect(next).not.toHaveBeenCalled();
    expect(res).toBe("OK");
  });

  test("handler (async 404)", async () => {
    const middleware = toMiddleware(async () => undefined);
    const next = vi.fn();
    await middleware(mockEvent("/"), next);
    expect(next).toHaveBeenCalled();
  });

  test("middleware", async () => {
    const _middleware = (_: any, next: any) => next();
    const middleware = toMiddleware(_middleware);
    expect(middleware).toBe(_middleware);
  });

  test("invalid", async () => {
    const middleware = toMiddleware({ handler: "boo" } as any);
    const next = vi.fn();
    expect(middleware.name).toBe("noopMiddleware");
    await middleware(mockEvent("/"), next);
    expect(next).toHaveBeenCalled();
  });
});

describe("composed middleware invalidation", () => {
  test("use() after first request invalidates the composed chain", async () => {
    const app = new H3().get("/t", () => "ok");
    app.use((_, next) => next());
    expect(await (await app.request("/t")).text()).toBe("ok");
    app.use(() => "intercepted");
    expect(await (await app.request("/t")).text()).toBe("intercepted");
  });

  test("use() on a mounted app after first request invalidates its chain", async () => {
    const child = new H3().get("/t", () => "ok");
    child.use((_, next) => next());
    const app = new H3().mount("/sub", child);
    expect(await (await app.request("/sub/t")).text()).toBe("ok");
    child.use(() => "intercepted");
    expect(await (await app.request("/sub/t")).text()).toBe("intercepted");
  });
});

describe("~getMiddleware compat", () => {
  test("instance-level override provides per-event middleware (nitro pattern)", async () => {
    const app = new H3().get("/test", (event) => `handler:${event.context.order}`);
    const push = (name: string): Middleware => {
      return (event, next) => {
        event.context.order = `${event.context.order || ""}+${name}`;
        return next();
      };
    };
    app.use(push("global"));
    // Nitro assigns an instance-level override returning a per-event array:
    // https://github.com/nitrojs/nitro/blob/main/src/build/virtual/app.ts
    app["~getMiddleware"] = (event, route) => {
      const middleware = [...app["~middleware"]];
      if (event.url.pathname === "/test" && route) {
        middleware.push(push("extra"));
      }
      return middleware;
    };
    // Repeated requests: override must run per event (no stale precomposition)
    for (let i = 0; i < 2; i++) {
      const res = await app.request("/test");
      expect(await res.text()).toBe("handler:+global+extra");
    }
  });

  test("custom ~getMiddleware executes route-level middleware", async () => {
    const seen: string[] = [];
    const app = new H3();
    app.use(() => {
      seen.push("global");
    });
    app.get("/x", () => "ok", {
      middleware: [
        () => {
          seen.push("route");
        },
      ],
    });
    app["~getMiddleware"] = function () {
      return this["~middleware"];
    };
    const res = await app.request("/x");
    expect(await res.text()).toBe("ok");
    expect(seen).toEqual(["global", "route"]);
  });

  test("route middleware only runs once with default dispatcher", async () => {
    let count = 0;
    const app = new H3();
    app.get("/count", () => "ok", {
      middleware: [
        (_event, next) => {
          count++;
          return next();
        },
      ],
    });
    const res = await app.request("/count");
    expect(count).toBe(1);
    expect(await res.text()).toBe("ok");
  });
});
