import { beforeEach } from "vitest";
import { describeMatrix } from "./_setup.ts";
import { H3 } from "../src/h3.ts";
import { HTTPError } from "../src/error.ts";
import { defineHandler } from "../src/handler.ts";
import { Hono } from "hono";
import { toMiddleware } from "../src/middleware.ts";
import { onDispose, onError, onResponse } from "../src/index.ts";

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
  it("catches unmatched route 404 (#1689)", async () => {
    t.app.use(onError((error) => new Response(`caught ${error.status}`, { status: 418 })));
    t.app.get("/ok", () => "ok");

    const res = await t.fetch("/missing");
    expect(res.status).toBe(418);
    expect(await res.text()).toBe("caught 404");
    expect((await t.fetch("/ok")).status).toBe(200);
  });

  it("keeps the default 404 when the hook returns nothing", async () => {
    t.app.use(onError(() => {}));

    const res = await t.fetch("/missing");
    expect(res.status).toBe(404);
    expect((await res.json()).message).toMatch(
      /^Cannot find any route matching \[GET\] .*\/missing$/,
    );
  });

  it("nested app with onError still falls through to the parent app", async () => {
    const inner = new H3()
      .use(onError(() => new Response("inner caught", { status: 418 })))
      .get("/inner", () => "inner");
    t.app.use(toMiddleware(inner));
    t.app.use(onError(() => new Response("outer caught", { status: 418 })));
    t.app.get("/outer", () => "outer");

    expect(await (await t.fetch("/inner")).text()).toBe("inner");
    expect(await (await t.fetch("/outer")).text()).toBe("outer");
    expect(await (await t.fetch("/missing")).text()).toBe("outer caught");
  });
});

describeMatrix("onResponse middleware", (t, { it, expect }) => {
  it("runs when a handler throws HTTPError or plain Error (#1762)", async () => {
    const seen: string[] = [];
    const app = new H3({ silent: true });
    app.use(
      onResponse((response, event) => {
        seen.push(`${event.url.pathname} ${response.status}`);
      }),
    );
    app.get("/ok", () => "ok");
    app.get("/denied", () => {
      throw new HTTPError({ status: 401 });
    });
    app.get("/boom", () => {
      throw new Error("boom");
    });

    expect((await app.request("/ok")).status).toBe(200);
    expect((await app.request("/denied")).status).toBe(401);
    expect((await app.request("/boom")).status).toBe(500);
    expect((await app.request("/missing")).status).toBe(404);
    expect(seen).toEqual(["/ok 200", "/denied 401", "/boom 500", "/missing 404"]);
  });

  it("can replace an error response and preserves single invocation of app hooks (#1762)", async () => {
    const seen: number[] = [];
    t.app.use(
      onResponse((response) => {
        seen.push(response.status);
        if (response.status === 401) {
          return new Response("custom-401", { status: 401 });
        }
      }),
    );
    t.app.get("/denied", () => {
      throw new HTTPError({ status: 401 });
    });

    const res = await t.fetch("/denied");
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("custom-401");
    expect(seen).toEqual([401]);
    expect(t.hooks.onError).toHaveBeenCalledTimes(1);
    expect(t.hooks.onResponse).toHaveBeenCalledTimes(1);
  });

  it("composes with inner onError middleware for both handled and rethrown errors (#1762)", async () => {
    const order: string[] = [];
    const app = new H3({ silent: true });
    app.use(
      onResponse((response) => {
        order.push(`onResponse:${response.status}`);
      }),
    );
    app.use(
      onError((error) => {
        order.push(`onError:${error.status}`);
        if (error.status === 403) {
          return new Response("handled", { status: 418 });
        }
      }),
    );
    app.get("/handled", () => {
      throw new HTTPError({ status: 403 });
    });
    app.get("/passthrough", () => {
      throw new HTTPError({ status: 401 });
    });

    expect((await app.request("/handled")).status).toBe(418);
    expect((await app.request("/passthrough")).status).toBe(401);
    expect(order).toEqual(["onError:403", "onResponse:418", "onError:401", "onResponse:401"]);
  });

  it("preserves outer onError middleware registered before onResponse (#1762)", async () => {
    const order: string[] = [];
    const app = new H3({ silent: true });
    app.use(
      onError((error) => {
        order.push(`outerOnError:${error.status}`);
        if (error.status === 401) {
          return new Response("handled", { status: 418 });
        }
      }),
    );
    app.use(
      onResponse((response) => {
        order.push(`innerOnResponse:${response.status}`);
      }),
    );
    app.get("/denied", () => {
      throw new HTTPError({ status: 401 });
    });
    app.get("/passthrough", () => {
      throw new HTTPError({ status: 403 });
    });

    const handledRes = await app.request("/denied");
    expect(handledRes.status).toBe(418);
    expect(await handledRes.text()).toBe("handled");

    const passRes = await app.request("/passthrough");
    expect(passRes.status).toBe(403);

    const missingRes = await app.request("/missing");
    expect(missingRes.status).toBe(404);

    expect(order).toEqual([
      "outerOnError:401",
      "innerOnResponse:418",
      "outerOnError:403",
      "innerOnResponse:403",
      "outerOnError:404",
      "innerOnResponse:404",
    ]);
  });

  it("preserves inner-to-outer onResponse order across an intervening onError (#1762)", async () => {
    const order: string[] = [];
    const app = new H3({ silent: true });
    app.use(
      onResponse((response) => {
        order.push(`outerOnResponse:${response.status}`);
      }),
    );
    app.use(
      onError(() => {
        order.push("midOnError");
        return new Response("recovered", { status: 418 });
      }),
    );
    app.use(
      onResponse((response) => {
        order.push(`innerOnResponse:${response.status}`);
      }),
    );
    app.get("/boom", () => {
      throw new HTTPError({ status: 401 });
    });

    const res = await app.request("/boom");
    expect(res.status).toBe(418);
    expect(order).toEqual(["midOnError", "innerOnResponse:418", "outerOnResponse:418"]);
  });

  it("runs onDispose after middleware onResponse and global onResponse on thrown errors (#1762)", async () => {
    const calls: string[] = [];
    t.hooks.onResponse.mockImplementation(() => {
      calls.push("app:onResponse");
    });
    t.app.use(
      onResponse(() => {
        calls.push("mw:onResponse");
      }),
    );
    t.app.get("/denied", (event) => {
      onDispose(event, () => {
        calls.push("dispose");
      });
      throw new HTTPError({ status: 401 });
    });

    const res = await t.fetch("/denied");
    expect(res.status).toBe(401);
    await res.text();
    const start = Date.now();
    while (!calls.includes("dispose") && Date.now() - start < 1000) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(calls).toEqual(["mw:onResponse", "app:onResponse", "dispose"]);
  });
});
