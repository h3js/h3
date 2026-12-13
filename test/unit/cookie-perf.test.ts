import { beforeEach, describe, expect, it, vi } from "vitest";

const parseCookieSpy = vi.hoisted(() => vi.fn());
const parseSetCookieSpy = vi.hoisted(() => vi.fn());

vi.mock("cookie-es", async (importOriginal) => {
  const actual = await importOriginal<typeof import("cookie-es")>();
  return {
    ...actual,
    parseCookie: parseCookieSpy.mockImplementation(actual.parseCookie),
    parseSetCookie: parseSetCookieSpy.mockImplementation(actual.parseSetCookie),
  };
});

const { getCookie, getChunkedCookie, parseCookies, setChunkedCookie } =
  await import("../../src/utils/cookie.ts");
const { H3Event } = await import("../../src/event.ts");

describe("cookie performance", () => {
  beforeEach(() => {
    parseCookieSpy.mockClear();
    parseSetCookieSpy.mockClear();
  });

  it("parses the request cookie header once across repeated getCookie and parseCookies calls", () => {
    const event = new H3Event(
      new Request("http://localhost/", {
        headers: {
          cookie: "a=1; b=2; c=3",
        },
      }),
    );

    expect(getCookie(event, "a")).toBe("1");
    expect(getCookie(event, "b")).toBe("2");
    expect(getCookie(event, "missing")).toBeUndefined();
    expect(parseCookies(event)).toEqual({ a: "1", b: "2", c: "3" });
    expect(parseCookieSpy).toHaveBeenCalledTimes(1);
  });

  it("invalidates the cache when the cookie header changes mid-request", () => {
    const event = new H3Event(
      new Request("http://localhost/", {
        headers: {
          cookie: "a=1; b=2",
        },
      }),
    );

    expect(getCookie(event, "a")).toBe("1");
    event.req.headers.set("cookie", "a=2; c=3");
    expect(getCookie(event, "a")).toBe("2");
    expect(getCookie(event, "b")).toBeUndefined();
    expect(getCookie(event, "c")).toBe("3");

    event.req.headers.delete("cookie");
    expect(getCookie(event, "a")).toBeUndefined();
    expect(parseCookieSpy).toHaveBeenCalledTimes(3);
  });

  it("does not allow mutations of parseCookies() result to corrupt cached values", () => {
    const event = new H3Event(
      new Request("http://localhost/", {
        headers: {
          cookie: "a=1; b=2",
        },
      }),
    );

    const parsed = parseCookies(event);
    expect(Object.getPrototypeOf(parsed)).toBeNull();
    parsed.a = "mutated";
    delete parsed.b;
    parsed.injected = "bad";

    expect(getCookie(event, "a")).toBe("1");
    expect(getCookie(event, "b")).toBe("2");
    expect(getCookie(event, "injected")).toBeUndefined();
    const reparsed = parseCookies(event);
    expect(reparsed).not.toBe(parsed);
    expect(reparsed).toEqual({ a: "1", b: "2" });
    expect(parseCookieSpy).toHaveBeenCalledTimes(1);
  });

  it("isolates cache across Object.create(), shallow clones, restrictive Proxies, and prototype keys", () => {
    const parent = Object.freeze({
      req: new Request("http://localhost/", {
        headers: { cookie: "a=1; __proto__=safe; constructor=safe2" },
      }),
    });
    // Also test an initially extensible parent frozen after caching.
    const cachedParent = {
      req: new Request("http://localhost/", {
        headers: { cookie: "a=1" },
      }),
    };
    expect(getCookie(cachedParent, "a")).toBe("1");
    Object.freeze(cachedParent);

    const derived = Object.create(cachedParent, {
      req: {
        value: new Request("http://localhost/", {
          headers: { cookie: "a=2" },
        }),
        enumerable: true,
        configurable: true,
        writable: true,
      },
    }) as typeof cachedParent;
    expect(getCookie(derived, "a")).toBe("2");
    expect(getCookie(derived, "a")).toBe("2");
    expect(getCookie(cachedParent, "a")).toBe("1");

    const cloned = {
      ...cachedParent,
      req: new Request("http://localhost/", {
        headers: { cookie: "a=3" },
      }),
    };
    expect(getCookie(cloned, "a")).toBe("3");

    const readonlyProxy = new Proxy(
      {
        req: new Request("http://localhost/", {
          headers: { cookie: "p=1" },
        }),
      },
      {
        set: () => false,
        defineProperty: () => false,
      },
    );
    expect(getCookie(readonlyProxy, "p")).toBe("1");
    expect(getCookie(readonlyProxy, "p")).toBe("1");

    expect(getCookie(parent, "__proto__")).toBe("safe");
    expect(getCookie(parent, "constructor")).toBe("safe2");
    expect(parseCookies(parent)["__proto__"]).toBe("safe");
    expect(parseCookieSpy).toHaveBeenCalledTimes(8);
  });

  it("supports plain { req } objects and skips caching on non-extensible events", () => {
    const plain = {
      req: new Request("http://localhost/", {
        headers: { cookie: "a=1; b=2" },
      }),
    };
    expect(getCookie(plain, "a")).toBe("1");
    expect(getCookie(plain, "b")).toBe("2");
    expect(parseCookieSpy).toHaveBeenCalledTimes(1);

    const frozen = Object.freeze({
      req: new Request("http://localhost/", {
        headers: { cookie: "a=1; b=2" },
      }),
    });
    expect(getCookie(frozen, "a")).toBe("1");
    expect(parseCookies(frozen)).toEqual({ a: "1", b: "2" });
    expect(parseCookieSpy).toHaveBeenCalledTimes(3);

    const frozenLater = {
      req: new Request("http://localhost/", {
        headers: { cookie: "a=1" },
      }),
    };
    expect(getCookie(frozenLater, "a")).toBe("1");
    Object.freeze(frozenLater);
    frozenLater.req.headers.set("cookie", "a=2");
    expect(getCookie(frozenLater, "a")).toBe("2");
    expect(parseCookieSpy).toHaveBeenCalledTimes(5);
  });

  it("parses the request cookie header once when reading chunked cookies", () => {
    const event = new H3Event(
      new Request("http://localhost/", {
        headers: {
          cookie: [
            "session=__chunked__3",
            "session.1=alpha",
            "session.2=beta",
            "session.3=gamma",
          ].join("; "),
        },
      }),
    );

    expect(getChunkedCookie(event, "session")).toBe("alphabetagamma");
    expect(parseCookieSpy).toHaveBeenCalledTimes(1);
  });

  it("does not reparse existing set-cookie headers when appending unique chunks", () => {
    const event = new H3Event(new Request("http://localhost/"));

    setChunkedCookie(event, "session", "abcdefghij", {
      chunkMaxLength: 3,
    });

    expect(event.res.headers.getSetCookie()).toEqual([
      "session=__chunked__4; Path=/",
      "session.1=abc; Path=/",
      "session.2=def; Path=/",
      "session.3=ghi; Path=/",
      "session.4=j; Path=/",
    ]);
    expect(parseSetCookieSpy).toHaveBeenCalledTimes(0);
  });
});
