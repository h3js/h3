import { describe, expect, it } from "vitest";
import { H3Event, handleCacheHeaders } from "../../src/index.ts";
import { isPreconditionFailed, matchETagStrong } from "../../src/utils/internal/cache.ts";

describe("handleCacheHeaders", () => {
  for (const method of ["OPTIONS", "TRACE", "CONNECT"]) {
    for (const override of [false, true]) {
      it(`ignores conditional headers for ${method} (override: ${override})`, () => {
        const req = new Request("http://localhost/", {
          headers: override
            ? {}
            : {
                "if-none-match": '"v1"',
                "if-modified-since": "Fri, 01 Jan 2021 00:00:00 GMT",
              },
        });
        Object.defineProperty(req, "method", { value: method });
        const event = new H3Event(req);
        event.res.status = 202;
        const stop = handleCacheHeaders(event, {
          etag: '"v1"',
          modifiedTime: new Date("2021-01-01"),
          ifNoneMatch: override ? '"v1"' : undefined,
          ifModifiedSince: override ? "Fri, 01 Jan 2021 00:00:00 GMT" : undefined,
        });
        expect(stop).toBe(false);
        expect(event.res.status).toBe(202);
        expect(event.res.headers.get("etag")).toBe('"v1"');
        expect(event.res.headers.get("last-modified")).toBe("Fri, 01 Jan 2021 00:00:00 GMT");
        expect(event.res.headers.get("cache-control")).toBe("public");
      });
    }
  }
});

describe("matchETagStrong", () => {
  it("matches wildcard regardless of etag presence or weakness", () => {
    expect(matchETagStrong("*", undefined)).toBe(true);
    expect(matchETagStrong(" * ", 'W/"v1"')).toBe(true);
    expect(matchETagStrong("*", '"v1"')).toBe(true);
  });

  it("matches strong tags and rejects weak or missing tags", () => {
    expect(matchETagStrong('"v1"', '"v1"')).toBe(true);
    expect(matchETagStrong('"v0", "v1"', '"v1"')).toBe(true);
    expect(matchETagStrong('"a,b", "c"', '"a,b"')).toBe(true);
    expect(matchETagStrong('""', '""')).toBe(true);

    expect(matchETagStrong('W/"v1"', '"v1"')).toBe(false);
    expect(matchETagStrong('"v1"', 'W/"v1"')).toBe(false);
    expect(matchETagStrong('W/"v1"', 'W/"v1"')).toBe(false);
    expect(matchETagStrong("w/123", "w/123")).toBe(false);
    expect(matchETagStrong('"v1"', undefined)).toBe(false);
    expect(matchETagStrong("", '"v1"')).toBe(false);
  });
});

describe("isPreconditionFailed", () => {
  const lastModified = new Date("2023-11-14T22:13:20.000Z");

  it("evaluates If-Match first and ignores If-Unmodified-Since when If-Match is present", () => {
    expect(
      isPreconditionFailed(
        new Headers({
          "if-match": '"v1"',
          "if-unmodified-since": "Tue, 14 Nov 2023 22:13:19 GMT",
        }),
        { etag: '"v1"', lastModified },
      ),
    ).toBe(false);

    expect(
      isPreconditionFailed(
        new Headers({
          "if-match": '"v2"',
          "if-unmodified-since": "Tue, 14 Nov 2023 22:13:21 GMT",
        }),
        { etag: '"v1"', lastModified },
      ),
    ).toBe(true);
  });

  it("evaluates If-Unmodified-Since across RFC 9110 §5.6.7 HTTP-date formats and ignores invalid dates", () => {
    expect(
      isPreconditionFailed(
        new Headers({ "if-unmodified-since": "Tue, 14 Nov 2023 22:13:20 GMT" }),
        {
          lastModified,
        },
      ),
    ).toBe(false);
    expect(
      isPreconditionFailed(
        new Headers({ "if-unmodified-since": "Tuesday, 14-Nov-23 22:13:20 GMT" }),
        { lastModified },
      ),
    ).toBe(false);
    expect(
      isPreconditionFailed(new Headers({ "if-unmodified-since": "Tue Nov 14 22:13:20 2023" }), {
        lastModified,
      }),
    ).toBe(false);
    expect(
      isPreconditionFailed(new Headers({ "if-unmodified-since": "invalid-date" }), {
        lastModified,
      }),
    ).toBe(false);
  });

  it("ignores If-Unmodified-Since when lastModified is missing (RFC 9110 §13.1.4)", () => {
    expect(
      isPreconditionFailed(
        new Headers({ "if-unmodified-since": "Tue, 14 Nov 2023 22:13:20 GMT" }),
        {
          lastModified: undefined,
        },
      ),
    ).toBe(false);
    expect(
      isPreconditionFailed(
        new Headers({ "if-unmodified-since": "Tue, 14 Nov 2023 22:13:19 GMT" }),
        {},
      ),
    ).toBe(false);
  });

  it("compares If-Unmodified-Since at whole-second granularity (RFC 9110 §13.1.4)", () => {
    expect(
      isPreconditionFailed(
        new Headers({ "if-unmodified-since": "Tue, 14 Nov 2023 22:13:20 GMT" }),
        {
          lastModified: new Date("2023-11-14T22:13:20.999Z"),
        },
      ),
    ).toBe(false);

    expect(
      isPreconditionFailed(
        new Headers({ "if-unmodified-since": "Tue, 14 Nov 2023 22:13:20 GMT" }),
        {
          lastModified: new Date("2023-11-14T22:13:21.000Z"),
        },
      ),
    ).toBe(true);
    expect(
      isPreconditionFailed(
        new Headers({ "if-unmodified-since": "Tue, 14 Nov 2023 22:13:19 GMT" }),
        {
          lastModified,
        },
      ),
    ).toBe(true);
  });
});
