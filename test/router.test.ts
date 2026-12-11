import { beforeEach } from "vitest";
import { getRouterParams, getRouterParam, removeRoute, H3 } from "../src/index.ts";
import { describeMatrix } from "./_setup.ts";

describeMatrix("router", (t, { it, expect, describe }) => {
  beforeEach(() => {
    t.app
      .get("/", () => "Hello")
      .get("/many/routes", () => "many routes")
      .post("/many/routes", () => "many routes")
      .get("/test", () => "Test (GET)")
      .post("/test", () => "Test (POST)");
  });

  it("Handle route", async () => {
    const res = await t.fetch("/");
    expect(await res.text()).toEqual("Hello");
  });

  it("Multiple Routers", async () => {
    const secondRouter = new H3().get("/router2", () => "router2");

    t.app.use(secondRouter.handler);

    const res1 = await t.fetch("/");
    expect(await res1.text()).toEqual("Hello");

    const res2 = await t.fetch("/router2");
    expect(await res2.text()).toEqual("router2");
  });

  it("Handle different methods", async () => {
    const res1 = await t.fetch("/test");
    expect(await res1.text()).toEqual("Test (GET)");
    const res2 = await t.fetch("/test", { method: "POST" });
    expect(await res2.text()).toEqual("Test (POST)");
  });

  it("Handle query method", async () => {
    t.app.get("/query", () => "Test (GET)").query("/query", () => "Test (QUERY)");

    const getRes = await t.fetch("/query");
    expect(await getRes.text()).toEqual("Test (GET)");

    const queryRes = await t.fetch("/query", { method: "QUERY" });
    expect(await queryRes.text()).toEqual("Test (QUERY)");
  });

  it("Handle url with query parameters", async () => {
    const res = await t.fetch("/test?title=test");
    expect(res.status).toEqual(200);
  });

  it('Handle url with query parameters, include "?" in url path', async () => {
    const res = await t.fetch("/test/?/a?title=test&returnTo=/path?foo=bar");
    expect(res.status).toEqual(200);
  });

  it("Handle many methods (get)", async () => {
    const res = await t.fetch("/many/routes");
    expect(res.status).toEqual(200);
  });

  it("Handle many methods (post)", async () => {
    const res = await t.fetch("/many/routes", { method: "POST" });
    expect(res.status).toEqual(200);
  });

  it("Not matching route", async () => {
    const res = await t.fetch("/404");
    expect(res.status).toEqual(404);
  });

  it("Handle shadowed route", async () => {
    t.app.post("/test/123", (event) => `[${event.req.method}] ${event.path}`);

    t.app.get("/test/**", (event) => `[${event.req.method}] ${event.path}`);

    // Loop to validate cached behavior
    for (let i = 0; i < 5; i++) {
      const postRed = await t.fetch("/test/123", { method: "POST" });
      expect(postRed.status).toEqual(200);
      expect(await postRed.text()).toEqual("[POST] /test/123");

      const getRes = await t.fetch("/test/123");
      expect(getRes.status).toEqual(200);
      expect(await getRes.text()).toEqual("[GET] /test/123");
    }
  });

  describe("router (preemptive)", () => {
    let router: H3;

    beforeEach(() => {
      router = new H3()
        .get("/preemptive/test", () => "Test")
        .get("/preemptive/undefined", () => undefined);
      t.app.all("/**", router.handler);
    });

    it("Handle /test", async () => {
      const res = await t.fetch("/preemptive/test");
      expect(await res.text()).toEqual("Test");
    });

    it("Handle /404", async () => {
      const res = await t.fetch("/preemptive/404");
      expect(await res.json()).toMatchObject({
        status: 404,
        message: expect.stringMatching(
          /Cannot find any route matching \[GET\] http:\/\/localhost[:\d]*\/preemptive\/404/,
        ),
      });
    });

    it("Not matching route method", async () => {
      const res = await t.fetch("/preemptive/404", { method: "HEAD" });
      expect(res.status).toEqual(404);
    });

    it("Handle /undefined", async () => {
      const res = await t.fetch("/preemptive/undefined");
      expect(await res.text()).toEqual("");
    });
  });

  describe("getRouterParams", () => {
    describe("with router", () => {
      it("can return router params", async () => {
        const router = new H3().get("/test/params/:name", (event) => {
          expect(getRouterParams(event)).toMatchObject({ name: "string" });
          return "200";
        });
        t.app.use(router.handler);
        const result = await t.fetch("/test/params/string");

        expect(await result.text()).toBe("200");
      });

      it("can decode router params", async () => {
        const router = new H3().get("/test/params/:name", (event) => {
          expect(getRouterParams(event, { decode: true })).toMatchObject({
            name: "string with space",
          });
          return "200";
        });
        t.app.use(router.handler);
        const result = await t.fetch("/test/params/string with space");

        expect(await result.text()).toBe("200");
      });

      it("decode does not reintroduce path separators or traversal", async () => {
        // `decode:true` must not be able to turn an encoded path separator
        // (`%2f`/`%5c`) that route matching and pathname-based middleware only
        // ever saw as one opaque, still-encoded segment into a raw `/` or `\`
        // (and thus `..`-based traversal) — a path desync / smuggling vector.
        t.app.get("/files/:id", (event) => {
          return getRouterParams(event, { decode: true }).id;
        });

        const encodedSlash = await (await t.fetch("/files/%2F")).text();
        expect(encodedSlash).not.toContain("/");

        const encodedBackslash = await (await t.fetch("/files/%5C")).text();
        expect(encodedBackslash).not.toContain("\\");

        const encodedTraversal = await (await t.fetch("/files/%2E%2E%2Fetc")).text();
        expect(encodedTraversal).not.toContain("/");
        expect(encodedTraversal).not.toContain("../");

        // Double-encoded separator must not decode down to a raw `/` either.
        const doubleEncodedSlash = await (await t.fetch("/files/%252F")).text();
        expect(doubleEncodedSlash).not.toContain("/");

        // Legitimate decoding of other characters is preserved.
        const spaced = await (await t.fetch("/files/a%20b")).text();
        expect(spaced).toBe("a b");
        const nonAscii = await (await t.fetch("/files/caf%C3%A9")).text();
        expect(nonAscii).toBe("café");
      });

      it("decodes exactly one level (documented in docs/2.utils/4.security.md)", async () => {
        // `decode:true` is one `decodeURIComponent` pass, not a full
        // normalization: `%25XX` yields the literal text `%XX`, so the result
        // can still contain escapes and must not be decoded again.
        t.app.get("/files/**:rest", (event) => {
          return getRouterParams(event, { decode: true }).rest;
        });

        expect(await (await t.fetch("/files/%252e%252e/x")).text()).toBe("%2e%2e/x");
        expect(await (await t.fetch("/files/%2500")).text()).toBe("%00");
        // Separators stay encoded at every `%25`-nesting depth.
        expect(await (await t.fetch("/files/a%252fb")).text()).toBe("a%252fb");
      });
    });

    describe("without router", () => {
      it("can return an empty object if router is not used", async () => {
        t.app.get("/**", (event) => {
          expect(getRouterParams(event)).toMatchObject({});
          return "200";
        });
        const result = await t.fetch("/test/empty/params");

        expect(await result.text()).toBe("200");
      });
    });
  });

  describe("getRouterParam", () => {
    describe("with router", () => {
      it("can return a value of router params corresponding to the given name", async () => {
        const router = new H3().get("/test/params/:name", (event) => {
          expect(getRouterParam(event, "name")).toEqual("string");
          return "200";
        });
        t.app.use(router.handler);
        const result = await t.fetch("/test/params/string");

        expect(await result.text()).toBe("200");
      });

      it("can decode a value of router params corresponding to the given name", async () => {
        const router = new H3().get("/test/params/:name", (event) => {
          expect(getRouterParam(event, "name", { decode: true })).toEqual("string with space");
          return "200";
        });
        t.app.use(router.handler);
        const result = await t.fetch("/test/params/string with space");

        expect(await result.text()).toBe("200");
      });
    });

    describe("without router", () => {
      it("can return `undefined` for any keys", async () => {
        t.app.get("/**", (request) => {
          expect(getRouterParam(request, "name")).toEqual(undefined);
          return "200";
        });
        const result = await t.fetch("/test/empty/params");

        expect(await result.text()).toBe("200");
      });
    });
  });

  describe("evet.context.matchedRoute", () => {
    describe("with router", () => {
      it("can return the matched path", async () => {
        const router = new H3().get("/test/:template", (event) => {
          expect(event.context.matchedRoute).toMatchObject({
            method: "GET",
            route: "/test/:template",
            handler: expect.any(Function),
          });
          return "200";
        });
        t.app.use(router.handler);
        const result = await t.fetch("/test/path");

        expect(await result.text()).toBe("200");
      });
    });

    describe("without router", () => {
      it("middleware can access matched route", async () => {
        t.app.get("/**", (event) => {
          expect(event.context.matchedRoute).toMatchObject({ route: "/**" });
          return "200";
        });
        const result = await t.fetch("/test/path");

        expect(await result.text()).toBe("200");
      });
    });
  });

  describe("removeRoute", () => {
    it("removes a registered route", async () => {
      t.app.get("/removable", () => "exists");

      const res1 = await t.fetch("/removable");
      expect(res1.status).toBe(200);
      expect(await res1.text()).toBe("exists");

      removeRoute(t.app, "GET", "/removable");

      const res2 = await t.fetch("/removable");
      expect(res2.status).toBe(404);
    });

    it("removes only the specified method", async () => {
      t.app.get("/multi", () => "get");
      t.app.post("/multi", () => "post");

      removeRoute(t.app, "GET", "/multi");

      const getRes = await t.fetch("/multi");
      expect(getRes.status).toBe(404);

      const postRes = await t.fetch("/multi", { method: "POST" });
      expect(postRes.status).toBe(200);
      expect(await postRes.text()).toBe("post");
    });

    it("empty method removes only methodless route, not all methods", async () => {
      t.app.get("/path", () => "get");
      t.app.post("/path", () => "post");

      removeRoute(t.app, "", "/path");

      const getRes = await t.fetch("/path");
      expect(getRes.status).toBe(200);
      expect(await getRes.text()).toBe("get");

      const postRes = await t.fetch("/path", { method: "POST" });
      expect(postRes.status).toBe(200);
      expect(await postRes.text()).toBe("post");
    });

    // Regression: rou3 keeps every registration reaching the same node in a single
    // `node.methods[METHOD]` array and its `removeRoute()` deletes the whole array,
    // so removing one dynamic pattern silently unregistered its siblings.
    it("keeps sibling routes sharing the same param node", async () => {
      t.app.get("/users/:id", () => "id");
      t.app.get("/users/:name", (event) => `name:${event.context.params!.name}`);

      removeRoute(t.app, "GET", "/users/:id");

      const sibling = await t.fetch("/users/123");
      expect(sibling.status).toBe(200);
      expect(await sibling.text()).toBe("name:123");
    });

    it("keeps a static route an optional pattern also registers", async () => {
      t.app.get("/opt", () => "static");
      t.app.get("/opt/:id?", () => "optional");

      removeRoute(t.app, "GET", "/opt/:id?");

      const optional = await t.fetch("/opt/123");
      expect(optional.status).toBe(404);

      const staticRes = await t.fetch("/opt");
      expect(staticRes.status).toBe(200);
      expect(await staticRes.text()).toBe("static");
    });

    // Regression: only the first matching `~routes` entry was spliced, so a route
    // registered twice left a stale entry behind that `mount()` re-registered.
    it("does not resurrect a removed route when the app is mounted", async () => {
      const sub = new H3();
      sub.get("/dup", () => "first");
      sub.get("/dup", () => "second");

      removeRoute(sub, "GET", "/dup");
      t.app.mount("/api", sub);

      const res = await t.fetch("/api/dup");
      expect(res.status).toBe(404);
    });

    // Regression: an empty method spliced an arbitrary `~routes` entry while rou3
    // kept the route, so `mount()` dropped a still-routable handler.
    it("empty method keeps other methods listed for mounting", async () => {
      const sub = new H3();
      sub.get("/keep", () => "get");
      sub.all("/keep", () => "all");

      removeRoute(sub, "", "/keep");
      t.app.mount("/api", sub);

      const res = await t.fetch("/api/keep");
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("get");

      const other = await t.fetch("/api/keep", { method: "PUT" });
      expect(other.status).toBe(404);
    });
  });

  describe("compiled route matching", () => {
    it("matches a route added after the first request", async () => {
      const before = await t.fetch("/late");
      expect(before.status).toBe(404);

      t.app.get("/late", () => "late");

      const after = await t.fetch("/late");
      expect(after.status).toBe(200);
      expect(await after.text()).toBe("late");
    });

    it("picks up a more specific route added after the first request", async () => {
      t.app.get("/dyn/:id", (event) => `id:${event.context.params!.id}`);

      const first = await t.fetch("/dyn/static");
      expect(await first.text()).toBe("id:static");

      t.app.get("/dyn/static", () => "static");

      const second = await t.fetch("/dyn/static");
      expect(await second.text()).toBe("static");
    });

    it("keeps HEAD fallback to the GET route", async () => {
      const res = await t.fetch("/test", { method: "HEAD" });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("");
    });

    it("matches, invalidates and falls back to GET for HEAD with compiledRouter enabled", async () => {
      const app = new H3({ compiledRouter: true });
      app.get("/users/:id", (event) => `id:${event.context.params!.id}`);
      for (let i = 0; i < 200 && !(app as any)["~compileRouter"]; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect((app as any)["~compileRouter"]).toBeTypeOf("function");

      const res = await app.fetch(new Request("http://localhost/users/42"));
      expect(await res.text()).toBe("id:42");

      app.get("/late", () => "late");
      const late = await app.fetch(new Request("http://localhost/late"));
      expect(await late.text()).toBe("late");

      const head = await app.fetch(new Request("http://localhost/users/42", { method: "HEAD" }));
      expect(head.status).toBe(200);
      expect(await head.text()).toBe("");
    });

    it("returns undefined for missing params with compiled matching", async () => {
      const app = new H3({ compiledRouter: true });
      let toStringParam: unknown;
      let idParam: unknown;
      app.get("/users/:id", (event) => {
        toStringParam = getRouterParam(event, "toString");
        idParam = getRouterParam(event, "id");
        return "ok";
      });
      for (let i = 0; i < 200 && !(app as any)["~compileRouter"]; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }

      await app.fetch(new Request("http://localhost/users/42"));
      expect(toStringParam).toBeUndefined();
      expect(idParam).toBe("42");
    });

    it("falls back to the tree matcher when compiling throws", async () => {
      const app = new H3({ compiledRouter: true });
      app.get("/users/:id", (event) => `id:${event.context.params!.id}`);
      for (let i = 0; i < 200 && !(app as any)["~compileRouter"]; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      (app as any)["~compileRouter"] = () => {
        throw new Error("eval blocked");
      };

      const res = await app.fetch(new Request("http://localhost/users/7"));
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("id:7");
      expect((app as any)["~compiledFailed"]).toBe(true);
    });
  });

  describe("encoded route registration", () => {
    // Regression: `event.url.pathname` is canonicalized before routing (needless
    // escapes like `%40` decoded to `@`, see src/event.ts / src/utils/internal/path.ts),
    // but a route string passed to `on()`/`get()`/etc. was normalized with
    // `new URL(route, "http://_").pathname` only — never canonicalized. A route
    // registered in its escaped wire form (`/%40handle`) therefore matched
    // neither the encoded request (canonicalized to `/@handle` before matching)
    // nor the literal decoded request (`/@handle`, which never equals the raw
    // `/%40handle` registration string) — the route was unreachable either way.
    it("registering a needlessly-escaped route makes it reachable via both its encoded and decoded form", async () => {
      t.app.get("/%40handle", () => "handle");
      t.app.get("/**", () => "fallback");

      const encoded = await t.fetch("/%40handle");
      expect(await encoded.text()).toBe("handle");

      const decoded = await t.fetch("/@handle");
      expect(await decoded.text()).toBe("handle");
    });

    it("removeRoute canonicalizes the route it looks up, matching a route registered in its escaped form", async () => {
      t.app.get("/%40removable", () => "handle");

      const before = await t.fetch("/@removable");
      expect(before.status).toBe(200);

      removeRoute(t.app, "GET", "/@removable");

      const after = await t.fetch("/@removable");
      expect(after.status).toBe(404);
    });
  });

  describe("HEAD fallback", () => {
    it("HEAD falls back to GET route with empty body", async () => {
      t.app.get("/head-fallback", () => ({ hello: "world" }));
      const res = await t.fetch("/head-fallback", { method: "HEAD" });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/application\/json/);
      expect(await res.text()).toBe("");
    });

    it("explicit HEAD route takes precedence over GET fallback", async () => {
      t.app.get("/head-precedence", () => "get");
      t.app.head("/head-precedence", (event) => {
        event.res.headers.set("x-handler", "head");
        return null;
      });
      const res = await t.fetch("/head-precedence", { method: "HEAD" });
      expect(res.status).toBe(200);
      expect(res.headers.get("x-handler")).toBe("head");
      expect(await res.text()).toBe("");
    });

    it("HEAD to a path with no GET route still 404s", async () => {
      const res = await t.fetch("/head-missing", { method: "HEAD" });
      expect(res.status).toBe(404);
    });

    it("HEAD to a handler returning a raw Response strips body", async () => {
      t.app.get(
        "/head-raw",
        () =>
          new Response("body content", {
            status: 200,
            headers: { "x-custom": "value" },
          }),
      );
      const res = await t.fetch("/head-raw", { method: "HEAD" });
      expect(res.status).toBe(200);
      expect(res.headers.get("x-custom")).toBe("value");
      expect(await res.text()).toBe("");
    });

    it("HEAD matching an all() route still works", async () => {
      t.app.all("/head-all", () => "all");
      const res = await t.fetch("/head-all", { method: "HEAD" });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("");
    });

    it("preserves a content-length header set by the GET handler", async () => {
      t.app.get("/head-cl", (event) => {
        event.res.headers.set("content-length", "13");
        return { hello: "world" };
      });
      const res = await t.fetch("/head-cl", { method: "HEAD" });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-length")).toBe("13");
      expect(await res.text()).toBe("");
    });

    it("preserves content-length on a raw Response for HEAD", async () => {
      t.app.get(
        "/head-raw-cl",
        () =>
          new Response("hello world!!", {
            status: 200,
            headers: { "content-length": "13" },
          }),
      );
      const res = await t.fetch("/head-raw-cl", { method: "HEAD" });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-length")).toBe("13");
      expect(await res.text()).toBe("");
    });

    it("route-level middleware on the GET route runs for fallback HEAD", async () => {
      let ran = false;
      t.app.get("/head-mw", () => "get", {
        middleware: [
          (_event, next) => {
            ran = true;
            return next();
          },
        ],
      });
      const res = await t.fetch("/head-mw", { method: "HEAD" });
      expect(res.status).toBe(200);
      expect(ran).toBe(true);
      expect(await res.text()).toBe("");
    });
  });
});
