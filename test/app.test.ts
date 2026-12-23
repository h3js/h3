import { vi } from "vitest";
import { Readable as NodeStreamReadable, Transform as NodeStreamTransoform } from "node:stream";
import { once } from "node:events";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { fromNodeHandler } from "../src/adapters.ts";
import { kHandled } from "../src/response.ts";
import type { H3Event } from "../src/event.ts";
import { withBase } from "../src/utils/base.ts";
import { HTTPError } from "../src/error.ts";
import { onError, onResponse } from "../src/utils/middleware.ts";
import { HTTPResponse, onDispose } from "../src/index.ts";
import { setCookie } from "../src/utils/cookie.ts";
import { handleCors } from "../src/utils/cors.ts";
import { FastResponse } from "srvx";
import { describeMatrix } from "./_setup.ts";

describeMatrix("app", (t, { it, expect, describe }) => {
  it("can return JSON directly", async () => {
    t.app.get("/api", (event) => ({ url: event.url.pathname }));
    const res = await t.fetch("/api");

    expect(await res.json()).toEqual({ url: "/api" });
  });

  it("can return bigint directly", async () => {
    t.app.get("/", () => 9_007_199_254_740_991n);
    const res = await t.fetch("/");

    expect(await res.text()).toBe("9007199254740991");
  });

  it("returning symbol or function", async () => {
    t.app.get("/fn", () => {
      return function test() {};
    });
    t.app.get("/symbol", () => {
      return Symbol.for("test");
    });

    const resFn = await t.fetch("/fn");
    expect(resFn.status).toBe(200);
    expect(await resFn.text()).toMatch("test()");

    const resSymbol = await t.fetch("/symbol");
    expect(resSymbol.status).toBe(200);
    expect(await resSymbol.text()).toMatch("Symbol(test)");
  });

  it("can return thenable", async () => {
    t.app.get("/api", () => {
      const p = Promise.resolve("value");
      // eslint-disable-next-line unicorn/no-thenable
      return { then: p.then.bind(p) };
    });
    const res = await t.fetch("/api");
    expect(await res.text()).toEqual("value");
  });

  it("can return Response directly", async () => {
    t.app.use(
      () =>
        new Response("Hello World!", {
          status: 201,
          headers: { "x-test": "test" },
        }),
    );
    const res = await t.fetch("/");
    expect(res.status).toBe(201);
    expect(await res.text()).toBe("Hello World!");
  });

  it("can return a null response", async () => {
    t.app.get("/api", () => null);
    const res = await t.fetch("/api");

    expect(res.status).toBe(200);
    expect(await res.text()).toEqual("");
    expect(res.ok).toBeTruthy();
  });

  it("can return primitive values", async () => {
    const values = [true, false, 42, 0, 1];
    for (const value of values) {
      t.app.get(`/${value}`, () => value);
      expect(await (await t.fetch(`/${value}`)).json()).toEqual(value);
    }
  });

  it("can return Blob directly", async () => {
    t.app.use(() => {
      return new Blob(["<h1>Hello World</h1>"], {
        type: "text/html",
      });
    });
    const res = await t.fetch("/");

    expect(res.headers.get("content-type")).toBe("text/html");
    expect(await res.text()).toBe("<h1>Hello World</h1>");
  });

  it("can return File directly", async () => {
    t.app.use(
      () =>
        new File(["<h1>Hello World</h1>"], "hello ❤️.html", {
          type: "text/html",
        }),
    );
    const res = await t.fetch("/");

    expect(res.headers.get("content-type")).toBe("text/html");
    expect(res.headers.get("Content-Disposition")).toBe(
      "filename=\"hello%20%E2%9D%A4%EF%B8%8F.html\"; filename*=UTF-8''hello%20%E2%9D%A4%EF%B8%8F.html",
    );
    expect(await res.text()).toBe("<h1>Hello World</h1>");
  });

  it("can return Buffer directly", async () => {
    t.app.use(() => Buffer.from("<h1>Hello world!</h1>", "utf8"));
    const res = await t.fetch("/");

    expect(await res.text()).toBe("<h1>Hello world!</h1>");
  });

  it.runIf(t.target === "node")("Node.js Readable Stream", async () => {
    t.app.use(() => {
      return new NodeStreamReadable({
        read() {
          this.push(Buffer.from("<h1>Hello world!</h1>", "utf8"));
          this.push(null);
        },
      });
    });
    const res = await t.fetch("/");

    expect(await res.text()).toBe("<h1>Hello world!</h1>");
    expect(res.headers.get("transfer-encoding")).toBe("chunked");
  });

  it.runIf(t.target === "node")("pipeable response body survives response clone", async () => {
    t.app.use(
      onResponse((response) => {
        response.clone();
      }),
    );
    t.app.use(() => ({
      pipe(writable: { write: (chunk: string) => void; end: () => void }) {
        writable.write("test");
        writable.end();
      },
    }));

    const res = await t.fetch("/");

    expect(await res.text()).toBe("test");
  });

  it.runIf(t.target === "node")("Node.js Readable Stream with Error", async () => {
    t.app.use(() => {
      return new NodeStreamReadable({
        read() {
          this.push(Buffer.from("123", "utf8"));
          this.push(null);
        },
      }).pipe(
        new NodeStreamTransoform({
          transform(_chunk, _encoding, callback) {
            const err = new HTTPError({
              statusCode: 500,
              statusText: "test",
            });
            setTimeout(() => callback(err), 0);
          },
        }),
      );
    });
    const res = await t.fetch("/");
    expect(res.status).toBe(500);
  });

  it("Web Stream", async () => {
    t.app.use(() => {
      return new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode("<h1>Hello world!</h1>"));
          controller.close();
        },
      });
    });
    const res = await t.fetch("/");

    expect(await res.text()).toBe("<h1>Hello world!</h1>");
    if (t.target === "node") {
      // In Web API, we cannot determine protocol and connection type
      expect(res.headers.get("transfer-encoding")).toBe("chunked");
    }
  });

  it("Web Stream with Error", async () => {
    t.app.use(() => {
      return new ReadableStream({
        start() {
          throw new HTTPError({ status: 500, statusText: "test" });
        },
      });
    });
    const res = await t.fetch("/");

    expect(res.status).toBe(500);
    expect(JSON.parse(await res.text()).statusText).toBe("test");
  });

  it("can return text directly", async () => {
    t.app.use(() => "Hello world!");
    const res = await t.fetch("/");

    expect(await res.text()).toBe("Hello world!");
  });

  it("allows overriding Content-Type", async () => {
    t.app.use((event) => {
      event.res.headers.set("content-type", "text/xhtml");
      return "<h1>Hello world!</h1>";
    });
    const res = await t.fetch("/");

    expect(res.headers.get("content-type")).toBe("text/xhtml");
  });

  it("can match simple prefixes", async () => {
    t.app.get("/1", () => "prefix1");
    t.app.get("/2", () => "prefix2");
    const res = await t.fetch("/2");

    expect(await res.text()).toBe("prefix2");
  });

  it("can chain .use calls", async () => {
    t.app.get("/1", () => "prefix1").use("/2", () => "prefix2");
    const res = await t.fetch("/2");

    expect(await res.text()).toBe("prefix2");
  });

  it("can use async routes", async () => {
    t.app.get("/promise", async () => {
      return await Promise.resolve("42");
    });
    t.app.use(async () => {});

    const res = await t.fetch("/promise");
    expect(await res.text()).toBe("42");
  });

  it("can use fetchable routes", async () => {
    t.app.get("/fetchable", {
      fetch: async () => {
        return new Response("fetchable");
      },
    });
    const res = await t.fetch("/fetchable");
    expect(await res.text()).toBe("fetchable");
  });

  it("handles next() call with no routes matching", async () => {
    t.app.use(() => {});
    t.app.use(() => {});

    const response = await t.fetch("/");
    expect(response.status).toEqual(404);
  });

  it("can short-circuit route matching", async () => {
    t.app.use(() => "done");
    t.app.use(() => "valid");

    const response = await t.fetch("/");
    expect(await response.text()).toEqual("done");
  });

  it("can normalise route definitions", async () => {
    t.app.get("/test/", () => "valid");

    const res = await t.fetch("/test");
    expect(await res.text()).toBe("valid");
  });

  it("can add and match unicode routes", async () => {
    t.app.get("/سلام", () => "valid");

    const res = await t.fetch("/سلام");
    expect(res.status).toBe(200);

    const res2 = await t.app.request("/سلام");
    expect(res2.status).toBe(200);
  });

  it.skipIf(t.target !== "node")("wait for node middleware (req, res, next)", async () => {
    t.app.use(
      fromNodeHandler((_req, res, next) => {
        setTimeout(() => {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ works: 1 }));
          next();
        }, 10);
      }),
    );
    const res = await t.fetch("/");
    expect(await res.json()).toEqual({ works: 1 });
  });

  it.skipIf(t.target !== "node")("fromNodeHandler syncs raw req.url with the h3 view", async () => {
    let rawUrlAfter: string | undefined;
    t.app.config.onResponse = (_res, event) => {
      rawUrlAfter = event.runtime?.node?.req?.url;
    };
    t.app.use(
      "/api/**",
      withBase(
        "/api",
        fromNodeHandler((req, res) => {
          res.end(req.url || "");
        }),
      ),
    );

    // Legacy handler must see the base-stripped path in raw req.url
    expect(await t.fetch("/api/hello?q=1").then((r) => r.text())).toBe("/hello?q=1");

    // Rewrites must propagate in the wire encoding, without re-encoding or
    // decoding the pathname on the way to the legacy handler
    expect(await t.fetch("/api/caf%C3%A9?q=1").then((r) => r.text())).toBe("/caf%C3%A9?q=1");
    // ...and the raw url is restored once the handler settles
    expect(rawUrlAfter).toBe("/api/caf%C3%A9?q=1");
  });

  it.skipIf(t.target !== "node")("fromNodeHandler + piping", async () => {
    t.app.all(
      "/*",
      fromNodeHandler((req, res) => {
        const iterator = (async function* () {
          yield "item1,";
          yield "item2,";
          yield "item3";
        })();
        NodeStreamReadable.from(iterator).pipe(res);
      }),
    );
    const res = await t.fetch("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("item1,item2,item3");
  });

  it.skipIf(t.target !== "node")(
    "fromNodeHandler waits for a response ended after the handler returned",
    async () => {
      t.app.get(
        "/",
        fromNodeHandler((_req, res) => {
          setTimeout(() => {
            res.setHeader("x-late", "1");
            res.statusCode = 201;
            res.end("late");
          }, 10);
        }),
      );
      const res = await t.fetch("/");
      expect(res.status).toBe(201);
      expect(res.headers.get("x-late")).toBe("1");
      expect(await res.text()).toBe("late");
    },
  );

  it.skipIf(t.target !== "node")(
    "fromNodeHandler settles when the response closed before the handler ran",
    async () => {
      const req = new IncomingMessage(new Socket());
      req.url = "/";
      const res = new ServerResponse(req);
      res.destroy();
      await once(res, "close");

      const event = { url: new URL("http://localhost/"), runtime: { node: { req, res } } };
      const result = fromNodeHandler(() => {})(event as unknown as H3Event);
      await expect(result).resolves.toBe(kHandled);
    },
  );

  it.skipIf(t.target !== "node")(
    "fromNodeHandler + piping (with Error and custom status)",
    async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      t.app.all(
        "/*",
        fromNodeHandler((req, res) => {
          res.statusCode = 201;
          const iterator = (async function* () {
            yield "item1,";
            yield "item2";
            throw new Error("Test Error");
          })();
          NodeStreamReadable.from(iterator).pipe(res);
        }),
      );
      const res = await t.fetch("/");
      expect(res.status).toBe(201);
      expect(await res.text()).toBe("item1,item2");
      // The response is already committed, but the error hook still reports the error
      expect(t.hooks.onError).toHaveBeenCalledTimes(1);
      expect(t.errors[0].unhandled).toBe(true);
      expect(t.errors[0].message).toBe("Test Error");
      t.errors = [];
      spy.mockRestore();
    },
  );

  it.skipIf(t.target !== "node")(
    "fromNodeHandler + piping (with Error) waits for an async error hook",
    async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      const calls: string[] = [];
      t.hooks.onError.mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        calls.push("onError");
      });
      t.hooks.onResponse.mockImplementation(() => {
        calls.push("onResponse");
      });
      t.app.all(
        "/*",
        fromNodeHandler((req, res) => {
          const iterator = (async function* () {
            yield "item1";
            throw new Error("Test Error");
          })();
          NodeStreamReadable.from(iterator).pipe(res);
        }),
      );
      const res = await t.fetch("/");
      expect(await res.text()).toBe("item1");
      expect(calls).toEqual(["onError", "onResponse"]);
      spy.mockRestore();
    },
  );

  it.skipIf(t.target !== "node")(
    "fromNodeHandler + piping (with Error) does not log a failing error hook when silent",
    async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      const hookError = new Error("Hook Error");
      t.app.config.silent = true;
      t.hooks.onError.mockImplementationOnce(() => {
        throw hookError;
      });
      t.app.all(
        "/*",
        fromNodeHandler((req, res) => {
          const iterator = (async function* () {
            yield "item1";
            throw new Error("Test Error");
          })();
          NodeStreamReadable.from(iterator).pipe(res);
        }),
      );
      const res = await t.fetch("/");
      expect(await res.text()).toBe("item1");
      expect(t.hooks.onError).toHaveBeenCalledTimes(1);
      expect(spy).not.toHaveBeenCalledWith(hookError);
      spy.mockRestore();
    },
  );

  it.skipIf(t.target !== "node")(
    "fromNodeHandler + piping (with Error) with onError middleware",
    async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      const middlewareHook = vi.fn();
      t.app.use(onError(middlewareHook));
      t.app.all(
        "/*",
        fromNodeHandler((req, res) => {
          const iterator = (async function* () {
            yield "item1";
            throw new Error("Test Error");
          })();
          NodeStreamReadable.from(iterator).pipe(res);
        }),
      );
      const res = await t.fetch("/");
      // The committed response is not followed by a rendered error
      expect(await res.text()).toBe("item1");
      expect(middlewareHook).not.toHaveBeenCalled();
      expect(t.hooks.onError).toHaveBeenCalledTimes(1);
      expect(t.errors[0].message).toBe("Test Error");
      t.errors = [];
      spy.mockRestore();
    },
  );

  it.skipIf(t.target !== "node")(
    "fromNodeHandler + piping (client disconnect settles the event)",
    async () => {
      // `pipe` only unpipes the source when the response closes, so an aborted
      // request must not leave the handler promise pending: the event lifecycle
      // has to complete and the source has to be released.
      const { promise: destroyed, resolve: onDestroyed } = Promise.withResolvers<boolean>();
      const { promise: disposed, resolve: onDisposed } = Promise.withResolvers<boolean>();

      t.app.use((event) => {
        onDispose(event, () => onDisposed(true));
      });
      t.app.all(
        "/*",
        fromNodeHandler((req, res) => {
          new NodeStreamReadable({
            read() {
              this.push("x".repeat(64 * 1024));
            },
            destroy(err, cb) {
              onDestroyed(true);
              cb(err);
            },
          }).pipe(res);
        }),
      );

      const controller = new AbortController();
      const res = await t.fetch("/", { signal: controller.signal });
      await res.body!.getReader().read();
      controller.abort();

      const timeout = <T>(value: T) => new Promise<T>((r) => setTimeout(() => r(value), 500));
      expect(await Promise.race([destroyed, timeout(false)])).toBe(true);
      expect(await Promise.race([disposed, timeout(false)])).toBe(true);
    },
  );

  it.skipIf(t.target !== "node")(
    "fromNodeHandler middleware removes its response listeners once it calls next()",
    async () => {
      // Every node middleware shares the same `res`: listeners left behind by
      // layers that already passed control on pile up (MaxListenersExceededWarning)
      const listenerCounts: Record<string, number>[] = [];
      t.app.get(
        "/",
        fromNodeHandler((_req, res) => {
          listenerCounts.push(
            Object.fromEntries(
              ["close", "finish", "error", "pipe"].map((name) => [name, res.listenerCount(name)]),
            ),
          );
          res.end("ok");
        }),
      );

      expect(await t.fetch("/").then((r) => r.text())).toBe("ok");

      for (let i = 0; i < 15; i++) {
        t.app.use(fromNodeHandler((_req, _res, next) => next()));
      }
      expect(await t.fetch("/").then((r) => r.text())).toBe("ok");

      expect(listenerCounts).toHaveLength(2);
      expect(listenerCounts[1]).toEqual(listenerCounts[0]);
    },
  );

  it("set headers via event.res + Response (mutable)", async () => {
    t.app.use((event) => {
      event.res.headers.set("x-from-event", "1");
      return new Response("hello", {
        headers: { "x-from-response": "1" },
      });
    });
    const res = await t.fetch("/");
    expect(res.headers.get("x-from-event")).toBe("1");
    expect(res.headers.get("x-from-response")).toBe("1");
  });

  it("strips the body for a HEAD request while merging prepared headers into a mutable Response", async () => {
    t.app.use((event) => {
      event.res.headers.set("x-from-event", "1");
      return new Response("hello", {
        headers: { "x-from-response": "1" },
      });
    });
    const res = await t.fetch("/", { method: "HEAD" });
    expect(res.headers.get("x-from-event")).toBe("1");
    expect(res.headers.get("x-from-response")).toBe("1");
    expect(await res.text()).toBe("");
  });

  it("set headers via event.res + Response (immutable)", async () => {
    t.app.use((event) => {
      event.res.headers.set("x-from-event", "1");
      const res = new Response("hello", {
        headers: { "x-from-response": "1" },
      });
      res.headers.set = () => {
        throw new Error("immutable");
      };
      res.headers.append = () => {
        throw new Error("immutable");
      };
      return res;
    });
    const res = await t.fetch("/");
    expect(res.headers.get("x-from-response")).toBe("1");
    expect(res.headers.get("x-from-event")).toBe("1");
  });

  it("keeps prepared headers for a redirect Response", async () => {
    t.app.use((event) => {
      setCookie(event, "sid", "1");
      return new Response(null, { status: 302, headers: { location: "/login" } });
    });
    const res = await t.fetch("/", { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("set-cookie")).toBe("sid=1; Path=/");
  });

  it("drops prepared headers but keeps errHeaders for an error Response", async () => {
    t.app.use((event) => {
      event.res.headers.set("cache-control", "max-age=3600");
      event.res.errHeaders.set("access-control-allow-origin", "*");
      return new Response("nope", { status: 401 });
    });
    const res = await t.fetch("/");
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe(null);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("returned and thrown errors agree on errHeaders", async () => {
    t.app.use((event) => {
      handleCors(event, { origin: "*" });
    });
    t.app.get("/returned", () => new Response("no", { status: 401 }));
    t.app.get("/thrown", () => {
      throw new HTTPError({ status: 401 });
    });
    for (const path of ["/returned", "/thrown"]) {
      const res = await t.fetch(path, { headers: { origin: "http://example.com" } });
      expect(res.status, path).toBe(401);
      expect(res.headers.get("access-control-allow-origin"), path).toBe("*");
    }
  });
  it("does not mutate a handler-returned Response when merging prepared headers", async () => {
    // A reused Response (module constant, memoized fallback, ...) must not accumulate
    // request-scoped headers: appended `set-cookie` values would leak across requests.
    const shared = new Response(null, { status: 302, headers: { location: "/login" } });
    let user = 0;
    t.app.get("/shared", (event) => {
      setCookie(event, "sid", `user${++user}`);
      return shared;
    });

    for (const expected of ["user1", "user2", "user3"]) {
      const res = await t.fetch("/shared");
      expect(res.headers.getSetCookie()).toEqual([`sid=${expected}; Path=/`]);
      expect(res.headers.get("location")).toBe("/login");
    }

    expect([...shared.headers.keys()]).toEqual(["location"]);
  });

  it("keeps a handler-returned Response's own set-cookie values when merging", async () => {
    t.app.get("/multi", (event) => {
      setCookie(event, "staged", "s");
      const headers = new Headers();
      headers.append("set-cookie", "a=1; Path=/");
      headers.append("set-cookie", "b=2; Path=/");
      return new Response(null, { status: 204, headers });
    });
    const res = await t.fetch("/multi");
    expect(res.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/", "staged=s; Path=/"]);
  });

  it("serves a reused FastResponse with prepared headers on repeated requests", async () => {
    // Merging used to read `val.body`, which on Node materializes the `NodeResponse` and locks
    // its stream: the 2nd request then failed with `ERR_INVALID_STATE` (#1715).
    const shared = new FastResponse("hello");
    t.app.get("/shared", (event) => {
      event.res.headers.set("x-staged", "1");
      return shared;
    });
    for (let i = 0; i < 3; i++) {
      const res = await t.fetch("/shared");
      expect(res.status).toBe(200);
      expect(res.headers.get("x-staged")).toBe("1");
      expect(await res.text()).toBe("hello");
    }
    expect(shared.headers.has("x-staged")).toBe(false);
  });

  it.skipIf(t.target !== "node")(
    "sends content-length for a FastResponse merged with prepared headers",
    async () => {
      t.app.get("/merged", (event) => {
        event.res.headers.set("x-staged", "1");
        return new FastResponse("hello");
      });
      const res = await t.fetch("/merged");
      expect(res.headers.get("x-staged")).toBe("1");
      expect(res.headers.get("content-length")).toBe("5");
      expect(res.headers.get("transfer-encoding")).toBeNull();
      expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
      expect(await res.text()).toBe("hello");
    },
  );

  it.skipIf(t.target !== "node")(
    "releases the body of a FastResponse merged with prepared headers on HEAD",
    async () => {
      const cancel = vi.fn();
      t.app.get("/stream", (event) => {
        event.res.headers.set("x-staged", "1");
        return new FastResponse(new ReadableStream({ cancel }));
      });
      const res = await t.fetch("/stream", { method: "HEAD" });
      expect(res.status).toBe(200);
      expect(res.headers.get("x-staged")).toBe("1");
      await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
    },
  );

  it("merges prepared Server-Timing and Set-Cookie into a returned FastResponse", async () => {
    t.app.get("/", (event) => {
      event.res.headers.append("server-timing", "staged;dur=1");
      setCookie(event, "staged", "s");
      const headers = new Headers({ "server-timing": "own;dur=2" });
      headers.append("set-cookie", "own=1; Path=/");
      return new FastResponse("hi", { headers });
    });
    const res = await t.fetch("/");
    expect(res.headers.get("server-timing")).toBe("own;dur=2, staged;dur=1");
    expect(res.headers.getSetCookie()).toEqual(["own=1; Path=/", "staged=s; Path=/"]);
    expect(await res.text()).toBe("hi");
  });

  it("merges prepared Vary with a returned Response's own Vary", async () => {
    t.app.use((event) => {
      event.res.headers.append("Vary", "Accept-Encoding");
    });
    const shared = new Response("hi", { headers: { Vary: "Cookie" } });
    t.app.get("/", () => shared);

    const res = await t.fetch("/");
    expect(res.headers.get("vary")).toBe("Cookie, Accept-Encoding");
    expect(shared.headers.get("vary")).toBe("Cookie");
  });

  it("merges CORS Vary: origin with a returned Response's own Vary", async () => {
    t.app.use((event) => {
      handleCors(event, { origin: ["https://example.com"] });
    });
    t.app.get("/", () => new Response("hi", { headers: { Vary: "Cookie" } }));

    const res = await t.fetch("/", { headers: { origin: "https://example.com" } });
    expect(res.headers.get("vary")).toBe("Cookie, origin");
  });

  it("merges prepared Vary with HTTPResponse and error Response errHeaders", async () => {
    t.app.get("/http-res", (event) => {
      event.res.headers.append("Vary", "Accept-Encoding");
      return new HTTPResponse("hi", { headers: { Vary: "Cookie" } });
    });
    t.app.get("/err-res", (event) => {
      event.res.headers.set("vary", "Accept-Encoding");
      event.res.errHeaders.set("vary", "Origin");
      return new Response("denied", { status: 401, headers: { Vary: "Cookie" } });
    });

    const httpRes = await t.fetch("/http-res");
    expect(httpRes.headers.get("vary")).toBe("Cookie, Accept-Encoding");

    const errRes = await t.fetch("/err-res");
    expect(errRes.status).toBe(401);
    expect(errRes.headers.get("vary")).toBe("Cookie, Origin");
  });

  // Which side wins when a prepared header meets the returned value's own header of the same
  // name. The merge is header-agnostic on purpose: only the code staging a header knows whether it
  // is a default or an override.
  describe("prepared headers over a returned value's own", () => {
    const own = { "x-own": "own", "cache-control": "private, no-store" };
    const addRoutes = () => {
      t.app.get("/response", () => new Response("hi", { headers: own }));
      t.app.get("/http-response", () => new HTTPResponse("hi", { headers: own }));
    };

    it("replaces them when staged before the handler", async () => {
      t.app.use((event) => {
        event.res.headers.set("x-own", "staged");
        event.res.headers.set("cache-control", "public, max-age=60");
      });
      addRoutes();
      for (const path of ["/response", "/http-response"]) {
        const res = await t.fetch(path);
        expect(res.headers.get("x-own"), path).toBe("staged");
        expect(res.headers.get("cache-control"), path).toBe("public, max-age=60");
      }
    });

    it("replaces them when staged after next()", async () => {
      t.app.use(async (event, next) => {
        const res = await next();
        event.res.headers.set("x-own", "staged");
        event.res.headers.set("cache-control", "public, max-age=60");
        return res;
      });
      addRoutes();
      for (const path of ["/response", "/http-response"]) {
        const res = await t.fetch(path);
        expect(res.headers.get("x-own"), path).toBe("staged");
        expect(res.headers.get("cache-control"), path).toBe("public, max-age=60");
      }
    });

    it("replaces them when staged by the handler itself", async () => {
      t.app.get("/", (event) => {
        event.res.headers.set("cache-control", "public, max-age=60");
        return new Response("hi", { headers: { "cache-control": "no-store" } });
      });
      const res = await t.fetch("/");
      expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    });

    it("appends Set-Cookie, Server-Timing and Vary", async () => {
      t.app.use((event) => {
        event.res.headers.append("set-cookie", "a=1");
        event.res.headers.append("server-timing", "mw;dur=1");
        event.res.headers.append("vary", "Accept");
      });
      t.app.get(
        "/",
        () =>
          new Response("hi", {
            headers: [
              ["set-cookie", "b=2"],
              ["server-timing", "db;dur=2"],
              ["vary", "Origin"],
            ],
          }),
      );
      const res = await t.fetch("/");
      expect(res.headers.getSetCookie()).toEqual(["b=2", "a=1"]);
      expect(res.headers.get("server-timing")).toBe("db;dur=2, mw;dur=1");
      expect(res.headers.get("vary")).toBe("Origin, Accept");
    });

    it("leaves them alone when staged after next() only as a default", async () => {
      t.app.use(async (event, next) => {
        const res = await next();
        const own =
          res instanceof Response || res instanceof HTTPResponse ? res.headers : undefined;
        if (!own?.has("cache-control") && !event.res.headers.has("cache-control")) {
          event.res.headers.set("cache-control", "public, max-age=60");
        }
        return res;
      });
      addRoutes();
      t.app.get("/value", () => "hi");
      t.app.get("/object", () => ({ headers: { "x-body": "1" } }));
      t.app.get("/staged", (event) => {
        event.res.headers.set("cache-control", "private");
        return "hi";
      });
      for (const path of ["/response", "/http-response"]) {
        const res = await t.fetch(path);
        expect(res.headers.get("cache-control"), path).toBe("private, no-store");
      }
      for (const path of ["/value", "/object"]) {
        const res = await t.fetch(path);
        expect(res.headers.get("cache-control"), path).toBe("public, max-age=60");
      }
      const object = await t.fetch("/object");
      expect(await object.json()).toEqual({ headers: { "x-body": "1" } });
      const staged = await t.fetch("/staged");
      expect(staged.headers.get("cache-control")).toBe("private");
    });
  });
});
