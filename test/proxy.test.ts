import { readFile } from "node:fs/promises";
import { vi, beforeEach } from "vitest";
import { setCookie } from "../src/index.ts";
import { fetchWithEvent, proxy, proxyRequest } from "../src/utils/proxy.ts";
import { describeMatrix } from "./_setup.ts";

describeMatrix("proxy", (t, { it, expect, describe }) => {
  const spy = vi.spyOn(console, "error");
  describe("", () => {
    describe("proxy()", () => {
      it("works", async () => {
        t.app.all("/hello", () => "hello");
        t.app.all("/", (event) => {
          return proxy(event, "/hello");
        });

        const result = await t.fetch("/");

        expect(await result.text()).toBe("hello");
      });

      it.runIf(t.target === "node")(
        "passes upstream redirects through to the client by default",
        async () => {
          t.app.all("/redirect", (event) => {
            event.res.headers.set("location", "https://example.test/moved");
            return new Response(null, {
              status: 302,
              headers: event.res.headers,
            });
          });
          // Proxy to an absolute URL so the external `fetch()` path is exercised.
          t.app.all("/", (event) => {
            return proxy(event, `${t.url}/redirect`);
          });

          const result = await t.fetch("/", { redirect: "manual" });

          // The 3xx response is passed through verbatim, not followed.
          expect(result.status).toBe(302);
          expect(result.headers.get("location")).toBe("https://example.test/moved");
        },
      );
    });

    describe("proxyRequest()", () => {
      it("can proxy request", async () => {
        t.app.all("/debug", async (event) => {
          const headers = Object.fromEntries(event.req.headers.entries());
          const body = await event.req.text();
          return {
            method: event.req.method,
            headers,
            body,
          };
        });

        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug", {
            headers: [["x-custom1", "overridden"]],
            fetchOptions: {
              headers: new Headers({ "x-custom2": "overridden" }),
            },
          });
        });

        const result = await t
          .fetch("/", {
            method: "POST",
            body: "hello",
            headers: {
              "content-type": "text/custom",
              "X-Custom1": "user",
              "X-Custom2": "user",
              "X-Custom3": "user",
            },
          })
          .then((r) => r.json());

        const { headers, ...data } = result;
        expect(headers["content-type"]).toEqual("text/custom");

        expect(headers["x-custom1"]).toEqual("overridden");
        expect(headers["x-custom2"]).toEqual("overridden");
        expect(headers["x-custom3"]).toEqual("user");

        expect(data).toMatchInlineSnapshot(`
          {
            "body": "hello",
            "method": "POST",
          }
        `);
      });

      it("can proxy query request body", async () => {
        t.app.all("/debug", async (event) => {
          return {
            method: event.req.method,
            body: await event.req.text(),
          };
        });

        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug");
        });

        const result = await t
          .fetch("/", {
            method: "QUERY",
            body: "query body",
            headers: {
              "content-type": "text/plain",
            },
          })
          .then((r) => r.json());

        expect(result).toMatchObject({
          method: "QUERY",
          body: "query body",
        });
      });

      it("forwards the body of a custom method (not just the payload allowlist)", async () => {
        t.app.all("/debug", async (event) => {
          return {
            method: event.req.method,
            body: await event.req.text(),
          };
        });

        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug");
        });

        const result = await t
          .fetch("/", {
            method: "REPORT",
            body: "report body",
            headers: {
              "content-type": "text/plain",
            },
          })
          .then((r) => r.json());

        expect(result).toMatchObject({
          method: "REPORT",
          body: "report body",
        });
      });

      it("sets duplex when a stream body is supplied via fetchOptions on a GET event", async () => {
        t.app.all("/debug", async (event) => {
          return {
            method: event.req.method,
            body: await event.req.text(),
          };
        });

        t.app.all("/", (event) => {
          const body = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("override body"));
              controller.close();
            },
          });
          // Incoming event is a GET (no body); the caller supplies a stream body
          // and overrides the method. `duplex` must be derived from this final
          // body or the underlying fetch/Request throws.
          return proxyRequest(event, "/debug", {
            fetchOptions: { method: "POST", body },
          });
        });

        const result = await t.fetch("/", { method: "GET" }).then((r) => r.json());

        expect(result).toMatchObject({
          method: "POST",
          body: "override body",
        });
      });

      it("fetchWithEvent forwards a stream body without throwing on duplex", async () => {
        t.app.all("/debug", async (event) => {
          return {
            method: event.req.method,
            body: await event.req.text(),
          };
        });

        t.app.all("/", async (event) => {
          const body = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("stream body"));
              controller.close();
            },
          });
          const res = await fetchWithEvent(event, "/debug", { method: "POST", body });
          return res.json();
        });

        const result = await t.fetch("/", { method: "GET" }).then((r) => r.json());

        expect(result).toMatchObject({
          method: "POST",
          body: "stream body",
        });
      });

      it("fetchWithEvent does not forward a content-length describing another body", async () => {
        t.app.all("/debug", async (event) => ({
          contentLength: event.req.headers.get("content-length"),
          body: await event.req.text(),
        }));
        t.app.post("/no-body", (event) => fetchWithEvent(event, "/debug"));
        t.app.post("/new-body", (event) =>
          fetchWithEvent(event, "/debug", { method: "POST", body: "a new and longer body" }),
        );
        t.app.post("/same-body", (event) =>
          fetchWithEvent(event, "/debug", { method: "POST", body: event.req.body }),
        );
        t.app.post("/explicit", (event) =>
          fetchWithEvent(event, "/debug", {
            method: "POST",
            body: "abc",
            headers: { "content-length": "3" },
          }),
        );

        const post = (path: string) =>
          t
            .fetch(path, { method: "POST", body: "hello", headers: { "content-length": "5" } })
            .then((r) => r.json());

        expect(await post("/no-body")).toEqual({ contentLength: null, body: "" });
        expect(await post("/new-body")).toEqual({
          contentLength: null,
          body: "a new and longer body",
        });
        expect(await post("/same-body")).toEqual({ contentLength: "5", body: "hello" });
        expect(await post("/explicit")).toEqual({ contentLength: "3", body: "abc" });
      });

      // A leading separator run is an *authority* to the URL parser, so an
      // "internal" (`/`-prefixed) target must not be resolvable to a foreign
      // origin. `\` counts as a separator for special schemes too, and the
      // parser *removes* tab/LF/CR before parsing, so those can interleave a
      // run that only looks like a single leading slash.
      for (const target of [
        "//evil.com/x",
        String.raw`/\evil.com/x`,
        "///evil.com/x",
        "/\t/evil.com/x",
        "/\n/evil.com/x",
        "/\r/evil.com/x",
        "/\t\\evil.com/x",
      ]) {
        it(`keeps an internal proxy target on the app origin: ${JSON.stringify(target)}`, async () => {
          t.app.all("/**", (event) => ({
            origin: event.url.origin,
            pathname: event.url.pathname,
          }));

          t.app.all("/", async (event) => {
            const res = await proxy(event, target);
            // `proxy()` returns an `HTTPResponse`; read its body directly.
            return { outer: event.url.origin, sub: await new Response(res.body).json() };
          });

          const result = await t.fetch("/").then((r) => r.json());

          expect(result.sub.origin).toBe(result.outer);
          expect(result.sub.pathname).toBe("/evil.com/x");
        });
      }

      for (const target of ["//evil.com/x", "/\t/evil.com/x"]) {
        it(`keeps an internal fetchWithEvent target on the app origin: ${JSON.stringify(target)}`, async () => {
          t.app.all("/**", (event) => ({ origin: event.url.origin }));

          t.app.all("/", async (event) => {
            const res = await fetchWithEvent(event, target);
            return { outer: event.url.origin, sub: await res.json() };
          });

          const result = await t.fetch("/").then((r) => r.json());

          expect(result.sub.origin).toBe(result.outer);
        });
      }

      it("does not forward incoming accept-encoding header", async () => {
        t.app.all("/debug", (event) => {
          return { headers: Object.fromEntries(event.req.headers.entries()) };
        });

        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug");
        });

        const result = await t
          .fetch("/", {
            headers: { "accept-encoding": "zstd, br, gzip" },
          })
          .then((r) => r.json());

        expect(result.headers["accept-encoding"]).toBeUndefined();
      });

      it("forwards the incoming accept header to the upstream", async () => {
        t.app.all("/debug", (event) => {
          return { accept: event.req.headers.get("accept") };
        });

        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug");
        });

        const result = await t
          .fetch("/", {
            headers: { accept: "application/json" },
          })
          .then((r) => r.json());

        expect(result.accept).toBe("application/json");
      });

      it("does not forward headers listed in filterHeaders (case-insensitive)", async () => {
        t.app.all("/debug", (event) => {
          return { headers: Object.fromEntries(event.req.headers.entries()) };
        });

        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug", {
            // Mixed-case option must still match the lowercased header name.
            filterHeaders: ["X-Custom"],
          });
        });

        const result = await t
          .fetch("/", {
            headers: { "x-custom": "secret", "x-keep": "kept" },
          })
          .then((r) => r.json());

        expect(result.headers["x-custom"]).toBeUndefined();
        expect(result.headers["x-keep"]).toBe("kept");
      });

      // Node's transport layer manages the `connection` header, so a custom
      // nomination only survives the round-trip on the web target.
      it.runIf(t.target === "web")(
        "does not forward request headers nominated by the incoming Connection header",
        async () => {
          t.app.all("/debug", (event) => {
            return { headers: Object.fromEntries(event.req.headers.entries()) };
          });
          t.app.all("/", (event) => proxyRequest(event, "/debug"));

          const result = await t
            .fetch("/", {
              headers: {
                connection: "x-internal-auth, keep-alive",
                "x-internal-auth": "secret",
                "x-keep": "kept",
              },
            })
            .then((r) => r.json());

          // RFC 9110 §7.6.1: fields nominated by `Connection` are hop-by-hop.
          expect(result.headers["x-internal-auth"]).toBeUndefined();
          expect(result.headers["x-keep"]).toBe("kept");
        },
      );

      it("does not forward proxy-authorization / proxy-connection by default", async () => {
        t.app.all("/debug", (event) => {
          return { headers: Object.fromEntries(event.req.headers.entries()) };
        });
        t.app.all("/", (event) => proxyRequest(event, "/debug"));

        const result = await t
          .fetch("/", {
            headers: {
              "proxy-authorization": "Basic c2VjcmV0",
              "proxy-connection": "keep-alive",
            },
          })
          .then((r) => r.json());

        expect(result.headers["proxy-authorization"]).toBeUndefined();
        expect(result.headers["proxy-connection"]).toBeUndefined();
      });

      it("lets filterHeaders win over forwardHeaders", async () => {
        t.app.all("/debug", (event) => {
          return { headers: Object.fromEntries(event.req.headers.entries()) };
        });
        t.app.all("/", (event) =>
          proxyRequest(event, "/debug", {
            forwardHeaders: ["x-both"],
            filterHeaders: ["x-both"],
          }),
        );

        const result = await t
          .fetch("/", { headers: { "x-both": "secret" } })
          .then((r) => r.json());

        expect(result.headers["x-both"]).toBeUndefined();
      });

      it("still force-forwards a soft-drop header (accept-encoding) via forwardHeaders", async () => {
        t.app.all("/debug", (event) => {
          return { headers: Object.fromEntries(event.req.headers.entries()) };
        });
        t.app.all("/", (event) =>
          proxyRequest(event, "/debug", {
            // A "soft" drop like `accept-encoding` may still be force-forwarded.
            forwardHeaders: ["accept-encoding"],
          }),
        );

        const result = await t
          .fetch("/", { headers: { "accept-encoding": "zstd, br, gzip" } })
          .then((r) => r.json());

        expect(result.headers["accept-encoding"]).toBe("zstd, br, gzip");
      });

      // Node's transport layer manages framing headers, so they only survive
      // the round-trip on the web target.
      it.runIf(t.target === "web")(
        "does not force-forward hop-by-hop framing headers via forwardHeaders",
        async () => {
          t.app.all("/debug", (event) => {
            return { headers: Object.fromEntries(event.req.headers.entries()) };
          });
          t.app.all("/", (event) =>
            proxyRequest(event, "/debug", {
              // `forwardHeaders` must never override the true hop-by-hop framing
              // set — doing so could desync request framing upstream.
              forwardHeaders: ["transfer-encoding", "connection", "keep-alive"],
            }),
          );

          const result = await t
            .fetch("/", {
              headers: {
                "transfer-encoding": "chunked",
                connection: "keep-alive",
                "keep-alive": "timeout=5",
                "x-keep": "kept",
              },
            })
            .then((r) => r.json());

          expect(result.headers["transfer-encoding"]).toBeUndefined();
          expect(result.headers["connection"]).toBeUndefined();
          expect(result.headers["keep-alive"]).toBeUndefined();
          // A normal header is still forwarded.
          expect(result.headers["x-keep"]).toBe("kept");
        },
      );

      it("strips hop-by-hop headers from the proxied response", async () => {
        t.app.all("/debug", (event) => {
          // Hop-by-hop response headers that must not leak to the client.
          event.res.headers.set("proxy-authenticate", "Basic");
          event.res.headers.set("trailer", "Expires");
          // A normal header that must be preserved.
          event.res.headers.set("x-custom-header", "preserved");
          return "hello";
        });

        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug");
        });

        const res = await t.fetch("/", { method: "GET" });

        expect(res.headers.has("proxy-authenticate")).toBe(false);
        expect(res.headers.has("trailer")).toBe(false);
        expect(res.headers.get("x-custom-header")).toBe("preserved");
        expect(await res.text()).toBe("hello");
      });

      describe("xfwd", () => {
        beforeEach(() => {
          t.app.all("/debug", (event) => {
            return { headers: Object.fromEntries(event.req.headers.entries()), ip: event.req.ip };
          });
        });

        it("adds x-forwarded-* headers when enabled", async () => {
          t.app.all("/", (event) => {
            return proxyRequest(event, "/debug", { xfwd: true });
          });

          const result = await t.fetch("/").then((r) => r.json());
          const headers = result.headers;

          expect(headers["x-forwarded-proto"]).toBe("http");
          expect(headers["x-forwarded-host"]).toBeTruthy();
          expect(headers["x-forwarded-port"]).toBeTruthy();
        });

        it("appends the client IP to an inbound x-forwarded-for chain", async () => {
          t.app.all("/", (event) => {
            return proxyRequest(event, "/debug", { xfwd: true });
          });

          const result = await t
            .fetch("/", {
              headers: { "x-forwarded-for": "1.2.3.4" },
            })
            .then((r) => r.json());

          // The real peer must be appended (nginx `$proxy_add_x_forwarded_for`),
          // never masked by the client-supplied value. Runtimes without a known
          // client IP have nothing to append and keep the chain as-is.
          expect(result.headers["x-forwarded-for"]).toBe(
            result.ip ? `1.2.3.4, ${result.ip}` : "1.2.3.4",
          );
        });

        it("replaces client-supplied x-forwarded-proto/host/port", async () => {
          t.app.all("/", async (event) => {
            const res = await proxyRequest(event, "/debug", { xfwd: true });
            // Echo what the server resolved, so the assertion compares against
            // the real request info rather than a hard-coded value.
            res.headers.set("x-resolved-proto", event.url.protocol.slice(0, -1));
            res.headers.set("x-resolved-host", event.url.host);
            return res;
          });

          const res = await t.fetch("/", {
            headers: {
              "x-forwarded-host": "evil.example",
              "x-forwarded-port": "1337",
            },
          });
          const result = await res.json();

          expect(result.headers["x-forwarded-proto"]).toBe(res.headers.get("x-resolved-proto"));
          expect(result.headers["x-forwarded-host"]).toBe(res.headers.get("x-resolved-host"));
          expect(result.headers["x-forwarded-host"]).not.toBe("evil.example");
          expect(result.headers["x-forwarded-port"]).not.toBe("1337");
        });

        it("lets explicit header options win over the derived values", async () => {
          t.app.all("/", (event) => {
            return proxyRequest(event, "/debug", {
              xfwd: true,
              headers: { "x-forwarded-for": "9.9.9.9", "x-forwarded-proto": "https" },
            });
          });

          const result = await t
            .fetch("/", { headers: { "x-forwarded-for": "1.2.3.4" } })
            .then((r) => r.json());

          expect(result.headers["x-forwarded-for"]).toBe("9.9.9.9");
          expect(result.headers["x-forwarded-proto"]).toBe("https");
        });

        it("does not add x-forwarded-* headers by default", async () => {
          t.app.all("/", (event) => {
            return proxyRequest(event, "/debug");
          });

          const result = await t.fetch("/").then((r) => r.json());
          expect(result.headers["x-forwarded-proto"]).toBeUndefined();
        });
      });

      it("can proxy binary request", async () => {
        t.app.all("/debug", async (event) => {
          const body = await event.req.arrayBuffer();
          return {
            headers: Object.fromEntries(event.req.headers.entries()),
            bytes: body.byteLength,
          };
        });

        t.app.all("/", (event) => {
          event.res.headers.set("x-res-header", "works");
          return proxyRequest(event, "/debug");
        });

        const dummyFile = await readFile(new URL("assets/dummy.pdf", import.meta.url));

        const res = await t.fetch("/", {
          method: "POST",
          body: dummyFile as BufferSource,
          headers: {
            "x-req-header": "works",
          },
        });
        const resBody = await res.json();

        expect(res.headers.get("x-res-header")).toEqual("works");
        expect(resBody.headers["x-req-header"]).toEqual("works");
        expect(resBody.bytes).toEqual(dummyFile.length);
      });

      it("can proxy stream request", async () => {
        t.app.all("/debug", async (event) => {
          return {
            body: await event.req.text(),
            headers: Object.fromEntries(event.req.headers.entries()),
          };
        });

        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug");
        });

        const isNode16 = process.version.startsWith("v16.");
        const body = isNode16
          ? "This is a streamed request."
          : new ReadableStream({
              start(controller) {
                controller.enqueue("This ");
                controller.enqueue("is ");
                controller.enqueue("a ");
                controller.enqueue("streamed ");
                controller.enqueue("request.");
                controller.close();
              },
            }).pipeThrough(new TextEncoderStream());

        const res = await t.fetch("/", {
          method: "POST",
          body,
          // @ts-ignore
          duplex: "half",
          headers: {
            "content-type": "application/octet-stream",
            "x-custom": "hello",
            "content-length": "27",
          },
        });
        expect(await res.json()).toMatchObject({
          body: "This is a streamed request.",
          headers: {
            "content-type": "application/octet-stream",
            "x-custom": "hello",
          },
        });
      });

      it("can proxy json transparently", async () => {
        const message = '{"hello":"world"}';

        t.app.all("/debug", (event) => {
          event.res.headers.set("content-type", "application/json");
          return message;
        });

        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug");
        });

        const res = await t.fetch("/", {
          method: "GET",
        });

        const resText = await res.text();

        expect(resText).toEqual(message);
      });

      it("preserves custom headers from proxied response", async () => {
        t.app.all("/debug", (event) => {
          event.res.headers.set("x-custom-header", "preserved");
          event.res.headers.set("content-type", "text/plain");
          return "hello";
        });

        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug");
        });

        const res = await t.fetch("/", {
          method: "GET",
        });

        // Custom headers should be preserved
        expect(res.headers.get("x-custom-header")).toEqual("preserved");
        // Content should be proxied correctly
        expect(await res.text()).toEqual("hello");
      });

      it.runIf(t.target === "web")(
        "strips transfer-encoding header from proxied response",
        async () => {
          t.app.all("/debug", (event) => {
            // Simulate an upstream that sends transfer-encoding header
            event.res.headers.set("transfer-encoding", "chunked");
            event.res.headers.set("x-custom-header", "preserved");
            return "hello";
          });

          t.app.all("/", (event) => {
            return proxyRequest(event, "/debug");
          });

          const res = await t.fetch("/", {
            method: "GET",
          });

          // transfer-encoding should be stripped by proxy()
          // (only testable in web mode; node's HTTP server re-adds it for streaming)
          expect(res.headers.has("transfer-encoding")).toBe(false);
          // Other headers should be preserved
          expect(res.headers.get("x-custom-header")).toEqual("preserved");
          expect(await res.text()).toEqual("hello");
        },
      );

      it.runIf(t.target === "web")(
        "responds 499 for internal targets when the client is already gone",
        async () => {
          // Consistent with external targets: a pre-aborted client signal
          // short-circuits the internal sub-request into a quiet 499 (the
          // signal is still attached to the sub-request for mid-flight aborts).
          let handled = false;
          t.app.all("/debug", () => {
            handled = true;
            return "hello";
          });
          t.app.all("/", (event) => proxyRequest(event, "/debug"));

          const controller = new AbortController();
          controller.abort();

          const res = await t.fetch("/", { signal: controller.signal });
          expect(res.status).toBe(499);
          expect(handled).toBe(false);
        },
      );

      it.runIf(t.target === "web")(
        "handles a client abort quietly (499) by default without throwing",
        async () => {
          t.app.all("/", (event) => proxyRequest(event, "https://example.test/"));

          const controller = new AbortController();
          controller.abort();

          const res = await t.fetch("/", { signal: controller.signal });
          // Client-caused abort is not a gateway error: no 502, no thrown error.
          expect(res.status).toBe(499);
        },
      );

      it.runIf(t.target === "web")(
        "treats a client disconnect aborting with a non-AbortError (ECONNRESET) as 499",
        async () => {
          // srvx on Node aborts a client disconnect with the raw socket error
          // (name "Error", not "AbortError"). Classifying by the composed signal
          // reason — not the thrown error's name — must still yield a quiet 499.
          t.app.all("/", (event) => proxyRequest(event, "https://example.test/"));

          const controller = new AbortController();
          controller.abort(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }));

          const res = await t.fetch("/", { signal: controller.signal });
          expect(res.status).toBe(499);
        },
      );

      it.runIf(t.target === "web")(
        "propagates the abort error when `propagateAbortError` is enabled",
        async () => {
          let caught: unknown;
          t.app.all("/", async (event) => {
            try {
              return await proxyRequest(event, "https://example.test/", {
                propagateAbortError: true,
              });
            } catch (error) {
              caught = error;
              return "caught";
            }
          });

          const controller = new AbortController();
          controller.abort();

          const res = await t.fetch("/", { signal: controller.signal });
          expect(await res.text()).toBe("caught");
          expect((caught as Error)?.name).toBe("AbortError");
        },
      );

      it.runIf(t.target === "web")(
        "propagates the abort error from a caller-supplied `fetchOptions.signal`",
        async () => {
          // The client signal is never aborted here; only the caller's own
          // signal is. The abort must still propagate when opted in.
          let caught: unknown;
          t.app.all("/", async (event) => {
            const controller = new AbortController();
            controller.abort();
            try {
              return await proxyRequest(event, "https://example.test/", {
                propagateAbortError: true,
                fetchOptions: { signal: controller.signal },
              });
            } catch (error) {
              caught = error;
              return "caught";
            }
          });

          const res = await t.fetch("/");
          expect(await res.text()).toBe("caught");
          expect((caught as Error)?.name).toBe("AbortError");
          expect(res.status).toBe(200);
        },
      );

      it.runIf(t.target === "web")(
        "forwards the client abort even when a custom `fetchOptions.signal` is set",
        async () => {
          // The caller supplies its own (never-aborted) signal. The client's
          // abort must still be forwarded and handled quietly (499) rather than
          // silently dropped by the spread over `fetchOptions`.
          t.app.all("/", (event) =>
            proxyRequest(event, "https://example.test/", {
              fetchOptions: { signal: new AbortController().signal },
            }),
          );

          const controller = new AbortController();
          controller.abort();

          const res = await t.fetch("/", { signal: controller.signal });
          expect(res.status).toBe(499);
        },
      );

      it.runIf(t.target === "web")(
        "does not turn a mid-stream client abort into a gateway error",
        async () => {
          // Upstream returns a body stream that errors with an AbortError once
          // the client is gone (simulating a mid-stream disconnect). The body is
          // streamed through natively: the handler must still return the upstream
          // response (not a 502), and the abort is left to the stream consumer
          // rather than being turned into a gateway error.
          const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
            const body = new ReadableStream<Uint8Array>({
              pull(controller) {
                const error = new Error("The operation was aborted.");
                error.name = "AbortError";
                controller.error(error);
              },
            });
            return Promise.resolve(new Response(body, { status: 200 }));
          });

          try {
            t.app.all("/", (event) => proxyRequest(event, "https://upstream.test/"));

            const controller = new AbortController();
            controller.abort();

            const res = await t.fetch("/", { signal: controller.signal });
            // Not a 502: the handler returned the upstream response normally.
            expect(res.status).toBe(200);
            // The abort surfaces to the body consumer, not swallowed silently.
            await expect(res.text()).rejects.toThrow();
          } finally {
            fetchMock.mockRestore();
          }
        },
      );

      it.runIf(t.target === "web")(
        "responds with 504 when the upstream exceeds the timeout",
        async () => {
          // Upstream never resolves until its request signal aborts. The
          // composed `AbortSignal.timeout` fires with a `TimeoutError`, which the
          // proxy maps to `504` (not the `502` generic gateway error).
          const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
            const signal = (init as RequestInit | undefined)?.signal ?? undefined;
            return new Promise<Response>((_resolve, reject) => {
              signal?.addEventListener("abort", () => reject(signal.reason));
            });
          });

          try {
            t.app.all("/", (event) =>
              proxyRequest(event, "https://upstream.test/", { timeout: 50 }),
            );

            const res = await t.fetch("/");
            expect(res.status).toBe(504);
          } finally {
            fetchMock.mockRestore();
          }
        },
      );

      it("succeeds within a generous timeout", async () => {
        t.app.all("/fast", () => "fast");
        t.app.all("/", (event) => proxy(event, "/fast", { timeout: 1000 }));

        const res = await t.fetch("/");
        expect(res.status).toBe(200);
        expect(await res.text()).toBe("fast");
      });

      it("does not treat a sub-millisecond timeout as an immediate deadline", async () => {
        // `Math.trunc(0.5)` is `0`, which would schedule `setTimeout(..., 0)`
        // and abort on the next tick — 504-ing every request. A positive
        // timeout must clamp up to at least 1ms.
        t.app.all("/fast", () => "fast");
        t.app.all("/", (event) => proxy(event, "/fast", { timeout: 0.5 }));

        const res = await t.fetch("/");
        expect(res.status).toBe(200);
        expect(await res.text()).toBe("fast");
      });

      it.runIf(t.target === "web")(
        "does not truncate a response body streaming past the timeout",
        async () => {
          // The upstream responds instantly but streams its body slowly, past
          // the timeout. The deadline must only cover waiting for the response
          // headers — it is cleared once they arrive and must never abort the
          // body mid-stream.
          const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
            const signal = (init as RequestInit | undefined)?.signal;
            const encoder = new TextEncoder();
            const body = new ReadableStream<Uint8Array>({
              async start(controller) {
                controller.enqueue(encoder.encode("first"));
                await new Promise((r) => setTimeout(r, 150));
                if (signal?.aborted) {
                  controller.error(signal.reason);
                  return;
                }
                controller.enqueue(encoder.encode("second"));
                controller.close();
              },
            });
            return Promise.resolve(new Response(body, { status: 200 }));
          });

          try {
            t.app.all("/", (event) =>
              proxyRequest(event, "https://upstream.test/", { timeout: 50 }),
            );

            const res = await t.fetch("/");
            expect(res.status).toBe(200);
            expect(await res.text()).toBe("firstsecond");
          } finally {
            fetchMock.mockRestore();
          }
        },
      );

      it("responds 504 when an internal target exceeds the timeout", async () => {
        t.app.all("/slow", async () => {
          await new Promise((r) => setTimeout(r, 300));
          return "late";
        });
        t.app.all("/", (event) => proxy(event, "/slow", { timeout: 50 }));

        const res = await t.fetch("/");
        expect(res.status).toBe(504);
      });

      it.runIf(t.target === "web")(
        "keeps manual redirect mode for an explicitly undefined redirect option",
        async () => {
          let redirectMode: unknown = "unset";
          const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
            redirectMode = (init as RequestInit | undefined)?.redirect;
            return Promise.resolve(new Response("ok"));
          });

          try {
            t.app.all("/", (event) =>
              proxyRequest(event, "https://upstream.test/", {
                fetchOptions: { redirect: undefined },
              }),
            );

            await t.fetch("/");
            expect(redirectMode).toBe("manual");
          } finally {
            fetchMock.mockRestore();
          }
        },
      );

      it.runIf(t.target === "web")("fails loudly on an opaque redirect response", async () => {
        // Browser/service-worker fetch filters manual-mode 3xx into an
        // opaque redirect (status 0) that cannot be relayed.
        const fetchMock = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(() => Promise.resolve({ type: "opaqueredirect" } as Response));

        try {
          t.app.all("/", (event) => proxyRequest(event, "https://upstream.test/"));

          const res = await t.fetch("/");
          expect(res.status).toBe(502);
        } finally {
          fetchMock.mockRestore();
        }
      });

      it.runIf(t.target === "web")("fails loudly on an opaque (status 0) response", async () => {
        // A `no-cors` fetch yields an opaque response with status 0 and no
        // readable headers/body. Relaying it would surface an empty 200.
        const fetchMock = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(() =>
            Promise.resolve({ type: "opaque", status: 0, headers: new Headers() } as Response),
          );

        try {
          t.app.all("/", (event) => proxyRequest(event, "https://upstream.test/"));

          const res = await t.fetch("/");
          expect(res.status).toBe(502);
        } finally {
          fetchMock.mockRestore();
        }
      });

      it.runIf(t.target === "web")(
        "does not leak the upstream failure message in the gateway error",
        async () => {
          // Runtimes surface the target URL, port and OS connect error in the
          // rejected fetch's message (Deno/Bun/workerd). Relaying it verbatim
          // hands unauthenticated clients an oracle about internal reachability.
          const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation(() =>
              Promise.reject(
                new Error(
                  "error sending request for url (http://internal-admin.test:8081/secret): dns error",
                ),
              ),
            );

          try {
            t.app.all("/", (event) => proxyRequest(event, "https://upstream.test/"));

            const res = await t.fetch("/");
            expect(res.status).toBe(502);
            expect(res.statusText).toBe("Bad Gateway");
            expect(await res.json()).toMatchObject({
              status: 502,
              statusText: "Bad Gateway",
              message: "Bad Gateway",
            });
          } finally {
            fetchMock.mockRestore();
          }
        },
      );

      it("drops the body when the outgoing method is overridden to GET", async () => {
        t.app.all("/debug", async (event) => ({
          method: event.req.method,
          body: await event.req.text(),
        }));
        t.app.all("/", (event) =>
          proxyRequest(event, "/debug", { fetchOptions: { method: "GET" } }),
        );

        const result = await t.fetch("/", { method: "POST", body: "hello" }).then((r) => r.json());

        expect(result).toMatchObject({ method: "GET", body: "" });
      });

      it("drops the stale content-length when the body is overridden", async () => {
        t.app.all("/debug", async (event) => ({
          contentLength: event.req.headers.get("content-length"),
          body: await event.req.text(),
        }));
        t.app.all("/", (event) =>
          proxyRequest(event, "/debug", { fetchOptions: { body: "short" } }),
        );

        const result = await t
          .fetch("/", {
            method: "POST",
            body: "a-much-longer-payload",
            headers: { "content-type": "text/plain" },
          })
          .then((r) => r.json());

        expect(result.body).toBe("short");
        // The incoming request's content-length must not describe the new body.
        expect(result.contentLength).not.toBe("21");
      });

      it("strips response headers nominated by the upstream connection header", async () => {
        t.app.all("/debug", (event) => {
          event.res.headers.set("connection", "x-internal-token");
          event.res.headers.set("x-internal-token", "secret");
          event.res.headers.set("x-keep", "kept");
          return "hello";
        });
        t.app.all("/", (event) => proxyRequest(event, "/debug"));

        const res = await t.fetch("/");
        expect(res.headers.has("x-internal-token")).toBe(false);
        expect(res.headers.get("x-keep")).toBe("kept");
        expect(await res.text()).toBe("hello");
      });

      it.runIf(t.target === "web")("does not forward te/trailer request headers", async () => {
        t.app.all("/debug", (event) => ({
          headers: Object.fromEntries(event.req.headers.entries()),
        }));
        t.app.all("/", (event) => proxyRequest(event, "/debug"));

        const result = await t
          .fetch("/", { headers: { te: "trailers", trailer: "x-checksum" } })
          .then((r) => r.json());

        expect(result.headers.te).toBeUndefined();
        expect(result.headers.trailer).toBeUndefined();
      });

      describe("location rewrite", () => {
        const mockUpstream = (headers: Record<string, string>) =>
          vi
            .spyOn(globalThis, "fetch")
            .mockImplementation(() =>
              Promise.resolve(new Response(null, { status: 302, headers })),
            );

        it.runIf(t.target === "web")(
          "rewrites a location pointing at the target to the proxy origin",
          async () => {
            const fetchMock = mockUpstream({ location: "https://upstream.test/foo/bar?q=1" });
            try {
              let origin = "";
              t.app.all("/", (event) => {
                origin = event.url.origin;
                return proxyRequest(event, "https://upstream.test/test");
              });

              const res = await t.fetch("/", { redirect: "manual" });
              expect(res.status).toBe(302);
              expect(res.headers.get("location")).toBe(`${origin}/foo/bar?q=1`);
            } finally {
              fetchMock.mockRestore();
            }
          },
        );

        it.runIf(t.target === "web")(
          "rewrites a refresh header pointing at the target",
          async () => {
            const fetchMock = mockUpstream({ refresh: "5; url=https://upstream.test/foo" });
            try {
              let origin = "";
              t.app.all("/", (event) => {
                origin = event.url.origin;
                return proxyRequest(event, "https://upstream.test/test");
              });

              const res = await t.fetch("/", { redirect: "manual" });
              expect(res.headers.get("refresh")).toBe(`5; url=${origin}/foo`);
            } finally {
              fetchMock.mockRestore();
            }
          },
        );

        it.runIf(t.target === "web")(
          "leaves third-party and relative locations untouched",
          async () => {
            t.app.all("/", (event) => proxyRequest(event, "https://upstream.test/test"));

            for (const location of ["https://other.test/moved", "/foo/bar"]) {
              const fetchMock = mockUpstream({ location });
              try {
                const res = await t.fetch("/", { redirect: "manual" });
                expect(res.headers.get("location")).toBe(location);
              } finally {
                fetchMock.mockRestore();
              }
            }
          },
        );

        it.runIf(t.target === "web")(
          "forwards the location verbatim with locationRewrite: false",
          async () => {
            const fetchMock = mockUpstream({ location: "https://upstream.test/foo" });
            try {
              t.app.all("/", (event) =>
                proxyRequest(event, "https://upstream.test/test", { locationRewrite: false }),
              );

              const res = await t.fetch("/", { redirect: "manual" });
              expect(res.headers.get("location")).toBe("https://upstream.test/foo");
            } finally {
              fetchMock.mockRestore();
            }
          },
        );

        it.runIf(t.target === "web")(
          "replaces the first matching prefix with a locationRewrite record",
          async () => {
            const fetchMock = mockUpstream({ location: "https://upstream.test/two/some/uri?x=1" });
            try {
              t.app.all("/", (event) =>
                proxyRequest(event, "https://upstream.test/test", {
                  locationRewrite: {
                    "https://other.test/": "/none/",
                    "https://upstream.test/two/": "/one/",
                  },
                }),
              );

              const res = await t.fetch("/", { redirect: "manual" });
              expect(res.headers.get("location")).toBe("/one/some/uri?x=1");
            } finally {
              fetchMock.mockRestore();
            }
          },
        );

        it.runIf(t.target === "web")(
          "rewrites a protocol-relative location pointing at the target",
          async () => {
            const fetchMock = mockUpstream({ location: "//upstream.test/foo" });
            try {
              let origin = "";
              t.app.all("/", (event) => {
                origin = event.url.origin;
                return proxyRequest(event, "https://upstream.test/test");
              });

              const res = await t.fetch("/", { redirect: "manual" });
              expect(res.headers.get("location")).toBe(`${origin}/foo`);
            } finally {
              fetchMock.mockRestore();
            }
          },
        );

        it.runIf(t.target === "web")("rewrites non-canonical refresh header shapes", async () => {
          let origin = "";
          t.app.all("/", (event) => {
            origin = event.url.origin;
            return proxyRequest(event, "https://upstream.test/test");
          });

          for (const [refresh, expected] of [
            ["url=https://upstream.test/x", () => `url=${origin}/x`],
            ["0; url='https://upstream.test/x'", () => `0; url='${origin}/x'`],
          ] as const) {
            const fetchMock = mockUpstream({ refresh });
            try {
              const res = await t.fetch("/", { redirect: "manual" });
              expect(res.headers.get("refresh")).toBe(expected());
            } finally {
              fetchMock.mockRestore();
            }
          }
        });

        it("applies a locationRewrite record to internal targets too", async () => {
          t.app.all("/sub/redirect", (event) => {
            event.res.headers.set("location", "/sub/moved");
            return new Response(null, { status: 302, headers: event.res.headers });
          });
          t.app.all("/", (event) =>
            proxy(event, "/sub/redirect", {
              locationRewrite: { "/sub/": "/" },
            }),
          );

          const res = await t.fetch("/", { redirect: "manual" });
          expect(res.status).toBe(302);
          expect(res.headers.get("location")).toBe("/moved");
        });
      });

      it(
        "can handle failed proxy requests gracefully",
        async () => {
          spy.mockReset();
          t.app.all("/", (event) => {
            return proxyRequest(
              event,
              "https://this-url-does-not-exist.absudiasdjadioasjdoiasd.test",
            );
          });

          await t.fetch("/", {
            method: "GET",
          });

          expect(spy).not.toHaveBeenCalled();
        },
        60 * 1000,
      );
    });

    describe("multipleCookies", () => {
      it("can split multiple cookies", async () => {
        t.app.all("/setcookies", (event) => {
          setCookie(event, "user", "alice", {
            expires: new Date("Thu, 01 Jun 2023 10:00:00 GMT"),
            httpOnly: true,
          });
          setCookie(event, "role", "guest");
          return {};
        });

        t.app.all("/", (event) => {
          return proxy(event, "/setcookies");
        });

        const result = await t.fetch("/");
        expect(result.headers.getSetCookie()).toEqual([
          "user=alice; Path=/; Expires=Thu, 01 Jun 2023 10:00:00 GMT; HttpOnly",
          "role=guest; Path=/",
        ]);
      });
    });

    describe("cookieDomainRewrite", () => {
      beforeEach(() => {
        t.app.all("/debug", (event) => {
          event.res.headers.set(
            "set-cookie",
            "foo=219ffwef9w0f; Domain=somecompany.co.uk; Path=/; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
          );
          return {};
        });
      });

      it("can rewrite cookie domain by string", async () => {
        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug", {
            cookieDomainRewrite: "new.domain",
          });
        });

        const result = await t.fetch("/");

        expect(result.headers.getSetCookie()[0]).toEqual(
          "foo=219ffwef9w0f; Domain=new.domain; Path=/; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
        );
      });

      it("can rewrite cookie domain by mapper object", async () => {
        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug", {
            cookieDomainRewrite: {
              "somecompany.co.uk": "new.domain",
            },
          });
        });

        const result = await t.fetch("/");

        expect(result.headers.getSetCookie()[0]).toEqual(
          "foo=219ffwef9w0f; Domain=new.domain; Path=/; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
        );
      });

      it("can rewrite domains of multiple cookies", async () => {
        t.app.all("/multiple/debug", (event) => {
          event.res.headers.append(
            "set-cookie",
            "foo=219ffwef9w0f; Domain=somecompany.co.uk; Path=/; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
          );
          event.res.headers.append(
            "set-cookie",
            "bar=38afes7a8; Domain=somecompany.co.uk; Path=/; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
          );
          return {};
        });

        t.app.all("/", (event) => {
          return proxyRequest(event, "/multiple/debug", {
            cookieDomainRewrite: {
              "somecompany.co.uk": "new.domain",
            },
          });
        });

        const result = await t.fetch("/");

        expect(result.headers.getSetCookie()).toEqual([
          "foo=219ffwef9w0f; Domain=new.domain; Path=/; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
          "bar=38afes7a8; Domain=new.domain; Path=/; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
        ]);
      });

      it("can remove cookie domain", async () => {
        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug", {
            cookieDomainRewrite: {
              "somecompany.co.uk": "",
            },
          });
        });

        const result = await t.fetch("/");

        expect(result.headers.getSetCookie()[0]).toEqual(
          "foo=219ffwef9w0f; Path=/; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
        );
      });
    });

    describe("cookiePathRewrite", () => {
      beforeEach(() => {
        t.app.all("/debug", (event) => {
          event.res.headers.set(
            "set-cookie",
            "foo=219ffwef9w0f; Domain=somecompany.co.uk; Path=/; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
          );
          return {};
        });
      });

      it("can rewrite cookie path by string", async () => {
        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug", {
            cookiePathRewrite: "/api",
          });
        });

        const result = await t.fetch("/");

        expect(result.headers.getSetCookie()[0]).toEqual(
          "foo=219ffwef9w0f; Domain=somecompany.co.uk; Path=/api; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
        );
      });

      it("can rewrite cookie path by mapper object", async () => {
        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug", {
            cookiePathRewrite: {
              "/": "/api",
            },
          });
        });

        const result = await t.fetch("/");

        expect(result.headers.getSetCookie()[0]).toEqual(
          "foo=219ffwef9w0f; Domain=somecompany.co.uk; Path=/api; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
        );
      });

      it("can rewrite paths of multiple cookies", async () => {
        t.app.all("/multiple/debug", (event) => {
          event.res.headers.append(
            "set-cookie",
            "foo=219ffwef9w0f; Domain=somecompany.co.uk; Path=/; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
          );
          event.res.headers.append(
            "set-cookie",
            "bar=38afes7a8; Domain=somecompany.co.uk; Path=/; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
          );
          return {};
        });

        t.app.all("/", (event) => {
          return proxyRequest(event, "/multiple/debug", {
            cookiePathRewrite: {
              "/": "/api",
            },
          });
        });

        const result = await t.fetch("/");

        expect(result.headers.getSetCookie()).toEqual([
          "foo=219ffwef9w0f; Domain=somecompany.co.uk; Path=/api; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
          "bar=38afes7a8; Domain=somecompany.co.uk; Path=/api; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
        ]);
      });

      it("can remove cookie path", async () => {
        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug", {
            cookiePathRewrite: {
              "/": "",
            },
          });
        });

        const result = await t.fetch("/");

        expect(result.headers.getSetCookie()[0]).toEqual(
          "foo=219ffwef9w0f; Domain=somecompany.co.uk; Expires=Wed, 30 Aug 2022 00:00:00 GMT",
        );
      });
    });

    describe("onResponse", () => {
      beforeEach(() => {
        t.app.all("/debug", () => {
          return {
            foo: "bar",
          };
        });
      });

      it("allows modifying response event", async () => {
        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug", {
            onResponse(event) {
              event.res.headers.set("x-custom", "hello");
            },
          });
        });

        const result = await t.fetch("/");

        expect(result.headers.get("x-custom")).toEqual("hello");
      });

      it("allows modifying response event async", async () => {
        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug", {
            onResponse(_event) {
              return new Promise((resolve) => {
                resolve(event.res.headers.set("x-custom", "hello"));
              });
            },
          });
        });

        const result = await t.fetch("/");

        expect(result.headers.get("x-custom")).toEqual("hello");
      });

      it("allows to get the actual response", async () => {
        let headers;

        t.app.all("/", (event) => {
          return proxyRequest(event, "/debug", {
            onResponse(_event, response) {
              headers = Object.fromEntries(response.headers.entries());
            },
          });
        });

        await t.fetch("/");

        expect(headers?.["content-type"]).toEqual("application/json;charset=UTF-8");
      });
    });
  });
});
