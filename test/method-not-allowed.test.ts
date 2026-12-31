import {
  H3,
  H3Core,
  HTTPError,
  handleCors,
  methodNotAllowed,
  onError,
  removeRoute,
  type HTTPMethod,
} from "../src/index.ts";
import { kNotFound } from "../src/response.ts";
import { describeMatrix } from "./_setup.ts";

describeMatrix("methodNotAllowed", (t, { it, expect, describe }) => {
  it("keeps 404 default when middleware is not registered", async () => {
    t.app.get("/users/:id", () => "user");

    const res = await t.fetch("/users/1", { method: "POST" });
    expect(res.status).toBe(404);
    expect(res.headers.get("allow")).toBeNull();
  });

  it("returns 405 with Allow header on method miss and 404 on absent paths", async () => {
    t.app.use(methodNotAllowed());
    t.app.get("/users", () => "list");
    t.app.post("/users", () => "created");
    t.app.delete("/users", () => "deleted");
    t.app.put("/other", () => "other");

    const okRes = await t.fetch("/users");
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe("list");

    const missMethod = await t.fetch("/users", { method: "PUT" });
    expect(missMethod.status).toBe(405);
    expect(missMethod.statusText).toBe("Method Not Allowed");
    expect(missMethod.headers.get("allow")).toBe("GET, HEAD, POST, DELETE");
    expect(await missMethod.json()).toMatchObject({
      status: 405,
      statusText: "Method Not Allowed",
      message: "Method [PUT] is not allowed for /users",
    });

    const missPath = await t.fetch("/nonexistent", { method: "PUT" });
    expect(missPath.status).toBe(404);
    expect(missPath.headers.get("allow")).toBeNull();
  });

  describe("HEAD and all() semantics", () => {
    it("preserves HEAD-to-GET fallback and includes HEAD in Allow", async () => {
      t.app.use(methodNotAllowed());
      t.app.get("/items", () => "items");

      const headRes = await t.fetch("/items", { method: "HEAD" });
      expect(headRes.status).toBe(200);
      expect(await headRes.text()).toBe("");

      const postRes = await t.fetch("/items", { method: "POST" });
      expect(postRes.status).toBe(405);
      expect(postRes.headers.get("allow")).toBe("GET, HEAD");
    });

    it("handles explicit HEAD route without implying GET", async () => {
      t.app.use(methodNotAllowed());
      t.app.head("/ping", () => "");

      const headRes = await t.fetch("/ping", { method: "HEAD" });
      expect(headRes.status).toBe(200);

      const getRes = await t.fetch("/ping", { method: "GET" });
      expect(getRes.status).toBe(405);
      expect(getRes.headers.get("allow")).toBe("HEAD");
    });

    it("deduplicates HEAD when both GET and HEAD are registered", async () => {
      t.app.use(methodNotAllowed());
      t.app.get("/both", () => "get");
      t.app.head("/both", () => "");

      const res = await t.fetch("/both", { method: "DELETE" });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD");
    });

    it("returns 405 with empty body for HEAD when only POST is registered", async () => {
      t.app.use(methodNotAllowed());
      t.app.post("/submit", () => "ok");

      const res = await t.fetch("/submit", { method: "HEAD" });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
      expect(await res.text()).toBe("");
    });

    it("does not return 405 for routes registered with app.all()", async () => {
      t.app.use(methodNotAllowed());
      t.app.all("/any", (event) => event.req.method);

      const res = await t.fetch("/any", { method: "PATCH" });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("PATCH");
    });
  });

  describe("dynamic, regex, wildcard, and overlapping patterns", () => {
    it("matches dynamic :param routes and trailing slashes", async () => {
      t.app.use(methodNotAllowed());
      t.app.get("/users/:id", (event) => event.context.params?.id);
      t.app.patch("/users/:id", () => "patched");

      const res = await t.fetch("/users/42", { method: "DELETE" });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD, PATCH");

      const slashRes = await t.fetch("/users/42/", { method: "DELETE" });
      expect(slashRes.status).toBe(405);
      expect(slashRes.headers.get("allow")).toBe("GET, HEAD, PATCH");
    });

    it("respects regex param constraints per method", async () => {
      t.app.use(methodNotAllowed());
      t.app.get(String.raw`/items/:id(\d+)`, () => "numeric");
      t.app.post("/items/:slug([a-z]+)", () => "alpha");

      const numMiss = await t.fetch("/items/123", { method: "DELETE" });
      expect(numMiss.status).toBe(405);
      expect(numMiss.headers.get("allow")).toBe("GET, HEAD");

      const alphaMiss = await t.fetch("/items/abc", { method: "DELETE" });
      expect(alphaMiss.status).toBe(405);
      expect(alphaMiss.headers.get("allow")).toBe("POST");

      const neither = await t.fetch("/items/---", { method: "DELETE" });
      expect(neither.status).toBe(404);
    });

    it("combines allowed methods across overlapping static and dynamic routes", async () => {
      t.app.use(methodNotAllowed());
      t.app.get("/users/me", () => "me");
      t.app.post("/users/:id", () => "post");

      const meMiss = await t.fetch("/users/me", { method: "DELETE" });
      expect(meMiss.status).toBe(405);
      expect(meMiss.headers.get("allow")).toBe("GET, HEAD, POST");

      const otherMiss = await t.fetch("/users/42", { method: "DELETE" });
      expect(otherMiss.status).toBe(405);
      expect(otherMiss.headers.get("allow")).toBe("POST");
    });

    it("matches wildcard routes", async () => {
      t.app.use(methodNotAllowed());
      t.app.get("/files/**", () => "file");

      const res = await t.fetch("/files/a/b/c.txt", { method: "POST" });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD");
    });
  });

  describe("handler-generated 404s and middleware compatibility", () => {
    it("preserves handler-thrown HTTPError 404", async () => {
      t.app.use(methodNotAllowed());
      t.app.get("/users/:id", () => {
        throw HTTPError.status(404, "User not found");
      });
      t.app.post("/users/:id", () => "updated");

      const res = await t.fetch("/users/999", { method: "GET" });
      expect(res.status).toBe(404);
      expect(res.headers.get("allow")).toBeNull();
    });

    it("preserves handler-returned Response 404 and kNotFound", async () => {
      t.app.use(methodNotAllowed());
      t.app.get("/res-404", () => new Response("nope", { status: 404 }));
      t.app.post("/res-404", () => "ok");
      t.app.get("/sym-404", () => kNotFound);
      t.app.post("/sym-404", () => "ok");

      const res1 = await t.fetch("/res-404");
      expect(res1.status).toBe(404);
      expect(await res1.text()).toBe("nope");

      const res2 = await t.fetch("/sym-404");
      expect(res2.status).toBe(404);
    });

    it("preserves early middleware responses and CORS preflight", async () => {
      t.app.use((event) => {
        const corsRes = handleCors(event, { origin: "*", methods: "*" });
        if (corsRes !== false) {
          return corsRes;
        }
      });
      t.app.use(methodNotAllowed());
      t.app.get("/data", () => "ok");

      // CORS preflight stays 204
      const preflight = await t.fetch("/data", {
        method: "OPTIONS",
        headers: {
          origin: "https://example.com",
          "access-control-request-method": "GET",
        },
      });
      expect(preflight.status).toBe(204);

      // Regular method miss gets 405 with staged CORS errHeaders intact
      const miss = await t.fetch("/data", {
        method: "DELETE",
        headers: { origin: "https://example.com" },
      });
      expect(miss.status).toBe(405);
      expect(miss.headers.get("allow")).toBe("GET, HEAD");
      expect(miss.headers.get("access-control-allow-origin")).toBe("*");
    });

    it("does not synthesize automatic OPTIONS responses", async () => {
      t.app.use(methodNotAllowed());
      t.app.get("/plain", () => "ok");

      const res = await t.fetch("/plain", { method: "OPTIONS" });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD");
    });

    it("works with async downstream middleware", async () => {
      t.app.use(methodNotAllowed());
      t.app.use(async (_event, next) => {
        await Promise.resolve();
        return next();
      });
      t.app.get("/async", async () => "ok");

      const okRes = await t.fetch("/async");
      expect(okRes.status).toBe(200);
      expect(await okRes.text()).toBe("ok");

      const missRes = await t.fetch("/async", { method: "POST" });
      expect(missRes.status).toBe(405);
      expect(missRes.headers.get("allow")).toBe("GET, HEAD");
    });

    it("integrates with onError() middleware registered before it", async () => {
      const seen: number[] = [];
      t.app.use(
        onError((err) => {
          seen.push(err.status);
          if (err.status === 405) {
            return new Response(`custom:${err.headers?.get("allow")}`, {
              status: 405,
              headers: err.headers,
            });
          }
        }),
      );
      t.app.use(methodNotAllowed());
      t.app.get("/err", () => "ok");

      const res = await t.fetch("/err", { method: "PUT" });
      expect(seen).toEqual([405]);
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD");
      expect(await res.text()).toBe("custom:GET, HEAD");
    });
  });

  describe("custom handler and route scoping", () => {
    it("supports custom sync and async handlers", async () => {
      t.app.use(
        "/sync/**",
        methodNotAllowed(
          (_event, allowed) =>
            new Response(`allowed:${allowed.join(",")}`, {
              status: 405,
              headers: { Allow: allowed.join(", ") },
            }),
        ),
      );
      t.app.use(
        "/async/**",
        methodNotAllowed(async (_event, allowed) => {
          await Promise.resolve();
          return new Response(`async:${allowed.join(",")}`, {
            status: 405,
            headers: { Allow: allowed.join(", ") },
          });
        }),
      );
      t.app.get("/sync/x", () => "ok");
      t.app.post("/async/x", () => "ok");
      t.app.get("/other", () => "ok");

      const syncRes = await t.fetch("/sync/x", { method: "DELETE" });
      expect(syncRes.status).toBe(405);
      expect(await syncRes.text()).toBe("allowed:GET,HEAD");

      const asyncRes = await t.fetch("/async/x", { method: "DELETE" });
      expect(asyncRes.status).toBe(405);
      expect(await asyncRes.text()).toBe("async:POST");

      // Outside scoped prefixes, default 404 still applies
      const otherRes = await t.fetch("/other", { method: "DELETE" });
      expect(otherRes.status).toBe(404);
    });

    it("falls back to default 405 when handler returns undefined (sync or async)", async () => {
      const seen: string[][] = [];
      t.app.use(
        "/sync/**",
        methodNotAllowed((_event, allowed) => {
          seen.push(allowed);
        }),
      );
      t.app.use(
        "/async/**",
        methodNotAllowed(async (_event, allowed) => {
          await Promise.resolve();
          seen.push(allowed);
        }),
      );
      t.app.get("/sync/a", () => "ok");
      t.app.post("/async/a", () => "ok");

      const r1 = await t.fetch("/sync/a", { method: "DELETE" });
      expect(r1.status).toBe(405);
      expect(r1.headers.get("allow")).toBe("GET, HEAD");

      const r2 = await t.fetch("/async/a", { method: "DELETE" });
      expect(r2.status).toBe(405);
      expect(r2.headers.get("allow")).toBe("POST");

      expect(seen).toEqual([["GET", "HEAD"], ["POST"]]);
    });

    it("falls back to 404 when handler explicitly returns kNotFound", async () => {
      t.app.use(methodNotAllowed(() => kNotFound));
      t.app.get("/hidden", () => "ok");

      const res = await t.fetch("/hidden", { method: "POST" });
      expect(res.status).toBe(404);
    });
  });

  describe("mounts, route mutations, and custom methods", () => {
    it("covers H3-to-H3 mounts and leaves opaque fetch mounts untouched", async () => {
      t.app.use(methodNotAllowed());

      const api = new H3().get("/users/:id", () => "user").put("/users/:id", () => "updated");
      t.app.mount("/api", api);

      t.app.mount("/ext", () => new Response("from-ext", { status: 404 }));

      const apiMiss = await t.fetch("/api/users/1", { method: "DELETE" });
      expect(apiMiss.status).toBe(405);
      expect(apiMiss.headers.get("allow")).toBe("GET, HEAD, PUT");

      const extRes = await t.fetch("/ext/anything", { method: "DELETE" });
      expect(extRes.status).toBe(404);
      expect(await extRes.text()).toBe("from-ext");
    });

    it("does not interfere with nested app.use(subApp.handler) fallback", async () => {
      const subApp = new H3();
      subApp.use(methodNotAllowed());
      subApp.get("/shared", () => "from-sub");

      t.app.use(subApp.handler);
      t.app.post("/shared", () => "from-parent");

      const getRes = await t.fetch("/shared", { method: "GET" });
      expect(getRes.status).toBe(200);
      expect(await getRes.text()).toBe("from-sub");

      const postRes = await t.fetch("/shared", { method: "POST" });
      expect(postRes.status).toBe(200);
      expect(await postRes.text()).toBe("from-parent");
    });

    it("reflects removeRoute() and routes added after prior misses", async () => {
      t.app.use(methodNotAllowed());
      t.app.get("/res", () => "get");
      t.app.post("/res", () => "post");

      const first = await t.fetch("/res", { method: "DELETE" });
      expect(first.status).toBe(405);
      expect(first.headers.get("allow")).toBe("GET, HEAD, POST");

      // Add a new method after cache was warmed
      t.app.patch("/res", () => "patch");
      const second = await t.fetch("/res", { method: "DELETE" });
      expect(second.status).toBe(405);
      expect(second.headers.get("allow")).toBe("GET, HEAD, POST, PATCH");

      // Remove GET -> HEAD fallback disappears too
      removeRoute(t.app, "GET", "/res");
      const third = await t.fetch("/res", { method: "DELETE" });
      expect(third.status).toBe(405);
      expect(third.headers.get("allow")).toBe("POST, PATCH");

      // Remove remaining methods -> back to 404
      removeRoute(t.app, "POST", "/res");
      removeRoute(t.app, "PATCH", "/res");
      const fourth = await t.fetch("/res", { method: "DELETE" });
      expect(fourth.status).toBe(404);
    });

    it("supports custom HTTP methods", async () => {
      t.app.use(methodNotAllowed());
      t.app.on("PROPFIND" as HTTPMethod, "/dav", () => "propfind");
      t.app.on("MKCOL" as HTTPMethod, "/dav", () => "mkcol");
      t.app.get("/dav", () => "get");

      const res = await t.fetch("/dav", { method: "DELETE" });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("PROPFIND, MKCOL, GET, HEAD");
    });
  });

  it("gracefully falls through to 404 on H3Core without a router", async () => {
    const core = new H3Core();
    core["~middleware"].push(methodNotAllowed());

    const res = await core.fetch(new Request("http://localhost/test", { method: "POST" }));
    expect(res.status).toBe(404);
  });
});
