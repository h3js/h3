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

const { getCookie, getChunkedCookie, getValidatedCookies, parseCookies, setChunkedCookie } =
  await import("../../src/utils/cookie.ts");
const { H3Event } = await import("../../src/event.ts");

describe("cookie performance", () => {
  beforeEach(() => {
    parseCookieSpy.mockClear();
    parseSetCookieSpy.mockClear();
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

  it("caches parsed cookies across repeated getCookie, getChunkedCookie, and parseCookies calls", () => {
    const event = new H3Event(
      new Request("http://localhost/", {
        headers: {
          cookie:
            "session=abc; theme=dark; lang=en; chunked=__chunked__2; chunked.1=hi; chunked.2=!",
        },
      }),
    );

    expect(getCookie(event, "session")).toBe("abc");
    expect(getCookie(event, "theme")).toBe("dark");
    expect(getCookie(event, "lang")).toBe("en");
    expect(getCookie(event, "missing")).toBeUndefined();
    expect(getChunkedCookie(event, "chunked")).toBe("hi!");
    expect(parseCookies(event)).toEqual({
      session: "abc",
      theme: "dark",
      lang: "en",
      chunked: "__chunked__2",
      "chunked.1": "hi",
      "chunked.2": "!",
    });
    expect(parseCookieSpy).toHaveBeenCalledTimes(1);
  });

  it("invalidates the cache when the cookie header changes mid-request", () => {
    const event = new H3Event(
      new Request("http://localhost/", {
        headers: { cookie: "session=v1; theme=light" },
      }),
    );

    expect(getCookie(event, "session")).toBe("v1");
    expect(parseCookieSpy).toHaveBeenCalledTimes(1);

    // Mutate cookie header mid-request
    event.req.headers.set("cookie", "session=v2; lang=fr");
    expect(getCookie(event, "session")).toBe("v2");
    expect(getCookie(event, "theme")).toBeUndefined();
    expect(getCookie(event, "lang")).toBe("fr");
    expect(parseCookieSpy).toHaveBeenCalledTimes(2);

    // Clear cookie header mid-request
    event.req.headers.delete("cookie");
    expect(getCookie(event, "session")).toBeUndefined();
    expect(parseCookies(event)).toEqual({});

    // Re-populate with a new value
    event.req.headers.set("cookie", "session=v3");
    expect(getCookie(event, "session")).toBe("v3");
    expect(parseCookieSpy).toHaveBeenCalledTimes(3);
  });

  it("returns a fresh null-prototype copy from parseCookies so caller mutations never poison the cache", async () => {
    const event = new H3Event(
      new Request("http://localhost/", {
        headers: { cookie: "session=abc; theme=dark" },
      }),
    );

    const first = parseCookies(event);
    expect(Object.getPrototypeOf(first)).toBeNull();
    first.session = "mutated";
    first.injected = "evil";
    delete first.theme;

    expect(getCookie(event, "session")).toBe("abc");
    expect(getCookie(event, "theme")).toBe("dark");
    expect(getCookie(event, "injected")).toBeUndefined();

    const second = parseCookies(event);
    expect(second).not.toBe(first);
    expect(second).toEqual({ session: "abc", theme: "dark" });
    expect(parseCookieSpy).toHaveBeenCalledTimes(1);

    // Mutating validator in getValidatedCookies must also not poison the cache
    await getValidatedCookies(event, (cookies) => {
      cookies.session = "validator-mutated";
      return cookies;
    });
    expect(getCookie(event, "session")).toBe("abc");
    expect(parseCookieSpy).toHaveBeenCalledTimes(1);
  });

  it("supports plain { req } events, both extensible and frozen", () => {
    const plainEvent = {
      req: new Request("http://localhost/", {
        headers: { cookie: "a=1; b=2" },
      }),
    };
    expect(getCookie(plainEvent, "a")).toBe("1");
    expect(getCookie(plainEvent, "b")).toBe("2");
    expect(Object.keys(plainEvent)).toEqual(["req"]);
    expect(parseCookieSpy).toHaveBeenCalledTimes(1);

    const frozenEvent = Object.freeze({
      req: new Request("http://localhost/", {
        headers: { cookie: "x=10; y=20" },
      }),
    });
    expect(getCookie(frozenEvent, "x")).toBe("10");
    expect(getCookie(frozenEvent, "y")).toBe("20");
    expect(parseCookies(frozenEvent)).toEqual({ x: "10", y: "20" });
  });

  it("skips parsing when the cookie header is absent or empty", () => {
    const event = new H3Event(new Request("http://localhost/"));
    expect(getCookie(event, "session")).toBeUndefined();
    expect(getChunkedCookie(event, "session")).toBeUndefined();
    const cookies = parseCookies(event);
    expect(cookies).toEqual({});
    expect(Object.getPrototypeOf(cookies)).toBeNull();
    expect(parseCookieSpy).toHaveBeenCalledTimes(0);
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
