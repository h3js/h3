import { beforeEach, vi } from "vitest";
import { describeMatrix } from "./_setup.ts";
import { H3 } from "../src/h3.ts";
import { defineHandler } from "../src/handler.ts";
import { Hono } from "hono";
import { toMiddleware } from "../src/middleware.ts";
import { kNotFound } from "../src/response.ts";
import { HTTPError, onError, onResponse, type H3Event } from "../src/index.ts";

describeMatrix("middleware", (t, { it, expect }) => {
  beforeEach(() => {
    t.app.use((event) => {
      if (event.req.headers.has("x-intercept1")) {
        return "Intercepted 1";
      }
      event.context._middleware = [];
      (event.context._middleware as string[]).push(`(event)`);
    });

    t.app.use(async (event) => {
      (event.context._middleware as string[]).push(`async (event)`);
      await Promise.resolve();
    });

    t.app.use(async (event, next) => {
      (event.context._middleware as string[]).push(`async (event, next)`);
      const value = await next();
      return value;
    });

    t.app.use(async (event, next) => {
      (event.context._middleware as string[]).push(`async (event, next) (passthrough)`);
      await next();
    });

    t.app.use((event, next) => {
      (event.context._middleware as string[]).push(`(event, next)`);
      return next();
    });

    t.app.use(
      "/test/**",
      new H3().all("/test", (event) =>
        event.req.headers.has("x-async") ? Promise.resolve("Hello World!") : "Hello World!",
      ).handler,
      {
        method: "GET",
        match: (event) => !event.req.headers.has("x-skip"),
      },
    );

    t.app.use(
      "/custom-404",
      () =>
        new Response("Not found", {
          status: 404,
          statusText: "Page not found",
        }),
    );

    let count = 0;
    t.app.get(
      "/**",
      defineHandler({
        middleware: [
          (event) => {
            (event.context._middleware as string[]).push(`route (define)`);
          },
        ],
        handler: (event) => {
          count++;
          return {
            count,
            log: (event.context._middleware as string[]).join(" > "),
          };
        },
      }),
      {
        middleware: [
          (event) => {
            (event.context._middleware as string[]).push(`route (register)`);
          },
        ],
      },
    );
  });

  it("should run all middleware in order", async () => {
    const response = await t.app.request("/");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      log: "(event) > async (event) > async (event, next) > async (event, next) (passthrough) > (event, next) > route (register) > route (define)",
      count: 1,
    });
  });

  it("intercepted middleware", async () => {
    const response = await t.app.request("/", {
      headers: { "x-intercept1": "1" },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("Intercepted 1");
  });

  it("routed middleware", async () => {
    const response = await t.app.request("/test/");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("Hello World!");

    const response2 = await t.app.request("/test/", {
      headers: { "x-async": "1" },
    });
    expect(response2.status).toBe(200);
    expect(await response2.text()).toBe("Hello World!");
  });

  it("middleware filters", async () => {
    expect(
      (
        await t.app.request("/test", {
          method: "POST",
        })
      ).status,
    ).toBe(404);

    expect(
      await (
        await t.app.request("/test", {
          headers: { "x-skip": "1" },
        })
      ).text(),
    ).not.toBe("Hello World!");
  });

  it("routed middleware (fallback to main)", async () => {
    const response = await t.app.request("/test/...");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ log: expect.any(String) });
  });

  it("return custom 404 response in middleware", async () => {
    const result = await t.fetch("/custom-404");
    expect(result.status).toBe(404);
    expect(result.statusText).toBe("Page not found");
  });

  it("can mount sub-router as middleware", async () => {
    t.app.get("/", () => "hi!");

    const honoApp = new Hono().get("/hello", (c) => {
      return c.text("world");
    });
    t.app.use(toMiddleware(honoApp));

    const res = await t.fetch("/hello");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("world");

    const res2 = await t.fetch("/");
    expect(res2.status).toBe(200);
    expect(await res2.text()).toBe("hi!");
  });

  it("GET-scoped global middleware also runs for HEAD requests", async () => {
    const app = new H3();
    const seen: string[] = [];
    app.use(
      (event) => {
        seen.push(event.req.method);
      },
      { method: "GET" },
    );
    app.get("/foo", () => "hello");

    const headRes = await app.request("/foo", { method: "HEAD" });
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe("");

    const postRes = await app.request("/foo", { method: "POST" });
    expect(postRes.status).toBe(404); // no POST route; POST-scoped exclusion still holds

    expect(seen).toEqual(["HEAD"]); // ran for HEAD, not for POST
  });

  it('onResponse() does not duplicate "Set-Cookie" headers', async () => {
    // onResponse uses toResponse() internally (#1259)
    t.app.use(onResponse(() => {}));

    t.app.use((event) => {
      event.res.headers.append("Set-Cookie", "session=abc123; Path=/; HttpOnly");
      return new Response("Hello");
    });

    const res = await t.fetch("/");
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie()).toMatchObject(["session=abc123; Path=/; HttpOnly"]);
  });

  // Regression for #1477: the Uint8Array branch used to set `content-length` on
  // `event.res.headers` after it had already been cleared, losing the header and
  // re-populating `event.res`, which a second `toResponse()` pass (e.g. this
  // `onResponse()` middleware, #1259) would then merge as stale/duplicated headers.
  it("keeps content-length for a Uint8Array response without duplicating headers (#1477)", async () => {
    t.app.use(onResponse(() => {}));

    t.app.use((event) => {
      event.res.headers.append("Set-Cookie", "session=abc123; Path=/; HttpOnly");
      return new Uint8Array([1, 2, 3]);
    });

    const res = await t.fetch("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("3");
    expect(res.headers.getSetCookie()).toMatchObject(["session=abc123; Path=/; HttpOnly"]);
  });

  // Regression: `event.url.pathname` is canonicalized before matching (needless
  // escapes like `%40` decoded to `@`), but a route filter string passed to
  // `use(route, ...)` was handed to `routeToRegExp()` raw — so an escaped filter
  // like `/%40admin/**` could never match the canonicalized pathname of a
  // request for `/@admin/...`.
  it("canonicalizes a needlessly-escaped route filter passed to use()", async () => {
    let ran = false;
    t.app.use("/%40admin/**", () => {
      ran = true;
    });
    t.app.get("/@admin/x", () => "ok");

    const res = await t.fetch("/@admin/x");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
    expect(ran).toBe(true);
  });
});

// Regression: `use(route, ...)` used to compile its own regex for the route
// filter while the router matched with rou3, and the two disagreed — so a
// request could reach a handler with the guard registered for it skipped.
// A `:param` regex was `[^/]+`, rejecting the empty segment rou3's trie accepted
// (`/admin//` reached `/admin/:id` with `id: ""`), and the `/**` regex made the
// separator optional (`/admin/**` also fired on `/adminx`). Both matchers are
// now rou3, so the scope of a `use()` is the match-set of the same pattern.
describeMatrix("middleware route scope", (t, { it, expect }) => {
  // Every path here is routed by its own pattern, so its guard must fire.
  const scopes = [
    // `:id` needs a value, so `/admin//` is not routed; `*` accepts an empty one.
    { route: "/admin/:id", paths: ["/admin/7", "/admin/7/"] },
    { route: "/admin/**", paths: ["/admin", "/admin/", "/admin//", "/admin/x", "/admin/x/y"] },
    // A named `**` needs at least one segment, so `/files` itself is not routed.
    { route: "/files/**:rest", paths: ["/files/a", "/files/a/b", "/files/a/b/"] },
    { route: "/a/*", paths: ["/a", "/a/", "/a//", "/a/x", "/a/x/"] },
    { route: "/api", paths: ["/api", "/api/"] },
  ];

  for (const { route, paths } of scopes) {
    it(`guards every path routed by ${route}`, async () => {
      t.app.use(route, () => "DENIED");
      t.app.all(route, () => "ALLOWED");
      for (const path of paths) {
        const res = await t.fetch(path);
        expect(await res.text(), `${route} vs ${path}`).toBe("DENIED");
      }
    });
  }

  it("does not let a `/**` scope bleed past the segment boundary", async () => {
    const seen: string[] = [];
    t.app.use("/admin/**", (event) => {
      seen.push(event.url.pathname);
    });
    t.app.get("/**", () => "ok");

    for (const path of ["/adminx", "/administrator", "/admin-panel", "/ad"]) {
      expect(await (await t.fetch(path)).text()).toBe("ok");
    }
    expect(seen).toEqual([]);

    await t.fetch("/admin/x");
    expect(seen).toEqual(["/admin/x"]);
  });

  // A leading empty segment is only reachable in web mode: the node test client
  // resolves `//admin/...` against its base URL as a protocol-relative URL.
  it.skipIf(t.target === "node")("guards a path with an empty leading segment", async () => {
    t.app.use(String.raw`/([^\x2f]*)/admin/**`, () => "DENIED");
    t.app.get(String.raw`/([^\x2f]*)/admin/users`, () => "ALLOWED");

    const res = await t.app.request(new Request("http://localhost//admin/users"));
    expect(await res.text()).toBe("DENIED");
  });

  // `on()` percent-encoded these (via `new URL(route, "http://_")`) while
  // `use()` kept them literal, so the route was reachable at its encoded path
  // while its guard, registered from the same string, matched nothing.
  // See `normalizeRoute` in src/utils/internal/path.ts.
  const unencodedScopes = [
    { route: "/café/secret", guard: "/café/**", path: "/caf%C3%A9/secret" },
    { route: "/a b/secret", guard: "/a b/**", path: "/a%20b/secret" },
    // h3 leaves `^` as written (a regex operator), but rou3 encodes it in literal text.
    { route: "/a^b/secret", guard: "/a^b/**", path: "/a%5Eb/secret" },
    { route: "/a^b", guard: "/a^b", path: "/a%5Eb" },
  ];

  for (const { route, guard, path } of unencodedScopes) {
    it(`guards ${path} registered as ${guard}`, async () => {
      t.app.use(guard, () => "DENIED");
      t.app.get(route, () => "ALLOWED");

      expect(await (await t.fetch(path)).text()).toBe("DENIED");
    });
  }

  it("exposes rou3 param names in middlewareParams", async () => {
    let params: Record<string, string> | undefined;
    t.app.use("/mix/(\\w+)/:id/**:rest", (event) => {
      params = event.context.middlewareParams;
    });
    t.app.get("/**", () => "ok");

    await t.fetch("/mix/q/7/a/b");
    expect(params).toEqual({ "0": "q", id: "7", rest: "a/b" });
  });
});

// Regression: `use(fn, { method })` uppercased the scope but compared it against
// a raw `event.req.method`, so a guard scoped to a method was skipped whenever
// the request spelled that method in any other case — and a skipped middleware
// falls through to the method-agnostic route (fail-open), unlike a method-scoped
// route, which just 404s. `new Request()` only normalizes the fetch spec's fixed
// token list (DELETE/GET/HEAD/OPTIONS/POST/PUT), so `patch` reaches handlers
// verbatim through `app.fetch()` on every runtime.
describeMatrix("middleware method scope", (t, { it, expect }) => {
  // `t.app.request()` instead of `t.fetch()`: in node mode the latter goes over a
  // real socket, and llhttp rejects an unknown-cased method token with a 400
  // before h3 sees it. The in-process path is the one that is actually reachable.
  const request = (method: string) => t.app.request("http://localhost/secret", { method });

  for (const method of ["PATCH", "patch", "PaTcH"]) {
    it(`guards a PATCH-scoped route spelled ${method}`, async () => {
      t.app.use(() => "DENIED", { method: "PATCH" });
      t.app.all("/secret", () => "SECRET");

      expect(await (await request(method)).text()).toBe("DENIED");
    });
  }

  it("does not match a genuinely different method", async () => {
    let ran = false;
    t.app.use(
      () => {
        ran = true;
        return "DENIED";
      },
      { method: "PATCH" },
    );
    t.app.all("/secret", () => "SECRET");

    for (const method of ["POST", "post"]) {
      expect(await (await request(method)).text(), method).toBe("SECRET");
    }
    expect(ran).toBe(false);
  });

  it("matches HEAD for a lowercase `get` scope", async () => {
    const seen: string[] = [];
    t.app.use((event) => void seen.push(event.req.method), { method: "get" });
    t.app.get("/foo", () => "hello");

    const res = await t.app.request("http://localhost/foo", { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(seen).toEqual(["HEAD"]);
  });

  it("matches an unnormalized `head` token for a GET scope", async () => {
    const seen: string[] = [];
    t.app.use((event) => void seen.push(event.req.method), { method: "GET" });
    t.app.all("/foo", () => "hello");

    // `new Request()` normalizes `head` to `HEAD`; force the token back to model a
    // runtime that hands h3 the method as it arrived on the wire.
    const req = new Request("http://localhost/foo", { method: "HEAD" });
    Object.defineProperty(req, "method", { value: "head", configurable: true });

    const res = await t.app.request(req);
    expect(res.status).toBe(200);
    expect(seen).toEqual(["head"]);
  });
});

describeMatrix("onError middleware", (t, { it, expect }) => {
  it("catches 404 for unmatched routes and returns custom response", async () => {
    let seenError: HTTPError | undefined;
    t.app.use(
      onError((error) => {
        seenError = error;
        return new Response(
          JSON.stringify({
            title: "Not Found",
            status: error.status,
          }),
          {
            status: error.status,
            headers: { "content-type": "application/problem+json" },
          },
        );
      }),
    );

    const res = await t.fetch("/missing");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(await res.json()).toEqual({ title: "Not Found", status: 404 });
    expect(seenError).toBeInstanceOf(HTTPError);
    expect(seenError?.unhandled).toBeFalsy();
    expect(seenError?.message).toContain("Cannot find any route matching [GET]");
    expect(t.hooks.onError).not.toHaveBeenCalled();
  });

  it("observes 404 and falls through to default response when hook returns undefined", async () => {
    const seen: HTTPError[] = [];
    t.app.use(
      onError((error) => {
        seen.push(error);
      }),
    );

    const res = await t.fetch("/missing");
    expect(res.status).toBe(404);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeInstanceOf(HTTPError);
    expect(seen[0]!.status).toBe(404);
    expect(seen[0]!.unhandled).toBeFalsy();
    expect(t.hooks.onError).toHaveBeenCalledTimes(1);
  });

  it("catches kNotFound returned or thrown by a route handler", async () => {
    const seen: HTTPError[] = [];
    t.app.use(
      onError((error) => {
        seen.push(error);
        return new Response(`caught:${error.status}`, { status: error.status });
      }),
    );
    t.app.get("/returned", () => kNotFound);
    t.app.get("/thrown", () => {
      throw kNotFound;
    });

    const res1 = await t.fetch("/returned");
    expect(res1.status).toBe(404);
    expect(await res1.text()).toBe("caught:404");

    const res2 = await t.fetch("/thrown");
    expect(res2.status).toBe(404);
    expect(await res2.text()).toBe("caught:404");

    expect(seen).toHaveLength(2);
    expect(seen[0]!.unhandled).toBeFalsy();
    expect(seen[1]!.unhandled).toBeFalsy();
  });

  it("catches an HTTPError returned by a route handler", async () => {
    t.app.use(
      onError((error) => {
        return new Response(`${error.status}:${error.message}`, { status: error.status });
      }),
    );
    t.app.get("/item", () => new HTTPError({ status: 404, message: "Item missing" }));

    const res = await t.fetch("/item");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("404:Item missing");
  });

  it("does not run for matched routes returning undefined or a normal value", async () => {
    let called = false;
    t.app.use(
      onError(() => {
        called = true;
      }),
    );
    t.app.get("/empty", () => {});
    t.app.get("/ok", () => "ok");

    const resEmpty = await t.fetch("/empty");
    expect(resEmpty.status).toBe(200);
    expect(await resEmpty.text()).toBe("");

    const resOk = await t.fetch("/ok");
    expect(resOk.status).toBe(200);
    expect(await resOk.text()).toBe("ok");

    expect(called).toBe(false);
  });

  it("respects route scope when catching 404 errors", async () => {
    t.app.use(
      "/api/**",
      onError(() => new Response("api 404", { status: 404 })),
    );

    const apiRes = await t.fetch("/api/missing");
    expect(apiRes.status).toBe(404);
    expect(await apiRes.text()).toBe("api 404");

    const otherRes = await t.fetch("/other/missing");
    expect(otherRes.status).toBe(404);
    expect(await otherRes.text()).not.toBe("api 404");
  });

  it("catches 404 on HEAD requests and preserves empty body", async () => {
    let seenMethod: string | undefined;
    t.app.use(
      onError((error) => {
        seenMethod = error.message;
        return new Response("not found", { status: 404 });
      }),
    );

    const res = await t.fetch("/missing", { method: "HEAD" });
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("");
    expect(seenMethod).toContain("[HEAD]");
  });

  it("catches 404 inside a mounted app", async () => {
    const hook = vi.fn();
    const api = new H3().use(onError(hook)).get("/users", () => "users");
    t.app.mount("/api", api);

    expect(await (await t.fetch("/api/users")).text()).toBe("users");
    expect(hook).not.toHaveBeenCalled();

    expect((await t.fetch("/api/missing")).status).toBe(404);
    expect(hook).toHaveBeenCalledTimes(1);
    expect(hook.mock.calls[0]![0]!.status).toBe(404);
  });

  for (const [name, nest] of [
    ["toMiddleware(app)", (app: H3) => toMiddleware(app)],
    ["app.handler", (app: H3) => app.handler],
    ["a function calling app.handler", (app: H3) => (event: H3Event) => app.handler(event)],
  ] as const) {
    it(`does not stop fall-through of a nested app used as ${name}`, async () => {
      const innerHook = vi.fn();
      const outerHook = vi.fn();
      const inner = new H3().use(onError(innerHook)).get("/inner", () => "inner");
      t.app.use(onError(outerHook));
      t.app.use(nest(inner) as any);
      t.app.get("/outer", () => "outer");

      expect(await (await t.fetch("/inner")).text()).toBe("inner");

      const res = await t.fetch("/outer");
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("outer");
      expect(innerHook).not.toHaveBeenCalled();
      expect(outerHook).not.toHaveBeenCalled();

      expect((await t.fetch("/missing")).status).toBe(404);
      expect(innerHook).not.toHaveBeenCalled();
      expect(outerHook).toHaveBeenCalledTimes(1);
      expect(outerHook.mock.calls[0]![0]!.status).toBe(404);
    });
  }

  it("preserves fall-through and root 404 handling for app-less events", async () => {
    const innerHook = vi.fn();
    const outerHook = vi.fn();
    const inner = new H3().use(onError(innerHook)).get("/inner", () => "inner");
    const outer = new H3()
      .use(onError(outerHook))
      .use(inner.handler)
      .get("/outer", () => "outer");
    const entry = defineHandler(outer.handler);

    expect(await (await entry.fetch("/inner")).text()).toBe("inner");
    expect(innerHook).not.toHaveBeenCalled();
    expect(outerHook).not.toHaveBeenCalled();

    const outerRes = await entry.fetch("/outer");
    expect(outerRes.status).toBe(200);
    expect(await outerRes.text()).toBe("outer");
    expect(innerHook).not.toHaveBeenCalled();
    expect(outerHook).not.toHaveBeenCalled();

    const missingRes = await entry.fetch("/missing");
    expect(missingRes.status).toBe(404);
    expect(innerHook).not.toHaveBeenCalled();
    expect(outerHook).toHaveBeenCalledTimes(1);
    expect(outerHook.mock.calls[0]![0]!.status).toBe(404);
  });

  it("delivers root 404 to onError after concurrent nested dispatches finish out of order", async () => {
    const aHook = vi.fn();
    const bHook = vi.fn();
    const a = new H3().use(onError(aHook)).use(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const b = new H3().use(onError(bHook)).use(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    t.app.use(onError((err) => new Response("root 404", { status: err.status })));
    t.app.use(async (event, next) => {
      await Promise.all([a.handler(event), b.handler(event)]);
      return next();
    });

    const res = await t.fetch("/missing");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("root 404");
    expect(aHook).not.toHaveBeenCalled();
    expect(bHook).not.toHaveBeenCalled();
    expect(t.hooks.onError).not.toHaveBeenCalled();
  });
});
