import { beforeEach, vi } from "vitest";
import {
  H3,
  redirect,
  redirectBack,
  withBase,
  assertMethod,
  isMethod,
  getQuery,
  getRequestURL,
  getRequestHost,
  getRequestIP,
  getRequestFingerprint,
  handleCacheHeaders,
  html,
  raw,
  writeEarlyHints,
} from "../src/index.ts";
import { describeMatrix } from "./_setup.ts";

describeMatrix("utils", (t, { it, describe, expect }) => {
  describe("html", () => {
    it("can return html response", async () => {
      t.app.get("/test", () => html(raw("<h1>Hello</h1>")));
      const res1 = await t.fetch("/test");
      expect(res1.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await res1.text()).toBe("<h1>Hello</h1>");

      t.app.get("/test2", () => html` <h1>Hello</h1> `);
      const res2 = await t.fetch("/test2");
      expect(res2.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect((await res2.text()).trim()).toBe("<h1>Hello</h1>");
    });

    it("escapes interpolated values in tagged template", async () => {
      const name = `<script>alert("xss")</script>&'`;
      t.app.get("/test", () => html`<h1>Hello, ${name}!</h1>`);
      const res = await t.fetch("/test");
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await res.text()).toBe(
        "<h1>Hello, &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&amp;&#39;!</h1>",
      );
    });

    it("passes raw() values through unescaped", async () => {
      const trusted = "<b>bold</b>";
      const user = "<script>";
      t.app.get("/test", () => html`<div>${raw(trusted)}${user}</div>`);
      const res = await t.fetch("/test");
      expect(await res.text()).toBe("<div><b>bold</b>&lt;script&gt;</div>");
    });

    it("does not treat duck-typed objects as raw values", async () => {
      const spoofed = { value: "<script>alert(1)</script>" };
      t.app.get("/test", () => html`<div>${spoofed}</div>`);
      const res = await t.fetch("/test");
      expect(await res.text()).not.toContain("<script>");
    });

    it("does not accept forged raw() markers via the global symbol registry", async () => {
      // The trust marker is a module-private, unregistered symbol, so an object
      // carrying `Symbol.for("h3.rawHTML")` cannot forge trust and is escaped.
      const forged = { [Symbol.for("h3.rawHTML")]: true, value: "<b>bold</b>" };
      t.app.get("/test", () => html`<div>${forged}</div>`);
      const res = await t.fetch("/test");
      expect(await res.text()).toBe("<div>[object Object]</div>");
    });

    it("escapes plain string usage and warns once", async () => {
      (html as { _isWarned?: boolean })._isWarned = false;
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        t.app.get("/test", () => html("<p>raw & <string></p>"));
        const res = await t.fetch("/test");
        expect(await res.text()).toBe("&lt;p&gt;raw &amp; &lt;string&gt;&lt;/p&gt;");
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0][0]).toContain("html``");

        const res2 = await t.fetch("/test");
        expect(await res2.text()).toBe("&lt;p&gt;raw &amp; &lt;string&gt;&lt;/p&gt;");
        expect(warnSpy).toHaveBeenCalledTimes(1);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("does not warn for plain strings without special characters", async () => {
      (html as { _isWarned?: boolean })._isWarned = false;
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        t.app.get("/test", () => html("Hello, World!"));
        const res = await t.fetch("/test");
        expect(await res.text()).toBe("Hello, World!");
        expect(warnSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });
  });

  describe("redirect", () => {
    it("can redirect URLs", async () => {
      t.app.use(() => redirect("https://google.com"));
      const result = await t.fetch("/");
      expect(result.headers.get("location")).toBe("https://google.com");
      expect(result.headers.get("content-type")).toBe("text/html; charset=utf-8");
    });

    for (const [status, statusText] of [
      [301, "Moved Permanently"],
      [302, "Found"],
      [303, "See Other"],
      [307, "Temporary Redirect"],
      [308, "Permanent Redirect"],
      [300, ""],
    ] as const) {
      it(`uses the reason phrase of status ${status}`, async () => {
        t.app.use(() => redirect("/target", status));
        const result = await t.fetch("/");
        expect(result.status).toBe(status);
        expect(result.statusText).toBe(statusText);
      });
    }

    it("keeps an explicit statusText", async () => {
      t.app.use(() => redirect("/target", 307, "Moved Temporarily"));
      const result = await t.fetch("/");
      expect(result.statusText).toBe("Moved Temporarily");
    });

    it("keeps an explicit empty statusText", async () => {
      t.app.use(() => redirect("/target", 307, ""));
      const result = await t.fetch("/");
      expect(result.status).toBe(307);
      expect(result.statusText).toBe("");
    });

    it("escapes special characters in HTML body", async () => {
      const malicious = 'https://example.com/"><script>alert(1)</script>&foo=bar';
      t.app.use(() => redirect(malicious));
      const result = await t.fetch("/");
      expect(result.headers.get("location")).toBe(malicious);
      const body = await result.text();
      expect(body).toBe(
        `<html><head><meta http-equiv="refresh" content="0; url=https://example.com/&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;foo=bar" /></head></html>`,
      );
    });

    it("percent-encodes non-ASCII characters in location", async () => {
      t.app.use(() => redirect("/日本語?q=café&x=%20"));
      const result = await t.fetch("/");
      expect(result.status).toBe(302);
      const location = "/%E6%97%A5%E6%9C%AC%E8%AA%9E?q=caf%C3%A9&x=%20";
      expect(result.headers.get("location")).toBe(location);
      expect(await result.text()).toBe(
        `<html><head><meta http-equiv="refresh" content="0; url=${location.replaceAll("&", "&amp;")}" /></head></html>`,
      );
    });
  });

  describe("redirectBack", () => {
    it("redirects to referer pathname when same origin", async () => {
      t.app.post("/submit", (event) => redirectBack(event));
      const baseUrl = t.url || "http://localhost";
      const res = await t.fetch("/submit", {
        method: "POST",
        headers: { referer: `${baseUrl}/form` },
      });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/form");
    });

    it("strips query string from referer by default", async () => {
      t.app.post("/submit", (event) => redirectBack(event));
      const baseUrl = t.url || "http://localhost";
      const res = await t.fetch("/submit", {
        method: "POST",
        headers: { referer: `${baseUrl}/page?token=secret&action=delete` },
      });
      expect(res.headers.get("location")).toBe("/page");
    });

    it("preserves query string with allowQuery", async () => {
      t.app.post("/submit", (event) => redirectBack(event, { allowQuery: true }));
      const baseUrl = t.url || "http://localhost";
      const res = await t.fetch("/submit", {
        method: "POST",
        headers: { referer: `${baseUrl}/page?tab=settings` },
      });
      expect(res.headers.get("location")).toBe("/page?tab=settings");
    });

    it("uses fallback when referer is cross-origin", async () => {
      t.app.post("/submit", (event) => redirectBack(event, { fallback: "/home" }));
      const res = await t.fetch("/submit", {
        method: "POST",
        headers: { referer: "https://evil.com/steal" },
      });
      expect(res.headers.get("location")).toBe("/home");
    });

    it("uses fallback when no referer", async () => {
      t.app.post("/submit", (event) => redirectBack(event, { fallback: "/dashboard" }));
      const res = await t.fetch("/submit", { method: "POST" });
      expect(res.headers.get("location")).toBe("/dashboard");
    });

    it("defaults fallback to /", async () => {
      t.app.post("/submit", (event) => redirectBack(event));
      const res = await t.fetch("/submit", { method: "POST" });
      expect(res.headers.get("location")).toBe("/");
    });

    it("prevents open redirect via protocol-relative path in referer", async () => {
      t.app.post("/submit", (event) => redirectBack(event));
      const baseUrl = t.url || "http://localhost";
      const res = await t.fetch("/submit", {
        method: "POST",
        headers: { referer: `${baseUrl}//evil.com/steal` },
      });
      expect(res.headers.get("location")).not.toBe("//evil.com/steal");
      expect(res.headers.get("location")).toBe("/evil.com/steal");
    });

    it("uses fallback when referer is invalid URL", async () => {
      t.app.post("/submit", (event) => redirectBack(event, { fallback: "/safe" }));
      const res = await t.fetch("/submit", {
        method: "POST",
        headers: { referer: "not-a-valid-url" },
      });
      expect(res.headers.get("location")).toBe("/safe");
    });
  });

  describe("withBase", () => {
    it("can prefix routes", async () => {
      t.app.use(withBase("/api", (event) => Promise.resolve(event.path)));
      const result = await t.fetch("/api/test");

      expect(await result.text()).toBe("/test");
    });
    it("does nothing when not provided a base", async () => {
      t.app.use(withBase("", (event) => Promise.resolve(event.path)));
      const result = await t.fetch("/api/test");

      expect(await result.text()).toBe("/api/test");
    });
    it("rejects an empty segment after base", async () => {
      // Neither `/evil.com` (merged past `use()` guards) nor a protocol-relative
      // `//evil.com` is a safe stripped form, so the handler is never reached.
      const seen: string[] = [];
      t.app.use(withBase("/api", (event) => (seen.push(event.url.pathname), "reached")));
      const result = await t.fetch("/api//evil.com");

      expect(result.status).toBe(404);
      expect(seen).toEqual([]);
    });
    it("strips base for fetchable handlers", async () => {
      const handler = {
        prefix: "stripped:",
        fetch(req: Request) {
          const url = new URL(req.url);
          return new Response(`${this.prefix}${url.pathname}${url.search}`);
        },
      };
      t.app.use(withBase("/api/", handler));

      expect(await (await t.fetch("/api/test?q=1")).text()).toBe("stripped:/test?q=1");
      expect(await (await t.fetch("/api")).text()).toBe("stripped:/");
      expect(await (await t.fetch("/api/api/nested")).text()).toBe("stripped:/api/nested");
      expect(await (await t.fetch("/other/path")).text()).toBe("stripped:/other/path");
    });
    it("rejects an empty segment after base for fetchable handlers", async () => {
      const seen: string[] = [];
      t.app.use(
        withBase("/api", {
          fetch(req: Request) {
            seen.push(new URL(req.url).pathname);
            return new Response("reached");
          },
        }),
      );
      const result = await t.fetch("/api//evil.com");

      expect(result.status).toBe(404);
      expect(seen).toEqual([]);
    });
    it("does nothing when not provided a base for fetchable handlers", async () => {
      t.app.use(
        withBase("", {
          fetch: (req: Request) => new Response(new URL(req.url).pathname),
        }),
      );
      const result = await t.fetch("/api/test");

      expect(await result.text()).toBe("/api/test");
    });
    it("strips base for H3 instances", async () => {
      const subApp = new H3().get("/test", (event) => event.path);
      t.app.use(withBase("/api", subApp));
      const result = await t.fetch("/api/test");

      expect(await result.text()).toBe("/test");
    });
  });

  describe("getQuery", () => {
    it("can parse query params", async () => {
      t.app.get("/**", (event) => {
        const query = getQuery(event);
        expect(query).toMatchObject({
          bool: "true",
          name: "string",
          number: "1",
        });
        return "200";
      });
      const result = await t.fetch("/api/test?bool=true&name=string&number=1");

      expect(await result.text()).toBe("200");
    });
  });

  describe("getMethod", () => {
    it("can get method", async () => {
      t.app.all("/*", (event) => event.req.method);
      expect(await (await t.fetch("/api")).text()).toBe("GET");
      expect(await (await t.fetch("/api", { method: "POST" })).text()).toBe("POST");
    });
  });

  describe("getRequestHost", () => {
    it("returns host header value", async () => {
      t.app.get("/", (event) => getRequestHost(event));
      const res = await t.fetch("/");
      // In test environments, host header is set by the HTTP client
      expect(await res.text()).toBeTruthy();
    });

    // HTTP/2 requests carry the host as the `:authority` pseudo-header, which ends up only in the request url
    it.skipIf(t.target === "node")(
      "falls back to the request url without a host header",
      async () => {
        t.app.get("/", (event) => getRequestHost(event));
        const res = await t.fetch("http://example.com:3000/");
        expect(await res.text()).toBe("example.com:3000");
      },
    );

    it("uses x-forwarded-host when enabled", async () => {
      t.app.get("/", (event) => getRequestHost(event, { xForwardedHost: true }));
      const res = await t.fetch("/", {
        headers: { "x-forwarded-host": "proxy.example.com" },
      });
      expect(await res.text()).toBe("proxy.example.com");
    });

    it("uses first value from x-forwarded-host with multiple entries", async () => {
      t.app.get("/", (event) => getRequestHost(event, { xForwardedHost: true }));
      const res = await t.fetch("/", {
        headers: { "x-forwarded-host": "first.com, second.com" },
      });
      expect(await res.text()).toBe("first.com");
    });
  });

  describe("getRequestURL", () => {
    const tests = [
      "http://localhost/foo?bar=baz",
      "http://localhost\\foo",
      "http://localhost//foo",
      "http://localhost//foo//bar",
      "http://localhost//foo\\bar\\",
      "http://localhost///foo",
      "http://localhost\\\\foo",
      "http://localhost\\/foo",
      "http://localhost/\\foo",
      "http://example.com/test",
      "http://localhost:8080/test",
    ];

    beforeEach(() => {
      t.app.get("/**", (event) => {
        return getRequestURL(event, {
          xForwardedProto: true,
          xForwardedHost: true,
        }).href;
      });
    });

    for (const c of tests) {
      it(`getRequestURL(${JSON.stringify(c)})`, async () => {
        const res = await t.fetch(c);
        expect(await res.text()).toMatch(new URL(c).href);
      });
    }

    it("x-forwarded-host clears port for plain host", async () => {
      const res = await t
        .fetch("http://localhost:3000/test", {
          headers: { "x-forwarded-host": "example.com" },
        })
        .then((r) => r.text());
      expect(res).toBe("http://example.com/test");
    });

    it("x-forwarded-host preserves explicit port", async () => {
      const res = await t
        .fetch("http://localhost/test", {
          headers: { "x-forwarded-host": "example.com:8080" },
        })
        .then((r) => r.text());
      expect(res).toBe("http://example.com:8080/test");
    });

    it("x-forwarded-host with IPv6 clears port", async () => {
      const res = await t
        .fetch("http://localhost:3000/test", {
          headers: { "x-forwarded-host": "[2001:db8::1]" },
        })
        .then((r) => r.text());
      expect(res).toBe("http://[2001:db8::1]/test");
    });

    it("x-forwarded-host with IPv6 and port preserves port", async () => {
      const res = await t
        .fetch("http://localhost/test", {
          headers: { "x-forwarded-host": "[2001:db8::1]:8080" },
        })
        .then((r) => r.text());
      expect(res).toBe("http://[2001:db8::1]:8080/test");
    });

    it("ignores malformed x-forwarded-host and keeps the real authority", async () => {
      const real = await t.fetch("/test").then((r) => r.text());
      for (const host of ["bad host", "foo|bar", "user@evil.com", "example.com%"]) {
        const res = await t
          .fetch("/test", {
            headers: { host: "localhost", "x-forwarded-host": host },
          })
          .then((r) => r.text());
        expect(res, host).toBe(real);
      }
    });

    it("x-forwarded-host clears the port when only the port differs", async () => {
      const res = await t
        .fetch("http://localhost:3000/test", {
          headers: { "x-forwarded-host": "localhost" },
        })
        .then((r) => r.text());
      expect(res).toBe("http://localhost/test");
    });

    it("x-forwarded-host with an invalid port drops the real port", async () => {
      const res = await t
        .fetch("http://localhost:3000/test", {
          headers: { "x-forwarded-host": "example.com:99999" },
        })
        .then((r) => r.text());
      expect(res).toBe("http://example.com/test");
    });

    it('x-forwarded-proto: "https"', async () => {
      expect(
        await t
          .fetch("/", {
            headers: {
              "x-forwarded-proto": "https",
            },
          })
          .then((r) => r.text()),
      ).toMatch("https://localhost");

      // TODO
      // expect(
      //   await t
      //     .fetch("https://localhost/", {
      //       headers: {
      //         "x-forwarded-proto": "http",
      //       },
      //     })
      //     .then((r) => r.text()),
      // ).toMatch("http://localhost/");
    });

    it("x-forwarded-proto comma list uses first entry", async () => {
      const res = await t
        .fetch("http://localhost/test", {
          headers: { "x-forwarded-proto": "https,http" },
        })
        .then((r) => r.text());
      expect(res).toMatch(/^https:\/\//);
    });

    it("x-forwarded-proto comma list with spaces uses first entry trimmed", async () => {
      const res = await t
        .fetch("http://localhost/test", {
          headers: { "x-forwarded-proto": "https, http" },
        })
        .then((r) => r.text());
      expect(res).toMatch(/^https:\/\//);
    });
  });

  describe("getRequestIP", () => {
    it("x-forwarded-for", async () => {
      t.app.get("/", (event) => {
        return getRequestIP(event, {
          xForwardedFor: true,
        });
      });
      const res = await t.fetch("/", {
        headers: {
          "x-forwarded-for": "127.0.0.1",
        },
      });
      expect(await res.text()).toBe("127.0.0.1");
    });
    it("ports", async () => {
      t.app.get("/", (event) => {
        return getRequestIP(event, {
          xForwardedFor: true,
        });
      });
      const res = await t.fetch("/", {
        headers: {
          "x-forwarded-for": "127.0.0.1:1234",
        },
      });
      expect(await res.text()).toBe("127.0.0.1:1234");
    });
    it("ipv6", async () => {
      t.app.get("/", (event) => {
        return getRequestIP(event, {
          xForwardedFor: true,
        });
      });
      const res = await t.fetch("/", {
        headers: {
          "x-forwarded-for": "2001:0db8:85a3:0000:0000:8a2e:0370:7334",
        },
      });
      expect(await res.text()).toBe("2001:0db8:85a3:0000:0000:8a2e:0370:7334");
    });
    it("multiple ips", async () => {
      t.app.get("/", (event) => {
        return getRequestIP(event, {
          xForwardedFor: true,
        });
      });
      const res = await t.fetch("/", {
        headers: {
          "x-forwarded-for": "client , proxy1, proxy2",
        },
      });
      expect(await res.text()).toBe("client");
    });
  });

  describe("getRequestFingerprint", () => {
    it("returns an hash", async () => {
      t.app.use((event) => getRequestFingerprint(event, { xForwardedFor: true }));

      const res = await t.fetch("/", {
        headers: {
          "x-forwarded-for": "client-ip",
        },
      });
      const fingerprint = await res.text();

      // sha256 (default) is 64 chars long
      expect(fingerprint).toHaveLength(64);

      // and only uses hex chars
      expect(fingerprint).toMatch(/^[\dA-Fa-f]+$/);
    });

    it("supports stronger hash algorithms", async () => {
      t.app.use((event) => getRequestFingerprint(event, { hash: "SHA-512", xForwardedFor: true }));

      const res = await t.fetch("/", {
        headers: {
          "x-forwarded-for": "client-ip",
        },
      });
      const fingerprint = await res.text();

      expect(fingerprint).toHaveLength(128);
      expect(fingerprint).toMatch(/^[\dA-Fa-f]+$/);
    });

    it("returns the same hash every time for same request", async () => {
      t.app.use((event) => getRequestFingerprint(event, { hash: false, xForwardedFor: true }));
      for (let i = 0; i < 3; i++) {
        const res = await t.fetch("/", {
          headers: {
            "x-forwarded-for": "client-ip",
          },
        });
        expect(await res.text()).toBe("client-ip");
      }
    });

    it("returns null when all detections impossible", async () => {
      t.app.use((event) => getRequestFingerprint(event, { hash: false, ip: false }));
      expect(await (await t.fetch("/")).text()).toBe("");
    });

    it("can use path/method", async () => {
      t.app.use((event) =>
        getRequestFingerprint(event, {
          hash: false,
          ip: false,
          url: true,
          method: true,
        }),
      );

      const res = await t.fetch("/foo", { method: "POST" });

      expect(await res.text()).toMatch(/^POST\|http.+\/foo$/);
    });

    it("uses user agent when available", async () => {
      t.app.use((event) =>
        getRequestFingerprint(event, {
          hash: false,
          userAgent: true,
          xForwardedFor: true,
        }),
      );

      const res = await t.fetch("/", {
        headers: {
          "user-agent": "test-user-agent",
          "x-forwarded-for": "client-ip",
        },
      });

      expect(await res.text()).toBe("client-ip|test-user-agent");
    });

    it("keeps an empty slot for undeterminable components", async () => {
      t.app.use((event) =>
        getRequestFingerprint(event, {
          hash: false,
          ip: false,
          method: true,
          userAgent: true,
        }),
      );

      // Empty `user-agent`: the slot stays empty instead of being dropped.
      const res = await t.fetch("/", { headers: { "user-agent": "" } });

      expect(await res.text()).toBe("GET|");
    });

    it("escapes the component separator", async () => {
      t.app.use((event) =>
        getRequestFingerprint(event, {
          hash: false,
          ip: false,
          method: true,
          userAgent: true,
        }),
      );

      // A `|` inside a component cannot forge the slot structure of another request.
      const res = await t.fetch("/", {
        headers: { "user-agent": "a|b%c" },
      });

      expect(await res.text()).toBe("GET|a%7Cb%25c");
    });

    it("uses x-forwarded-for ip when header set", async () => {
      t.app.use((event) => getRequestFingerprint(event, { hash: false, xForwardedFor: true }));

      const res = await t.fetch("/", {
        headers: {
          "x-forwarded-for": "x-forwarded-for",
        },
      });

      expect(await res.text()).toBe("x-forwarded-for");
    });

    it("uses the request ip when no x-forwarded-for header set", async () => {
      t.app.use((event) => {
        Object.defineProperty(event.node?.req.socket || {}, "remoteAddress", {
          get(): any {
            return "0.0.0.0";
          },
        });
      });

      t.app.use((event) => getRequestFingerprint(event, { hash: false }));

      const res = await t.fetch("/");

      if (t.target !== "web") {
        expect(await res.text()).toMatch(/^(?:0\.0\.0\.0|127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/);
      }
    });
  });

  describe("assertMethod", () => {
    it("only allow head and post", async () => {
      t.app.all("/post", (event) => {
        assertMethod(event, "POST", true);
        return "ok";
      });
      const res405 = await t.fetch("/post");
      expect(res405.status).toBe(405);
      expect(new Set(res405.headers.get("Allow")?.split(/\s*,\s*/))).toEqual(
        new Set(["POST", "HEAD"]),
      );
      expect((await t.fetch("/post", { method: "POST" })).status).toBe(200);
      expect((await t.fetch("/post", { method: "HEAD" })).status).toBe(200);
    });

    it("sets Allow header with multiple expected methods", async () => {
      t.app.all("/multi", (event) => {
        assertMethod(event, ["GET", "POST"]);
        return "ok";
      });
      const res405 = await t.fetch("/multi", { method: "DELETE" });
      expect(res405.status).toBe(405);
      expect(new Set(res405.headers.get("Allow")?.split(/\s*,\s*/))).toEqual(
        new Set(["GET", "POST"]),
      );
    });

    // Regression: `assertMethod` compared a raw `event.req.method` against the
    // expected method, so a request that spelled the method in any other case
    // was rejected with a spurious 405. `new Request()` only normalizes the
    // fetch spec's fixed token list (DELETE/GET/HEAD/OPTIONS/POST/PUT), so
    // `patch` reaches handlers verbatim through `app.fetch()` on every runtime.
    //
    // `t.app.request()` instead of `t.fetch()`: in node mode the latter goes
    // over a real socket, and llhttp rejects an unknown-cased method token with
    // a 400 before h3 sees it. The in-process path is the one actually reachable.
    for (const method of ["PATCH", "patch", "PaTcH"]) {
      it(`allows a PATCH assertion for a request spelled ${method}`, async () => {
        t.app.all("/patch", (event) => {
          assertMethod(event, "PATCH");
          return "ok";
        });
        const res = await t.app.request("http://localhost/patch", { method });
        expect(res.status).toBe(200);
        expect(await res.text()).toBe("ok");
      });
    }

    it("still rejects a genuinely different method", async () => {
      t.app.all("/patch", (event) => {
        assertMethod(event, "PATCH");
        return "ok";
      });
      for (const method of ["POST", "post"]) {
        const res = await t.app.request("http://localhost/patch", { method });
        expect(res.status, method).toBe(405);
      }
    });
  });

  describe("isMethod", () => {
    for (const method of ["QUERY", "query", "QuErY"]) {
      it(`matches a QUERY expectation for a request spelled ${method}`, async () => {
        t.app.all("/query", (event) => String(isMethod(event, "QUERY")));
        const res = await t.app.request("http://localhost/query", { method });
        expect(await res.text()).toBe("true");
      });
    }

    it("matches a lowercase method within a list of expected methods", async () => {
      t.app.all("/list", (event) => String(isMethod(event, ["PATCH", "QUERY"])));
      const res = await t.app.request("http://localhost/list", { method: "patch" });
      expect(await res.text()).toBe("true");
    });

    it("allows an unnormalized `head` token when allowHead is set", async () => {
      let matched: boolean | undefined;
      t.app.all("/head", (event) => {
        matched = isMethod(event, "GET", true);
        return "ok";
      });
      // `new Request()` normalizes `head` to `HEAD`; force the token back to
      // model a runtime that hands h3 the method as it arrived on the wire.
      const req = new Request("http://localhost/head", { method: "HEAD" });
      Object.defineProperty(req, "method", { value: "head", configurable: true });
      await t.app.request(req);
      expect(matched).toBe(true);
    });

    it("does not match a different method", async () => {
      t.app.all("/other", (event) => String(isMethod(event, "PATCH")));
      const res = await t.app.request("http://localhost/other", { method: "post" });
      expect(await res.text()).toBe("false");
    });
  });

  describe("writeEarlyHints", () => {
    // In Node.js, native writeEarlyHints sends 103 Early Hints status,
    // so the Link header fallback is not used. Test fallback in web target only.
    it.skipIf(t.target === "node")(
      "sets Link header as fallback when native early hints not available",
      async () => {
        t.app.get("/", async (event) => {
          await writeEarlyHints(event, {
            Link: "</style.css>; rel=preload; as=style",
          });
          return "ok";
        });
        t.app.get("/multi", async (event) => {
          await writeEarlyHints(event, {
            Link: ["</style.css>; rel=preload; as=style", "</script.js>; rel=preload; as=script"],
          });
          return "ok";
        });

        const res = await t.fetch("/");
        expect(res.headers.get("Link")).toBe("</style.css>; rel=preload; as=style");

        const res2 = await t.fetch("/multi");
        expect(res2.headers.get("Link")).toBe(
          "</style.css>; rel=preload; as=style, </script.js>; rel=preload; as=script",
        );
      },
    );

    // Empty/falsy link values must be dropped on the fallback path too, so no
    // malformed empty `Link:` header is emitted (matches the Node path filter).
    it.skipIf(t.target === "node")(
      "does not set an empty Link header for falsy link values (fallback)",
      async () => {
        t.app.get("/empty-string", async (event) => {
          await writeEarlyHints(event, { link: "" });
          return "ok";
        });
        t.app.get("/mixed", async (event) => {
          await writeEarlyHints(event, { link: ["", "</a.css>; rel=preload; as=style"] });
          return "ok";
        });

        const res = await t.fetch("/empty-string");
        expect(res.headers.get("Link")).toBe(null);

        const res2 = await t.fetch("/mixed");
        expect(res2.headers.get("Link")).toBe("</a.css>; rel=preload; as=style");
      },
    );

    // Regression tests for #1383: on the Node.js native path, writeEarlyHints
    // returns without invoking its callback when the resolved `link` value is
    // missing/empty. h3 wraps that callback in a promise, so a missing callback
    // left the promise (and the request) hanging forever. These run in both web
    // and node targets; the node target is what actually exercises the fix.
    // Each handler races writeEarlyHints against a short timer and reports the
    // winner, so a hang surfaces as "timeout" instead of an assertion pass.
    const raceEarlyHints = async (
      event: Parameters<typeof writeEarlyHints>[0],
      hints: Parameters<typeof writeEarlyHints>[1],
    ) => {
      let timer: ReturnType<typeof setTimeout>;
      const result = await Promise.race([
        Promise.resolve(writeEarlyHints(event, hints)).then(() => "resolved" as const),
        new Promise<"timeout">((resolve) => {
          timer = setTimeout(() => resolve("timeout"), 500);
        }),
      ]);
      clearTimeout(timer!);
      return result;
    };

    it("resolves promptly instead of hanging with empty hints (#1383)", async () => {
      t.app.get("/", (event) => raceEarlyHints(event, {}));
      const res = await t.fetch("/");
      expect(await res.text()).toBe("resolved");
    });

    it("resolves promptly when the link hint value is empty", async () => {
      t.app.get("/empty-string", (event) => raceEarlyHints(event, { link: "" }));
      t.app.get("/empty-array", (event) => raceEarlyHints(event, { Link: [] }));

      expect(await (await t.fetch("/empty-string")).text()).toBe("resolved");
      expect(await (await t.fetch("/empty-array")).text()).toBe("resolved");
    });

    it("resolves when only a capital-cased Link key is provided", async () => {
      t.app.get("/", (event) =>
        raceEarlyHints(event, { Link: "</style.css>; rel=preload; as=style" }),
      );
      const res = await t.fetch("/");
      expect(await res.text()).toBe("resolved");
    });

    it("merges both link and Link keys without dropping values", async () => {
      t.app.get("/", (event) =>
        raceEarlyHints(event, {
          link: "</a.css>; rel=preload; as=style",
          Link: "</b.js>; rel=preload; as=script",
        }),
      );
      const res = await t.fetch("/");
      expect(await res.text()).toBe("resolved");
      // On the web fallback path both values are merged onto the `link` header.
      if (t.target === "web") {
        expect(res.headers.get("Link")).toBe(
          "</a.css>; rel=preload; as=style, </b.js>; rel=preload; as=script",
        );
      }
    });
  });

  describe("handleCacheHeaders", () => {
    it("can handle cache headers", async () => {
      t.app.use((event) => {
        handleCacheHeaders(event, {
          maxAge: 60,
          modifiedTime: new Date("2021-01-01"),
        });
        return "ok";
      });
      const res = await t.fetch("/");
      expect(res.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=60");
      expect(res.headers.get("last-modified")).toBe("Fri, 01 Jan 2021 00:00:00 GMT");
      expect(await res.text()).toBe("ok");
    });

    it("can handle cache headers with etag", async () => {
      t.app.use((event) => {
        handleCacheHeaders(event, {
          maxAge: 60,
          etag: "123",
        });
        return "ok";
      });
      const res = await t.fetch("/");
      expect(res.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=60");
      expect(res.headers.get("etag")).toBe("123");
      expect(await res.text()).toBe("ok");
    });

    it("can handle cache headers with if-none-match", async () => {
      t.app.use((event) => {
        handleCacheHeaders(event, {
          maxAge: 60,
          etag: "123",
        });
        return "ok";
      });
      const res = await t.fetch("/", {
        headers: {
          "if-none-match": "123",
        },
      });
      expect(res.status).toBe(304);
    });

    for (const method of ["GET", "HEAD", "QUERY", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const cacheable = method === "GET" || method === "HEAD" || method === "QUERY";

      for (const etag of ['"v1"', 'W/"v1"', "*"]) {
        it(`handles ${method} with the correct status for If-None-Match: ${etag}`, async () => {
          const handler = vi.fn(() => "ok");
          t.app.use((event) => {
            if (handleCacheHeaders(event, { etag: '"v1"' })) return null;
            return handler();
          });
          const res = await t.fetch("/", {
            method,
            headers: { "if-none-match": etag },
          });
          const matchedStatus = cacheable ? 304 : 412;
          expect(res.status).toBe(method === "OPTIONS" ? 200 : matchedStatus);
          expect(await res.text()).toBe(method === "OPTIONS" ? "ok" : "");
          expect(handler).toHaveBeenCalledTimes(method === "OPTIONS" ? 1 : 0);
        });
      }

      it(`continues ${method} when If-None-Match does not match`, async () => {
        const handler = vi.fn(() => "ok");
        t.app.use((event) => {
          if (
            handleCacheHeaders(event, {
              etag: '"v2"',
              modifiedTime: new Date("2021-01-01"),
            })
          ) {
            return null;
          }
          return handler();
        });
        const res = await t.fetch("/", {
          method,
          headers: {
            "if-none-match": '"v1"',
            "if-modified-since": "Fri, 01 Jan 2021 00:00:00 GMT",
          },
        });
        expect(res.status).toBe(200);
        expect(await res.text()).toBe(method === "HEAD" ? "" : "ok");
        expect(handler).toHaveBeenCalledOnce();
      });

      it(`only evaluates If-Modified-Since for retrieval methods: ${method}`, async () => {
        const handler = vi.fn(() => "ok");
        t.app.use((event) => {
          if (handleCacheHeaders(event, { modifiedTime: new Date("2021-01-01") })) return null;
          return handler();
        });
        const res = await t.fetch("/", {
          method,
          headers: { "if-modified-since": "Fri, 01 Jan 2021 00:00:00 GMT" },
        });
        expect(res.status).toBe(cacheable ? 304 : 200);
        expect(await res.text()).toBe(cacheable ? "" : "ok");
        expect(handler).toHaveBeenCalledTimes(cacheable ? 0 : 1);
      });
    }

    it("uses the If-None-Match override for POST preconditions", async () => {
      t.app.use((event) => {
        if (
          handleCacheHeaders(event, {
            etag: '"v1"',
            ifNoneMatch: '"v1"',
          })
        ) {
          return null;
        }
        return "ok";
      });
      const res = await t.fetch("/", {
        method: "POST",
        headers: { "if-none-match": '"v2"' },
      });
      expect(res.status).toBe(412);
      expect(await res.text()).toBe("");
    });

    it("ignores the If-Modified-Since override for POST", async () => {
      t.app.use((event) => {
        if (
          handleCacheHeaders(event, {
            modifiedTime: new Date("2021-01-01"),
            ifModifiedSince: "Fri, 01 Jan 2021 00:00:00 GMT",
          })
        ) {
          return null;
        }
        return "ok";
      });
      const res = await t.fetch("/", { method: "POST" });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("ok");
    });

    it("omits cache directives from a 412 but keeps validators", async () => {
      t.app.use((event) => {
        event.res.headers.set("cache-control", "no-store");
        if (
          handleCacheHeaders(event, {
            etag: '"v1"',
            maxAge: 3600,
            modifiedTime: new Date("2021-01-01"),
          })
        ) {
          return null;
        }
        return "ok";
      });
      const res = await t.fetch("/", {
        method: "PUT",
        headers: { "if-none-match": "*" },
      });
      expect(res.status).toBe(412);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("etag")).toBe('"v1"');
      expect(res.headers.get("last-modified")).toBe("Fri, 01 Jan 2021 00:00:00 GMT");
    });

    it("can handle cache headers with if-modified-since", async () => {
      t.app.use((event) => {
        handleCacheHeaders(event, {
          maxAge: 60,
          modifiedTime: new Date("2021-01-01"),
        });
        return "ok";
      });
      const res = await t.fetch("/", {
        headers: {
          "if-modified-since": "Fri, 01 Jan 2021 00:00:00 GMT",
        },
      });
      expect(res.status).toBe(304);
    });

    it("ignores an if-modified-since that is not a valid HTTP-date (RFC 9110 §13.1.3)", async () => {
      t.app.use((event) => {
        if (handleCacheHeaders(event, { modifiedTime: new Date("2021-01-01") })) {
          return null;
        }
        return "ok";
      });
      const fetchWith = (value: string) =>
        t.fetch("/", { headers: { "if-modified-since": value } });

      // `Date.parse` accepts these, but they are not HTTP-dates.
      for (const value of [
        "2099-01-01",
        "2099-01-01T00:00:00.000Z",
        "2099",
        "January 1, 2099",
        "Thu, 01 Jan 2099 00:00:00 +0100",
        // Not a calendar date: `Date.parse` rolls it over to March.
        "Tue, 31 Feb 2099 00:00:00 GMT",
      ]) {
        const res = await fetchWith(value);
        expect(res.status, value).toBe(200);
        expect(await res.text(), value).toBe("ok");
      }

      // Every HTTP-date format is still honored (RFC 9110 §5.6.7).
      for (const value of [
        "Thu, 01 Jan 2099 00:00:00 GMT",
        "Thursday, 01-Jan-37 00:00:00 GMT",
        "Thu Jan  1 00:00:00 2099",
      ]) {
        expect((await fetchWith(value)).status, value).toBe(304);
      }
      expect((await fetchWith("Wed, 01 Jan 2020 00:00:00 GMT")).status).toBe(200);
    });

    it("returns 304 when if-none-match is a comma-separated list containing the etag", async () => {
      t.app.use((event) => {
        handleCacheHeaders(event, {
          maxAge: 60,
          etag: '"v2"',
        });
        return "ok";
      });
      const res = await t.fetch("/", {
        headers: {
          // RFC 7232 §3.2: the field-value is a list of entity-tags
          "if-none-match": '"v1", "v2"',
        },
      });
      expect(res.status).toBe(304);
    });

    it("handles modifiedTime with milliseconds correctly", async () => {
      t.app.use((event) => {
        handleCacheHeaders(event, {
          modifiedTime: new Date("2021-01-01T00:00:00.500Z"),
        });
        return "ok";
      });
      const res = await t.fetch("/", {
        headers: {
          "if-modified-since": "Fri, 01 Jan 2021 00:00:00 GMT",
        },
      });
      expect(res.status).toBe(304);
    });

    it("does not force `public` when explicit cacheControls are provided (#1442, #1453)", async () => {
      t.app.use((event) => {
        handleCacheHeaders(event, {
          maxAge: 60,
          cacheControls: ["private"],
        });
        return "ok";
      });
      const res = await t.fetch("/");
      // `private` responses must not carry the shared-cache `s-maxage` directive (#1454).
      expect(res.headers.get("cache-control")).toBe("private, max-age=60");
    });

    it("keeps `public` when explicit cacheControls do not set visibility (#1454)", async () => {
      t.app.use((event) => {
        handleCacheHeaders(event, {
          cacheControls: ["must-revalidate"],
        });
        return "ok";
      });
      // A shared cache needs `public` to store authenticated responses (RFC 9111 §3.5),
      // so it must survive alongside non-visibility directives like `must-revalidate`.
      const res = await t.fetch("/");
      expect(res.headers.get("cache-control")).toBe("public, must-revalidate");
    });

    it("omits `s-maxage` when `no-store` is set (#1454)", async () => {
      t.app.use((event) => {
        handleCacheHeaders(event, {
          maxAge: 60,
          cacheControls: ["no-store"],
        });
        return "ok";
      });
      const res = await t.fetch("/");
      expect(res.headers.get("cache-control")).toBe("no-store, max-age=60");
    });

    it("treats an empty `if-none-match` as absent so `if-modified-since` still applies (#1454)", async () => {
      t.app.use((event) => {
        if (
          handleCacheHeaders(event, {
            modifiedTime: new Date("2021-01-01"),
          })
        ) {
          return null;
        }
        return "ok";
      });
      const res = await t.fetch("/", {
        headers: {
          "if-none-match": "",
          "if-modified-since": "Fri, 01 Jan 2021 00:00:00 GMT",
        },
      });
      expect(res.status).toBe(304);
    });

    it("ignores if-modified-since when if-none-match is present (RFC 9110 §13.1.3, #1453)", async () => {
      t.app.use((event) => {
        if (
          handleCacheHeaders(event, {
            etag: '"v2"',
            modifiedTime: new Date("2021-01-01"),
          })
        ) {
          return null;
        }
        return "ok";
      });
      // The ETag does not match, so If-Modified-Since must be ignored and a 200
      // returned even though the resource was not modified since that date.
      const res = await t.fetch("/", {
        headers: {
          "if-none-match": '"v1"',
          "if-modified-since": "Fri, 01 Jan 2021 00:00:00 GMT",
        },
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("ok");
    });

    it("matches etag using weak comparison and wildcard (#1453)", async () => {
      t.app.use((event) => {
        handleCacheHeaders(event, { etag: '"v2"' });
        return "ok";
      });
      const weak = await t.fetch("/", {
        headers: { "if-none-match": 'W/"v2"' },
      });
      expect(weak.status).toBe(304);

      const wildcard = await t.fetch("/", {
        headers: { "if-none-match": "*" },
      });
      expect(wildcard.status).toBe(304);
    });

    it("detects `private` when bundled into a single cacheControls entry (#1454)", async () => {
      t.app.use((event) => {
        handleCacheHeaders(event, {
          maxAge: 60,
          cacheControls: ["max-age=30, private"],
        });
        return "ok";
      });
      // A combined directive string must still be recognized as private so no
      // contradictory `public`/`s-maxage` is added for a personalized response.
      const res = await t.fetch("/");
      expect(res.headers.get("cache-control")).toBe("max-age=30, private, max-age=60");
    });

    const directiveCases = [
      {
        name: "ignores `private` inside a quoted argument",
        cacheControls: ['x="a, private, b"'],
        expected: 'public, x="a, private, b", max-age=60, s-maxage=60',
      },
      {
        name: "ignores `public` inside a quoted argument",
        cacheControls: ['x="a, public, b"'],
        expected: 'public, x="a, public, b", max-age=60, s-maxage=60',
      },
      {
        name: "reads an escaped quote as part of the quoted argument",
        cacheControls: ['x="a\\", private, b"'],
        expected: 'public, x="a\\", private, b", max-age=60, s-maxage=60',
      },
      {
        name: "reads an unclosed quote up to the end of the value",
        cacheControls: ['x="a, private'],
        expected: 'public, x="a, private, max-age=60, s-maxage=60',
      },
      {
        name: "detects `private` with a quoted argument",
        cacheControls: ['private="set-cookie"'],
        expected: 'private="set-cookie", max-age=60',
      },
    ];

    for (const { name, cacheControls, expected } of directiveCases) {
      it(name, async () => {
        t.app.use((event) => {
          handleCacheHeaders(event, { maxAge: 60, cacheControls });
          return "ok";
        });

        const res = await t.fetch("/");

        expect(res.headers.get("cache-control")).toBe(expected);
      });
    }

    it("matches a quoted etag whose value contains a comma (#1454)", async () => {
      t.app.use((event) => {
        handleCacheHeaders(event, { etag: '"a,b"' });
        return "ok";
      });
      const res = await t.fetch("/", {
        headers: { "if-none-match": '"a,b"' },
      });
      expect(res.status).toBe(304);
    });
  });
});
