import { describe, expect, it } from "vitest";
import { requestWithURL, requestWithBaseURL, toRequest } from "../../src/utils/request.ts";
import { getRequestHost, getRequestProtocol, getRequestURL } from "../../src/index.ts";
import type { ServerRequest } from "srvx";

// Minimal fake HTTPEvent for unit-testing getRequestProtocol without a live server
function makeEvent(headers: Record<string, string>, url = "http://localhost/test") {
  const req = new Request(url, { headers });
  return { req } as any;
}

describe("requestWithURL", () => {
  const original = new Request("http://example.com/base/path", {
    method: "POST",
    headers: { "x-test": "value" },
    body: "hello",
  });

  it("overrides url", () => {
    const proxied = requestWithURL(original, "http://example.com/path");
    expect(proxied.url).toBe("http://example.com/path");
  });

  it("preserves original url on source request", () => {
    requestWithURL(original, "http://example.com/path");
    expect(original.url).toBe("http://example.com/base/path");
  });

  it("preserves method", () => {
    const proxied = requestWithURL(original, "http://example.com/path");
    expect(proxied.method).toBe("POST");
  });

  it("preserves headers", () => {
    const proxied = requestWithURL(original, "http://example.com/path");
    expect(proxied.headers.get("x-test")).toBe("value");
  });

  it("shadows the runtime-parsed _url of the source request", () => {
    const target = new Request("http://example.com/base/path");
    (target as any)._url = new URL("http://example.com/base/path");
    const proxied = requestWithURL(target, "http://example.com/path");
    expect((proxied as any)._url).toBeUndefined();
  });

  it("is instanceof Request", () => {
    const proxied = requestWithURL(original, "http://example.com/path");
    expect(proxied instanceof Request).toBe(true);
  });

  it("does not leak Object.prototype through the memo cache", () => {
    const proxied = requestWithURL(original, "http://example.com/path");
    expect(proxied.constructor).toBe(original.constructor);
    expect(proxied.constructor.name).toBe("Request");
    expect((proxied as any).__proto__).toBe(Object.getPrototypeOf(original));
  });

  it("does not memoize bodyUsed", async () => {
    const req = new Request("http://example.com/base/path", { method: "POST", body: "hello" });
    const proxied = requestWithURL(req, "http://example.com/path");
    expect(proxied.bodyUsed).toBe(false);
    await proxied.text();
    expect(proxied.bodyUsed).toBe(true);
  });

  it("invalidates the memo cache on write", () => {
    const req = new Request("http://example.com/base/path");
    const proxied = requestWithURL(req, "http://example.com/path");
    expect(proxied.context).toBeUndefined();
    proxied.context = { foo: "bar" };
    expect(proxied.context).toEqual({ foo: "bar" });
    expect((req as ServerRequest).context).toEqual({ foo: "bar" });
    // the url override survives writes to other props
    expect(proxied.url).toBe("http://example.com/path");
  });

  it("clone() works and keeps overridden url", () => {
    const proxied = requestWithURL(original, "http://example.com/path");
    const cloned = proxied.clone();
    expect(cloned.url).toBe("http://example.com/path");
    expect(cloned.method).toBe("POST");
    expect(cloned.headers.get("x-test")).toBe("value");
    expect(cloned instanceof Request).toBe(true);
    expect(cloned.clone().url).toBe("http://example.com/path");
  });

  it("clone() tees the body of the source request", async () => {
    const req = new Request("http://example.com/base/path", { method: "POST", body: "hello" });
    const proxied = requestWithURL(req, "http://example.com/path");
    const cloned = proxied.clone();
    expect(await cloned.text()).toBe("hello");
    expect(cloned.bodyUsed).toBe(true);
    expect(proxied.bodyUsed).toBe(false);
    expect(await proxied.text()).toBe("hello");
  });

  it("does not add clone() to a target without one", () => {
    const proxied = requestWithURL(
      { url: "http://example.com/base" } as any,
      "http://example.com/",
    );
    expect(proxied.clone).toBeUndefined();
  });

  it("clone() throws once the body is used", async () => {
    const req = new Request("http://example.com/base/path", { method: "POST", body: "hello" });
    const proxied = requestWithURL(req, "http://example.com/path");
    await proxied.text();
    expect(() => proxied.clone()).toThrow(TypeError);
  });

  it("preserves non-configurable non-writable own function properties", () => {
    const req = new Request("http://example.com/a");
    const calls: Promise<unknown>[] = [];
    const waitUntil = (promise: Promise<unknown>) => {
      calls.push(promise);
    };
    Object.defineProperties(req, { waitUntil: { value: waitUntil } });

    const proxied = requestWithURL(req, "http://example.com/b");
    expect(proxied.waitUntil).toBe(waitUntil);
    const task = Promise.resolve("done");
    proxied.waitUntil!(task);
    expect(calls).toEqual([task]);
  });

  it("still binds configurable own function properties to target", () => {
    const req = new Request("http://example.com/a");
    Object.defineProperty(req, "getSelf", {
      value() {
        return this;
      },
      configurable: true,
    });

    const proxied = requestWithURL(req, "http://example.com/b") as ServerRequest & {
      getSelf: () => unknown;
    };
    expect(proxied.getSelf()).toBe(req);
  });
});

describe("requestWithBaseURL", () => {
  const original = new Request("http://example.com/base/path?q=1", {
    method: "POST",
    headers: { "x-test": "value" },
    body: "hello",
  });

  it("strips base from pathname", () => {
    const proxied = requestWithBaseURL(original, "/base");
    expect(proxied.url).toBe("http://example.com/path?q=1");
  });

  it("returns / when pathname equals base", () => {
    const req = new Request("http://example.com/base");
    const proxied = requestWithBaseURL(req, "/base");
    expect(new URL(proxied.url).pathname).toBe("/");
  });

  it("preserves query string", () => {
    const proxied = requestWithBaseURL(original, "/base");
    expect(new URL(proxied.url).search).toBe("?q=1");
  });

  it("preserves method and headers", () => {
    const proxied = requestWithBaseURL(original, "/base");
    expect(proxied.method).toBe("POST");
    expect(proxied.headers.get("x-test")).toBe("value");
  });

  it("is instanceof Request", () => {
    const proxied = requestWithBaseURL(original, "/base");
    expect(proxied instanceof Request).toBe(true);
  });

  it("collapses leading slashes after stripping base", () => {
    // Otherwise `/base//evil.com` strips to `//evil.com`, a protocol-relative
    // pathname a downstream redirect could turn into a `//host` open redirect.
    const req = new Request("http://example.com/base//evil.com");
    const proxied = requestWithBaseURL(req, "/base");
    expect(new URL(proxied.url).pathname).toBe("/evil.com");
  });

  it("leaves pathname untouched when base does not match", () => {
    const req = new Request("http://example.com/other/path");
    const proxied = requestWithBaseURL(req, "/base");
    expect(new URL(proxied.url).pathname).toBe("/other/path");
  });
});

describe("getRequestProtocol", () => {
  it("ignores x-forwarded-proto by default (spoofed https)", () => {
    const event = makeEvent({ "x-forwarded-proto": "https" }, "http://localhost/test");
    expect(getRequestProtocol(event)).toBe("http");
  });

  it("returns https for plain x-forwarded-proto: https when enabled", () => {
    const event = makeEvent({ "x-forwarded-proto": "https" });
    expect(getRequestProtocol(event, { xForwardedProto: true })).toBe("https");
  });

  it("returns http for plain x-forwarded-proto: http when enabled", () => {
    const event = makeEvent({ "x-forwarded-proto": "http" });
    expect(getRequestProtocol(event, { xForwardedProto: true })).toBe("http");
  });

  it("returns first entry of comma-list x-forwarded-proto (https,http) when enabled", () => {
    const event = makeEvent({ "x-forwarded-proto": "https,http" });
    expect(getRequestProtocol(event, { xForwardedProto: true })).toBe("https");
  });

  it("returns first entry of comma-list x-forwarded-proto with spaces (https, http) when enabled", () => {
    const event = makeEvent({ "x-forwarded-proto": "https, http" });
    expect(getRequestProtocol(event, { xForwardedProto: true })).toBe("https");
  });

  it("ignores x-forwarded-proto when xForwardedProto is false", () => {
    const event = makeEvent({ "x-forwarded-proto": "https" }, "http://localhost/test");
    expect(getRequestProtocol(event, { xForwardedProto: false })).toBe("http");
  });
});

describe("toRequest", () => {
  it("uses a plain host header for the synthesized authority", () => {
    const req = toRequest("/api/data", { headers: { host: "example.com:3000" } });
    const url = new URL(req.url);
    expect(url.host).toBe("example.com:3000");
    expect(url.pathname).toBe("/api/data");
  });

  it("defaults to localhost without a host header", () => {
    expect(new URL(toRequest("/api/data").url).host).toBe("localhost");
  });

  it("keeps a host header from injecting a path", () => {
    for (const host of ["x/../admin", String.raw`x\..\admin`, "x?y", "x#y"]) {
      const url = new URL(toRequest("/api/data", { headers: { host } }).url);
      expect(url.pathname).toBe("/api/data");
      expect(url.host).toBe("localhost");
    }
  });

  it("keeps a host header from hijacking the authority with userinfo", () => {
    const url = new URL(toRequest("/api/data", { headers: { host: "evil.com@internal" } }).url);
    expect(url.host).toBe("localhost");
    expect(url.username).toBe("");
  });

  it("ignores x-forwarded-proto", () => {
    const req = toRequest("/api/data", {
      headers: { host: "example.com", "x-forwarded-proto": "https" },
    });
    expect(new URL(req.url).protocol).toBe("http:");
  });

  it("keeps a protocol-relative path out of the authority", () => {
    const url = new URL(toRequest("//evil.com/api", { headers: { host: "example.com" } }).url);
    expect(url.host).toBe("example.com");
    expect(url.pathname).toBe("//evil.com/api");
  });
});

describe("getRequestHost", () => {
  it("prefers the host header over the request url", () => {
    const event = makeEvent({ host: "example.com" }, "http://localhost/test");
    expect(getRequestHost(event)).toBe("example.com");
  });

  it("falls back to the request url host without a host header (HTTP/2)", () => {
    const event = makeEvent({}, "https://example.com:3000/test");
    expect(getRequestHost(event)).toBe("example.com:3000");
  });

  it("ignores x-forwarded-host in the fallback unless enabled", () => {
    const event = makeEvent({ "x-forwarded-host": "evil.com" }, "https://example.com/test");
    expect(getRequestHost(event)).toBe("example.com");
    expect(getRequestHost(event, { xForwardedHost: true })).toBe("evil.com");
  });

  it("returns an empty string when the request url cannot be parsed", () => {
    const event = { req: { url: "/test", headers: new Headers() } } as any;
    expect(getRequestHost(event)).toBe("");
  });

  it("does not depend on URL.parse (missing before Node.js 22.1)", () => {
    const urlParse = URL.parse;
    // @ts-expect-error simulate a runtime without URL.parse
    delete URL.parse;
    try {
      const event = makeEvent({}, "https://example.com:3000/test");
      expect(getRequestHost(event)).toBe("example.com:3000");
    } finally {
      URL.parse = urlParse;
    }
  });
});

describe("getRequestURL", () => {
  it("updates port when x-forwarded-host is an expanded IPv6 form of the current host", () => {
    const event = makeEvent(
      { "x-forwarded-host": "[0:0:0:0:0:0:0:1]:8080" },
      "http://[::1]:3000/test",
    );
    expect(getRequestURL(event, { xForwardedHost: true }).href).toBe("http://[::1]:8080/test");
  });

  it("clears port when x-forwarded-host is an expanded IPv6 form of the current host without a port", () => {
    const event = makeEvent({ "x-forwarded-host": "[0:0:0:0:0:0:0:1]" }, "http://[::1]:3000/test");
    expect(getRequestURL(event, { xForwardedHost: true }).href).toBe("http://[::1]/test");
  });

  it("updates port when x-forwarded-host is an IDN form of the current punycode host", () => {
    const event = makeEvent(
      { "x-forwarded-host": "bücher.example:8080" },
      "http://xn--bcher-kva.example:3000/test",
    );
    expect(getRequestURL(event, { xForwardedHost: true }).href).toBe(
      "http://xn--bcher-kva.example:8080/test",
    );
  });

  it("keeps the original authority when x-forwarded-host is malformed", () => {
    const event = makeEvent({ "x-forwarded-host": "bad host:8080" }, "http://[::1]:3000/test");
    expect(getRequestURL(event, { xForwardedHost: true }).href).toBe("http://[::1]:3000/test");
  });
});
