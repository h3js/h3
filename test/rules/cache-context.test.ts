import { H3, HTTPError, defineHandler, setCookie } from "../../src/index.ts";
import type { H3Event, H3EventContext } from "../../src/index.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callMiddleware } from "../../src/middleware.ts";
import { routeRules } from "../../src/rules/middleware.ts";
import { compileFindRouteRules } from "../../src/rules/compiler.ts";
import { createMatcherFromFind } from "../../src/rules/match.ts";
import type { CacheRuleOptions, RouteRuleConfig, RuleHandler } from "../../src/rules/types.ts";
import { createOcacheRuleHandler } from "../../src/rules/cache.ts";

// Per-visitor state, as an auth middleware in front of the cache would leave it.
function identify(event: H3Event): void {
  const user = event.req.headers.get("x-user");
  if (user) {
    event.context.user = { name: user };
    event.context.clientAddress = `10.0.0.${user.length}`;
  }
  const tenant = event.req.headers.get("x-tenant");
  if (tenant) {
    event.context.tenant = tenant;
  }
}

function createApp(
  cache: CacheRuleOptions,
  opts: { config?: ConstructorParameters<typeof H3>[0]; handler?: RuleHandler<"cache"> } = {},
): H3 {
  const app = new H3(opts.config);
  app.use(identify);
  app.use(
    routeRules(
      { "/page/**": { cache } },
      { handlers: { cache: opts.handler ?? createOcacheRuleHandler() } },
    ),
  );
  return app;
}

interface Visitor {
  user?: string;
  tenant?: string;
  waitUntil?: (promise: Promise<unknown>) => void;
}

/** A request as a server adapter hands it over: with `runtime` and `waitUntil`. */
function request(path: string, visitor: Visitor = {}): Request {
  const headers: Record<string, string> = {};
  if (visitor.user) headers["x-user"] = visitor.user;
  if (visitor.tenant) headers["x-tenant"] = visitor.tenant;
  const req = new Request(`http://test${path}`, { headers });
  return Object.assign(req, {
    runtime: { name: "node", node: { req: { visitor: visitor.user } } },
    waitUntil: visitor.waitUntil ?? (() => {}),
  });
}

/** What the handler can read about the visitor. */
function observe(event: H3Event) {
  const context = event.context as H3EventContext & Record<string, unknown>;
  return {
    user: context.user ?? null,
    tenant: context.tenant ?? null,
    clientAddress: context.clientAddress ?? null,
    keys: Object.keys(context).sort(),
    params: context.params ?? null,
    sameContext: event.req.context === event.context,
    runtime: event.runtime ?? null,
    reqRuntime: event.req.runtime ?? null,
    node: event.node ?? null,
  };
}

const ISOLATED = {
  user: null,
  tenant: null,
  clientAddress: null,
  keys: ["matchedRoute", "params", "routeRules"],
  params: { id: "a" },
  sameContext: true,
  runtime: null,
  reqRuntime: null,
  node: null,
};

afterEach(() => {
  vi.useRealTimers();
});

describe("cache rule `allowContext`", () => {
  it("leaves the handler's event alone when unset", async () => {
    const app = createApp({ maxAge: 60 });
    app.get("/page/:id", observe);

    const res = await app.fetch(request("/page/a", { user: "alice" }));
    const seen = await res.json();
    expect(seen.user).toEqual({ name: "alice" });
    expect(seen.clientAddress).toBe("10.0.0.5");
    expect(seen.runtime).toMatchObject({ name: "node" });
    expect(seen.node).toEqual({ req: { visitor: "alice" } });
  });

  it("hides context and runtime from the handler on a miss", async () => {
    const app = createApp({ maxAge: 60, allowContext: [] });
    app.get("/page/:id", observe);

    const res = await app.fetch(request("/page/a", { user: "alice", tenant: "t1" }));
    expect(res.headers.get("x-cache")).toBe("MISS");
    expect(await res.json()).toEqual(ISOLATED);
  });

  it("serves a hit without dispatching the handler", async () => {
    const app = createApp({ maxAge: 60, allowContext: [] });
    const handler = vi.fn(observe);
    app.get("/page/:id", handler);

    await app.fetch(request("/page/a", { user: "alice" }));
    const res = await app.fetch(request("/page/a", { user: "bob" }));
    expect(res.headers.get("x-cache")).toBe("HIT");
    expect(await res.json()).toEqual(ISOLATED);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("keeps the listed keys and stores one entry per value", async () => {
    const app = createApp({ maxAge: 60, allowContext: ["tenant"] });
    const handler = vi.fn(observe);
    app.get("/page/:id", handler);

    const a1 = await (await app.fetch(request("/page/a", { user: "alice", tenant: "t1" }))).json();
    const b = await (await app.fetch(request("/page/a", { user: "bob", tenant: "t2" }))).json();
    const a2 = await app.fetch(request("/page/a", { user: "carol", tenant: "t1" }));
    const none = await (await app.fetch(request("/page/a"))).json();

    expect(a1).toMatchObject({ tenant: "t1", user: null, keys: [...ISOLATED.keys, "tenant"] });
    expect(b).toMatchObject({ tenant: "t2", user: null });
    expect(a2.headers.get("x-cache")).toBe("HIT");
    expect(await a2.json()).toMatchObject({ tenant: "t1" });
    // An absent key is a value of its own.
    expect(none).toMatchObject({ tenant: null, keys: ISOLATED.keys });
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it("hands the handler a copy of a kept object, as it was keyed", async () => {
    const app = new H3();
    let prefs: { theme: string; tags: string[]; font: null } | undefined;
    app.use((event) => {
      prefs = { theme: event.req.headers.get("x-theme") ?? "light", tags: ["a"], font: null };
      event.context.prefs = prefs;
    });
    app.use(
      routeRules(
        { "/page/**": { cache: { maxAge: 60, allowContext: ["prefs"] } } },
        { handlers: { cache: createOcacheRuleHandler() } },
      ),
    );
    app.get("/page/:id", (event) => {
      const kept = event.context.prefs as NonNullable<typeof prefs>;
      const copy = kept !== prefs;
      kept.tags.push("handler");
      return { prefs: kept, copy };
    });

    const res = await app.fetch(
      new Request("http://test/page/a", { headers: { "x-theme": "dark" } }),
    );
    expect(await res.json()).toEqual({
      prefs: { theme: "dark", tags: ["a", "handler"], font: null },
      copy: true,
    });
    expect(prefs).toEqual({ theme: "dark", tags: ["a"], font: null });
    const light = await app.fetch(new Request("http://test/page/a"));
    expect(light.headers.get("x-cache")).toBe("MISS");
  });

  it("fails with a 500 for a kept value that is not plain data", async () => {
    const app = new H3();
    app.use((event) => {
      event.context.since = new Date(0);
    });
    app.use(
      routeRules(
        { "/page/**": { cache: { maxAge: 60, allowContext: ["since"] } } },
        { handlers: { cache: createOcacheRuleHandler() } },
      ),
    );
    const handler = vi.fn(() => "rendered");
    app.get("/page/:id", handler);

    const res = await app.fetch(new Request("http://test/page/a"));
    expect(res.status).toBe(500);
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([
    ["a bigint", 1n],
    ["a function", () => {}],
    ["NaN", Number.NaN],
    ["a Map", new Map()],
    ["an array hole", [1, undefined]],
    [
      "a cycle",
      (() => {
        const cycle: Record<string, unknown> = {};
        cycle.self = cycle;
        return cycle;
      })(),
    ],
  ])("rejects %s", async (_, value) => {
    const app = new H3();
    app.use((event) => {
      event.context.value = { nested: value };
    });
    app.use(
      routeRules(
        { "/page/**": { cache: { maxAge: 60, allowContext: ["value"] } } },
        { handlers: { cache: createOcacheRuleHandler() } },
      ),
    );
    app.get("/page/:id", () => "rendered");

    const res = await app.fetch(new Request("http://test/page/a"));
    expect(res.status).toBe(500);
  });

  it("keeps separate `GET` and `HEAD` entries", async () => {
    const app = createApp({ maxAge: 60, allowContext: ["tenant"] });
    app.get("/page/:id", () => "body");

    await app.fetch(request("/page/a", { tenant: "t1" }));
    const head = await app.fetch(
      new Request("http://test/page/a", { method: "HEAD", headers: { "x-tenant": "t1" } }),
    );
    expect(head.headers.get("x-cache")).toBe("MISS");
    const get = await app.fetch(request("/page/a", { tenant: "t1" }));
    expect(get.headers.get("x-cache")).toBe("HIT");
    expect(await get.text()).toBe("body");
  });

  it("dispatches concurrent requests for one key once, isolated", async () => {
    const app = createApp({ maxAge: 60, allowContext: ["tenant"] });
    const handler = vi.fn(async (event: H3Event) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return observe(event);
    });
    app.get("/page/:id", handler);

    const responses = await Promise.all([
      app.fetch(request("/page/a", { user: "alice", tenant: "t1" })),
      app.fetch(request("/page/a", { user: "bob", tenant: "t1" })),
      app.fetch(request("/page/a", { user: "carol", tenant: "t2" })),
    ]);
    const bodies = await Promise.all(responses.map((res) => res.json()));
    expect(bodies.map((body) => [body.user, body.tenant])).toEqual([
      [null, "t1"],
      [null, "t1"],
      [null, "t2"],
    ]);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  describe("`swr` refresh with an `await` in the handler", () => {
    async function refresh(cache: CacheRuleOptions) {
      vi.useFakeTimers({ toFake: ["Date"] });
      const app = createApp({ swr: true, maxAge: 60, ...cache });
      const seen: unknown[] = [];
      app.get("/page/:id", async (event) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        seen.push(event.context.user ?? null);
        return { user: event.context.user ?? null, runtime: event.runtime?.node ?? null };
      });

      await app.fetch(request("/page/a", { user: "alice" }));
      vi.setSystemTime(Date.now() + 120_000);
      const refreshes: Promise<unknown>[] = [];
      const stale = await app.fetch(
        request("/page/a", { user: "bob", waitUntil: (promise) => refreshes.push(promise) }),
      );
      expect(stale.headers.get("x-cache")).toBe("STALE");
      await stale.text();
      await Promise.all(refreshes);
      const fresh = await app.fetch(request("/page/a", { user: "carol" }));
      expect(fresh.headers.get("x-cache")).toBe("HIT");
      return { seen, stored: await fresh.json() };
    }

    it("stores the refreshing visitor's context when unset", async () => {
      const { seen, stored } = await refresh({});
      expect(seen).toEqual([{ name: "alice" }, { name: "bob" }]);
      expect(stored).toEqual({ user: { name: "bob" }, runtime: { req: { visitor: "bob" } } });
    });

    it("stores no visitor's context with `allowContext`", async () => {
      const { seen, stored } = await refresh({ allowContext: [] });
      expect(seen).toEqual([null, null]);
      expect(stored).toEqual({ user: null, runtime: null });
    });
  });

  it.each([
    ["buffered", false],
    ["`stream: true`", true],
  ])("isolates a %s body that reads the context after the handler returned", async (_, stream) => {
    const app = createApp({ maxAge: 60, stream, allowContext: [] });
    app.get("/page/:id", (event) => {
      const encoder = new TextEncoder();
      return new ReadableStream({
        async pull(controller) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          controller.enqueue(encoder.encode(JSON.stringify(event.context.user ?? null)));
          controller.close();
        },
      });
    });

    const miss = await app.fetch(request("/page/a", { user: "alice" }));
    expect(await miss.text()).toBe("null");
    const hit = await app.fetch(request("/page/a", { user: "bob" }));
    expect(hit.headers.get("x-cache")).toBe("HIT");
    expect(await hit.text()).toBe("null");
  });

  it("keeps the caller's context intact for outer middleware and hooks", async () => {
    const after: Record<string, unknown>[] = [];
    const snapshot = (event: H3Event, from: string) => ({
      from,
      user: event.context.user,
      leaked: event.context.leaked ?? null,
      params: event.context.params,
      runtime: event.runtime?.name,
    });
    const app = new H3({
      onResponse: (_res, event) => {
        after.push(snapshot(event, "onResponse"));
      },
    });
    app.use(async (event, next) => {
      identify(event);
      const res = await next();
      after.push(snapshot(event, "middleware"));
      return res;
    });
    app.use(
      routeRules(
        { "/page/**": { cache: { maxAge: 60, allowContext: [] } } },
        { handlers: { cache: createOcacheRuleHandler() } },
      ),
    );
    app.get("/page/:id", (event) => {
      event.context.leaked = true;
      event.context.params!.id = "changed";
      delete event.context.user;
      return "ok";
    });

    await app.fetch(request("/page/a", { user: "alice" }));
    const expected = {
      user: { name: "alice" },
      leaked: null,
      params: { id: "a" },
      runtime: "node",
    };
    expect(after).toEqual([
      { from: "middleware", ...expected },
      { from: "onResponse", ...expected },
    ]);
  });

  it("keeps the caller's context intact when the handler throws", async () => {
    const errors: unknown[] = [];
    const app = createApp(
      { maxAge: 60, allowContext: [] },
      {
        config: {
          onError: (_error, event) => {
            errors.push(event.context.user);
          },
        },
      },
    );
    app.get("/page/:id", (event) => {
      event.context.user = { name: "handler" };
      throw new HTTPError({ status: 503, message: "down" });
    });

    const res = await app.fetch(request("/page/a", { user: "alice" }));
    expect(res.status).toBe(503);
    expect(errors).toEqual([{ name: "alice" }]);
  });

  it("delivers the handler's headers and cookies", async () => {
    const app = createApp({ maxAge: 60, allowContext: [] });
    app.get("/page/:id", (event) => {
      event.res.headers.set("x-rendered", "1");
      setCookie(event, "seen", "1");
      return "ok";
    });

    const miss = await app.fetch(request("/page/a"));
    expect(miss.headers.get("x-rendered")).toBe("1");
    expect(miss.headers.get("set-cookie")).toBe("seen=1; Path=/");
    const hit = await app.fetch(request("/page/a"));
    expect(hit.headers.get("x-cache")).toBe("HIT");
    expect(hit.headers.get("x-rendered")).toBe("1");
    expect(hit.headers.get("set-cookie")).toBeNull();
  });

  it("keeps `waitUntil` working on the isolated event", async () => {
    const app = createApp({ maxAge: 60, allowContext: [] });
    const waited: Promise<unknown>[] = [];
    app.get("/page/:id", (event) => {
      event.waitUntil(Promise.resolve("task"));
      return "ok";
    });

    await app.fetch(request("/page/a", { waitUntil: (promise) => waited.push(promise) }));
    expect(await Promise.all(waited)).toContain("task");
  });

  it("does not deadlock with `routeRules()` as route middleware", async () => {
    const app = new H3();
    app.use(identify);
    const handler = vi.fn(observe);
    app.get("/page/:id", handler, {
      middleware: [
        routeRules(
          { "/page/**": { cache: { maxAge: 60, allowContext: [] } } },
          { handlers: { cache: createOcacheRuleHandler() } },
        ),
      ],
    });

    const miss = await app.fetch(request("/page/a", { user: "alice" }));
    expect(await miss.json()).toMatchObject({ user: null, runtime: null });
    const hit = await app.fetch(request("/page/a", { user: "bob" }));
    expect(hit.headers.get("x-cache")).toBe("HIT");
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("has no effect with `headersOnly`", async () => {
    const app = createApp({ maxAge: 60, headersOnly: true, allowContext: [] });
    app.get("/page/:id", observe);

    const seen = await (await app.fetch(request("/page/a", { user: "alice" }))).json();
    expect(seen.user).toEqual({ name: "alice" });
  });

  it("works through a compiled matcher", async () => {
    const config: Record<string, RouteRuleConfig> = {
      "/page/**": { cache: { maxAge: 60, allowContext: ["tenant"] } },
    };
    const code = compileFindRouteRules(config);
    expect(code).toContain("allowContext");
    // eslint-disable-next-line no-new-func
    const find = new Function("__ruleHandlers__$cache", `return (${code});`)(
      createOcacheRuleHandler(),
    );
    const matcher = createMatcherFromFind(find);
    const app = new H3();
    app.use(identify);
    app.use((event, next) => {
      const { routeRules, routeRuleMiddleware } = matcher(
        event.req.method.toUpperCase(),
        event.url.pathname,
      );
      event.context.routeRules = routeRules;
      return callMiddleware(event, routeRuleMiddleware, () => next());
    });
    const handler = vi.fn(observe);
    app.get("/page/:id", handler);

    const a = await (await app.fetch(request("/page/a", { user: "alice", tenant: "t1" }))).json();
    expect(a).toMatchObject({ user: null, tenant: "t1", runtime: null });
    const hit = await app.fetch(request("/page/a", { user: "bob", tenant: "t1" }));
    expect(hit.headers.get("x-cache")).toBe("HIT");
    const other = await app.fetch(request("/page/a", { tenant: "t2" }));
    expect(other.headers.get("x-cache")).toBe("MISS");
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("keeps `defineHandler` per-route middleware inside the isolated dispatch", async () => {
    const app = createApp({ maxAge: 60, allowContext: [] });
    app.get(
      "/page/:id",
      defineHandler({
        middleware: [
          (event) => {
            event.context.fromRouteMiddleware = event.context.user ?? "none";
          },
        ],
        handler: (event) => ({ seen: event.context.fromRouteMiddleware }),
      }),
    );

    const res = await app.fetch(request("/page/a", { user: "alice" }));
    expect(await res.json()).toEqual({ seen: "none" });
  });
});
