import { beforeEach, describe, it, expect, vi, type Mock } from "vitest";
import { H3, serveStatic, type ServeStaticOptions } from "../src/index.ts";
import { describeMatrix } from "./_setup.ts";

describeMatrix("serve static", (t, { it, expect }) => {
  beforeEach(() => {
    const serveStaticOptions: ServeStaticOptions = {
      getContents: vi.fn((id) => (id.includes("404") ? undefined : `asset:${id}`)),
      getMeta: vi.fn((id) =>
        id.includes("404")
          ? undefined
          : {
              type: "text/plain",
              encoding: "utf8",
              etag: "w/123",
              mtime: 1_700_000_000_000,
              path: id,
              size: `asset:${id}`.length,
            },
      ),
      indexNames: ["/index.html"],
      encodings: { gzip: ".gz", br: ".br" },
      headers: {
        "cache-control": "public, max-age=86400",
      },
    };

    t.app.all("/**", (event) => {
      return serveStatic(event, serveStaticOptions);
    });
  });

  const expectedHeaders = {
    "content-type": "text/plain",
    etag: "w/123",
    "content-encoding": "utf8",
    "last-modified": new Date(1_700_000_000_000).toUTCString(),
    vary: "accept-encoding",
    "cache-control": "public, max-age=86400",
  };

  it("Can serve asset (GET)", async () => {
    const res = await t.fetch("/test.png", {
      headers: {
        "if-none-match": "w/456",
        "if-modified-since": new Date(1_700_000_000_000 - 1).toUTCString(),
        "accept-encoding": "gzip, br",
      },
    });

    expect(res.status).toEqual(200);
    expect(await res.text()).toBe("asset:/test.png.gz");
    expect(Object.fromEntries(res.headers)).toMatchObject(expectedHeaders);
    expect(res.headers.get("content-length")).toBe("18");
  });

  it("Can serve asset (HEAD)", async () => {
    const headRes = await t.fetch("/test.png", {
      method: "HEAD",
      headers: {
        "if-none-match": "w/456",
        "if-modified-since": new Date(1_700_000_000_000 - 1).toUTCString(),
        "accept-encoding": "gzip, br",
      },
    });

    expect(headRes.status).toEqual(200);
    expect(await headRes.text()).toBe("");
    expect(Object.fromEntries(headRes.headers)).toMatchObject(expectedHeaders);
    expect(headRes.headers.get("content-length")).toBe("18");
  });

  it("Sets vary when a single encoding is accepted", async () => {
    const res = await t.fetch("/test.png", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(await res.text()).toBe("asset:/test.png.gz");
    expect(res.headers.get("vary")).toBe("accept-encoding");
  });

  it("Keeps existing vary values", async () => {
    t.app.all("/cors/**", (event) => {
      event.res.headers.set("vary", "origin");
      return serveStatic(event, {
        getContents: (id) => `asset:${id}`,
        getMeta: (id) => ({ type: "text/plain", path: id }),
        encodings: { gzip: ".gz" },
      });
    });
    const res = await t.fetch("/cors/test.png", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(res.headers.get("vary")).toBe("origin, accept-encoding");
  });

  it("Sets vary when no encoding is accepted", async () => {
    // Explicit `identity`: node's fetch adds `accept-encoding: gzip, deflate` when unset.
    const res = await t.fetch("/test.png", {
      headers: { "accept-encoding": "identity" },
    });
    expect(await res.text()).toBe("asset:/test.png");
    expect(res.headers.get("vary")).toBe("accept-encoding");
  });

  it("Does not set vary without configured encodings", async () => {
    t.app.all("/plain/**", (event) => {
      return serveStatic(event, {
        getContents: (id) => `asset:${id}`,
        getMeta: (id) => ({ type: "text/plain", path: id }),
      });
    });
    const res = await t.fetch("/plain/test.png", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(res.headers.get("vary")).toBeNull();
  });

  it("Does not duplicate vary values", async () => {
    for (const [i, vary] of ["Accept-Encoding", "origin,accept-encoding", "*"].entries()) {
      t.app.all(`/dedupe${i}/**`, (event) => {
        event.res.headers.set("vary", vary);
        return serveStatic(event, {
          getContents: (id) => `asset:${id}`,
          getMeta: (id) => ({ type: "text/plain", path: id }),
          encodings: { gzip: ".gz" },
        });
      });
      const res = await t.fetch(`/dedupe${i}/test.png`, {
        headers: { "accept-encoding": "gzip" },
      });
      expect(res.headers.get("vary")).toBe(vary);
    }
  });

  it("Matches encodings with q-values and any case", async () => {
    for (const [acceptEncoding, expected] of [
      ["gzip;q=1.0", "asset:/test.png.gz"],
      ["GZIP", "asset:/test.png.gz"],
      ["br ; q=1", "asset:/test.png.br"],
      // Preferred by weight, not by header order.
      ["gzip;q=0.5, br;q=0.8", "asset:/test.png.br"],
      // Equal weights keep header order.
      ["br, gzip", "asset:/test.png.br"],
      // `q=0` means "not acceptable".
      ["gzip;q=0, br;q=0.000", "asset:/test.png"],
      ["gzip;q=0", "asset:/test.png"],
      // A coding with an unparsable weight is dropped (identity is always safe).
      ["gzip;q=0invalid, br;q=0.5", "asset:/test.png.br"],
      ["gzip;q=0.0001", "asset:/test.png"],
      ["gzip;q=-1", "asset:/test.png"],
      ['gzip;q="0"', "asset:/test.png"],
      ["br;q=0.001, gzip;q=0.0010", "asset:/test.png.br"],
      // `x-gzip` is an alias of `gzip`.
      ["X-GZIP", "asset:/test.png.gz"],
      // `*` matches any coding not listed explicitly.
      ["*", "asset:/test.png.gz"],
      ["gzip;q=0, *", "asset:/test.png.br"],
      ["br;q=0.5, *;q=0.8", "asset:/test.png.gz"],
      ["*;q=0", "asset:/test.png"],
      // Explicitly listed codings win ties with `*` matches.
      ["*, br", "asset:/test.png.br"],
      // The first occurrence of a coding wins.
      ["gzip;q=0, gzip", "asset:/test.png"],
    ]) {
      const res = await t.fetch("/test.png", {
        headers: { "accept-encoding": acceptEncoding! },
      });
      expect(await res.text(), acceptEncoding).toBe(expected);
    }
  });

  it("Ignores inherited object keys in accept-encoding", async () => {
    const res = await t.fetch("/test.png", {
      headers: { "accept-encoding": "constructor, __proto__, toString" },
    });
    expect(await res.text()).toBe("asset:/test.png");
  });

  it("Normalizes configured encoding names", async () => {
    t.app.all("/aliases/**", (event) => {
      return serveStatic(event, {
        getContents: (id) => `asset:${id}`,
        getMeta: (id) => ({ type: "text/plain", path: id }),
        encodings: { GZIP: ".gz", "x-compress": ".Z" },
      });
    });
    for (const [acceptEncoding, expected] of [
      ["gzip", "asset:/aliases/test.png.gz"],
      ["compress", "asset:/aliases/test.png.Z"],
      ["x-compress", "asset:/aliases/test.png.Z"],
    ]) {
      const res = await t.fetch("/aliases/test.png", {
        headers: { "accept-encoding": acceptEncoding! },
      });
      expect(await res.text(), acceptEncoding).toBe(expected);
    }
  });

  it("Handles cache (if-none-match)", async () => {
    const res = await t.fetch("/test.png", {
      headers: { "if-none-match": "w/123" },
    });
    expect(res.headers.get("vary")).toBe("accept-encoding");
    expect(res.headers.get("etag")).toBe(expectedHeaders.etag);
    expect(res.status).toEqual(304);
    expect(await res.text()).toBe("");
  });

  it("Handles cache (if-modified-since)", async () => {
    const res = await t.fetch("/test.png", {
      headers: {
        "if-modified-since": new Date(1_700_000_000_001).toUTCString(),
      },
    });
    expect(res.status).toEqual(304);
    expect(await res.text()).toBe("");
  });

  it("Returns 404 if not found", async () => {
    const res = await t.fetch("/404/test.png");
    expect(res.status).toEqual(404);

    const headRes = await t.fetch("/404/test.png", { method: "HEAD" });
    expect(headRes.status).toEqual(404);
  });

  it("Handles cache (if-modified-since) for sub-second mtime", async () => {
    // mtime with millisecond precision. The `last-modified` header the server
    // emits is truncated to whole seconds (HTTP-date granularity), so a client
    // echoing that exact value in `if-modified-since` must still get a 304.
    const subSecondOptions: ServeStaticOptions = {
      getContents: vi.fn((id) => `asset:${id}`),
      getMeta: vi.fn((id) => ({
        type: "text/plain",
        mtime: 1_700_000_000_500, // 500ms past the whole second
        path: id,
        size: `asset:${id}`.length,
      })),
    };
    t.app.all("/subsec/**", (event) => serveStatic(event, subSecondOptions));

    // The exact value the server reports in `last-modified`.
    const lastModified = new Date(1_700_000_000_500).toUTCString();
    const res = await t.fetch("/subsec/test.png", {
      headers: { "if-modified-since": lastModified },
    });
    expect(res.status).toEqual(304);
    expect(await res.text()).toBe("");
  });

  it("Returns 405 if other methods used", async () => {
    const res = await t.fetch("/test.png", { method: "POST" });
    expect(res.status).toEqual(405);
  });

  it("Prevents path traversal via encoded dot segments", async () => {
    const res = await t.fetch("/%2e%2e/%2e%2e/etc/passwd");
    expect(res.status).toEqual(200);
    const text = await res.text();
    // After resolving dot segments, `/../../../etc/passwd` becomes `/etc/passwd`
    // The id must NOT contain `..` traversal sequences
    expect(text).not.toContain("..");
    expect(text).toMatch(/^asset:\/etc\/passwd/);
  });

  it("blocks path traversal attempts", async () => {
    const blocked = [
      "/../etc/passwd",
      "/%2e%2e/",
      "/%2E%2E/",
      "/assets/../../etc/passwd",
      "/assets/..",
      "/..\\etc\\passwd",
      "/..%5c..%5cetc%5cpasswd",
      "/..%2f..%2fetc%2fpasswd",
      "/..",
    ];
    for (const path of blocked) {
      const res = await t.fetch(path);
      const text = await res.text();
      // No bare `..` *segment*. Asserted on segment boundaries rather than as a
      // substring: an encoded separator stays encoded, so `/..%5c..%5cetc` (like
      // its `%2f` sibling) reaches the backend as one opaque segment whose text
      // begins with `..` but which has no boundary for a `..` to traverse across.
      // Decoding it into a real `/` is what this test exists to prevent.
      expect(text).not.toMatch(/(^|[\\/])\.\.([\\/]|$)/);
    }
  });

  it("does not pass double-encoded dot segments as traversal to backend", async () => {
    const res = await t.fetch("/%252e%252e/%252e%252e/etc/passwd");
    const text = await res.text();
    // After first decode: %2e%2e/%2e%2e/etc/passwd
    // Backend must NOT see %2e%2e which could be resolved as .. by downstream
    expect(text).not.toContain("%2e%2e");
    expect(text).not.toContain("%2E%2E");
  });

  it("does not reintroduce a backslash separator when decoding the id", async () => {
    // A double-encoded backslash traversal exercises the final `decodeURI`:
    // `%255c` survives `resolveDotSegments` (a single `%5c` is decoded to `\`
    // and normalized away one layer earlier), and the decode must collapse it
    // to a *literal* `%5c` — never a raw `\`. So the whole thing stays one
    // opaque segment: the `..` never becomes a bare path segment, and no new
    // separator boundary is introduced.
    const res = await t.fetch("/..%255c..%255cetc%255cpasswd");
    const text = await res.text();
    expect(text).not.toContain("\\"); // no raw backslash separator
    expect(text).toContain("%5c"); // stayed literal, not decoded to `\`
    // no bare `..` segment — boundaries include `\` so a decoded backslash
    // separator would be caught too, not only a `/`.
    expect(text).not.toMatch(/(^|[\\/])\.\.([\\/]|$)/);
  });

  it("keeps a single-encoded backslash opaque in the id", async () => {
    // `decodeURI` decodes `%5c` (not RFC 3986 reserved) to a raw `\`, which
    // `resolveDotSegments` then normalizes to `/`. That would hand the backend a
    // segment boundary that never existed for routing: `event.url.pathname` keeps
    // `%5c` encoded, so rou3 — and every `use(route, ...)` guard — sees one opaque
    // segment. The id must keep the same shape as what matched.
    const res = await t.fetch("/foo%5cbar.txt");
    const text = await res.text();
    expect(text).not.toContain("\\"); // never a raw backslash
    expect(text).not.toContain("/foo/bar.txt"); // and never a real boundary
    expect(text).toContain("%5c");
  });

  it("does not let an encoded backslash skip a pathname-scoped guard", async () => {
    // The desync in full: a `use("/private/**")` guard is matched against
    // `event.url.pathname` (`/private%5csecret.txt` — one segment, no match),
    // while the id must not resolve to the guarded `/private/secret.txt`.
    let guarded = false;
    const app = new H3()
      .use("/private/**", () => {
        guarded = true;
        return new Response("denied", { status: 401 });
      })
      .all("/**", (event) =>
        serveStatic(event, {
          getMeta: (id) => (id === "/private/secret.txt" ? { size: 6 } : undefined),
          getContents: () => "SECRET",
        }),
      );

    // Sanity: the guard does cover the canonical spelling.
    expect((await app.request("/private/secret.txt")).status).toBe(401);
    expect(guarded).toBe(true);

    const res = await app.request("/private%5csecret.txt");
    expect(res.status).toBe(404); // not 200 "SECRET"
    expect(await res.text()).not.toContain("SECRET");
  });

  it("decodes an encoded separator for the on-disk lookup", async () => {
    // serveStatic resolves `.`/`..` traversal first, then decodes once more, so
    // the id reaches the backend fully decoded — matching `sirv`/`serve-static`
    // and letting a filesystem-backed `getContents` skip self-decoding.
    // `/files/a%252fb` → id `a%2fb` (the encoded slash stays a literal `%2f`
    // segment, so no traversal is reintroduced).
    const res = await t.fetch("/files/a%252fb");
    expect(res.status).toEqual(200);
    const text = await res.text();
    expect(text).toContain("a%2fb");
    expect(text).not.toContain("a%252fb");
  });

  it("decodes a literal `%` in a filename for the on-disk lookup", async () => {
    // A file whose name contains a literal `%` (`50%.png`) is requested as
    // `/50%25.png`. The event layer preserves `%25`, then serveStatic decodes it
    // once more so the id reaches the backend as `/50%.png` — the on-disk name —
    // aligning with `sirv`/`serve-static` instead of forcing self-decoding.
    const res = await t.fetch("/50%25.png");
    expect(res.status).toEqual(200);
    const text = await res.text();
    expect(text).toContain("/50%.png");
    expect(text).not.toContain("/50%25.png");
  });

  it("allows legitimate paths with dots", async () => {
    const allowed = [
      "/_...grid_123.js",
      "/file..name.js",
      "/.hidden",
      "/assets/file.txt",
      "/...test/file.js",
    ];
    for (const path of allowed) {
      const res = await t.fetch(path);
      expect(res.status).toEqual(200);
      const text = await res.text();
      expect(text).toContain("asset:");
    }
  });
});

describeMatrix("serve static with fallthrough", (t, { it, expect }) => {
  beforeEach(() => {
    const serveStaticOptions = {
      getContents: vi.fn((id) => {
        return id.includes("404") || id.includes("fallthrough") ? undefined : `asset:${id}`;
      }),
      getMeta: vi.fn((id) =>
        id.includes("404") || id.includes("fallthrough")
          ? undefined
          : {
              type: "text/plain",
              encoding: "utf8",
              etag: "w/123",
              mtime: 1_700_000_000_000,
              path: id,
              size: `asset:${id}`.length,
            },
      ),
      indexNames: ["/index.html"],
      encodings: { gzip: ".gz", br: ".br" },
      fallthrough: true,
    } satisfies ServeStaticOptions;

    t.app.use((event) => {
      return serveStatic(event, serveStaticOptions);
    });

    t.app.use((event) => {
      if (event.path.includes("404")) {
        event.res.status = 404;
      }
      return { fallthroughTest: "passing" };
    });
  });

  const expectedHeaders = {
    "content-type": "text/plain",
    etag: "w/123",
    "content-encoding": "utf8",
    "last-modified": new Date(1_700_000_000_000).toUTCString(),
    vary: "accept-encoding",
  };

  it("Can serve asset (GET)", async () => {
    const res = await t.fetch("/test.png", {
      headers: {
        "if-none-match": "w/456",
        "if-modified-since": new Date(1_700_000_000_000 - 1).toUTCString(),
        "accept-encoding": "gzip, br",
      },
    });

    expect(res.status).toEqual(200);
    expect(await res.text()).toBe("asset:/test.png.gz");
    expect(Object.fromEntries(res.headers)).toMatchObject(expectedHeaders);
    expect(res.headers.get("content-length")).toBe("18");
  });

  it("Can serve asset (HEAD)", async () => {
    const headRes = await t.fetch("/test.png", {
      method: "HEAD",
      headers: {
        "if-none-match": "w/456",
        "if-modified-since": new Date(1_700_000_000_000 - 1).toUTCString(),
        "accept-encoding": "gzip, br",
      },
    });

    expect(headRes.status).toEqual(200);
    expect(await headRes.text()).toBe("");
    expect(Object.fromEntries(headRes.headers)).toMatchObject(expectedHeaders);
    expect(headRes.headers.get("content-length")).toBe("18");
  });

  it("Handles cache (if-none-match)", async () => {
    const res = await t.fetch("/test.png", {
      headers: { "if-none-match": "w/123" },
    });
    expect(res.headers.get("etag")).toBe(expectedHeaders.etag);
    expect(res.status).toEqual(304);
    expect(await res.text()).toBe("");
  });

  it("Handles cache (if-modified-since)", async () => {
    const res = await t.fetch("/test.png", {
      headers: {
        "if-modified-since": new Date(1_700_000_000_001).toUTCString(),
      },
    });
    expect(res.status).toEqual(304);
    expect(await res.text()).toBe("");
  });

  it("Returns 404 if not found", async () => {
    const res = await t.fetch("/404/test.png");
    expect(res.status).toEqual(404);

    const headRes = await t.fetch("/404/test.png", { method: "HEAD" });
    expect(headRes.status).toEqual(404);
  });

  it("ignores if-modified-since when a non-matching if-none-match is present (RFC 9110 §13.1.3, #1454)", async () => {
    // If-None-Match takes precedence: it does not match, so a fresh 200 must be
    // returned even though If-Modified-Since alone would have produced a 304.
    const res = await t.fetch("/test.png", {
      headers: {
        "if-none-match": "w/999",
        "if-modified-since": new Date(1_700_000_000_001).toUTCString(),
      },
    });
    expect(res.status).toEqual(200);
    expect(await res.text()).toContain("asset:/test.png");
  });

  it("Falls through to the next handler", async () => {
    const res = await t.fetch("/fallthrough/test.png");
    expect(res.status).toEqual(200);
    expect(await res.json()).toEqual({ fallthroughTest: "passing" });
  });

  it("Does not leak vary to the next handler", async () => {
    const res = await t.fetch("/fallthrough/test.png", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(await res.json()).toEqual({ fallthroughTest: "passing" });
    expect(res.headers.get("vary")).toBeNull();
  });
});

describeMatrix("serve static MIME types", (t, { it, expect }) => {
  beforeEach(() => {
    const serveStaticOptions: ServeStaticOptions = {
      getContents: vi.fn((id) => `content for ${id}`),
      getMeta: vi.fn((id) => ({
        size: 10,
        path: id,
      })),
    };

    t.app.all("/**", (event) => {
      return serveStatic(event, serveStaticOptions);
    });
  });

  it("Uses custom getType function", async () => {
    const customOptions: ServeStaticOptions = {
      getContents: vi.fn(() => "content"),
      getMeta: vi.fn(() => ({ size: 10 })),
      getType: vi.fn((ext) => (ext === ".xyz" ? "application/custom" : undefined)),
    };

    t.app.all("/custom/**", (event) => {
      return serveStatic(event, customOptions);
    });

    const res = await t.fetch("/custom/file v2.xyz?query=123");
    expect(res.headers.get("content-type")).toBe("application/custom");
    expect(customOptions.getType).toHaveBeenCalledWith(".xyz");

    const res2 = await t.fetch("/custom/file.txt");
    expect(res2.headers.get("content-type")).toBe("text/plain");

    const res3 = await t.fetch("/custom/file");
    expect(res3.headers.get("content-type")).toBe(
      t.target === "web" ? null : "text/plain; charset=UTF-8",
    );
  });

  it("resolves the MIME type of an uppercase extension", async () => {
    const res = await t.fetch("/photos/IMG_0001.JPG");
    expect(res.headers.get("content-type")).toBe("image/jpeg");
  });

  it("uses the requested asset's MIME type for a precompressed variant", async () => {
    const files: Record<string, string> = {
      "/pre/app.js": "js",
      "/pre/app.js.gz": "js.gz",
      "/pre/app.js.br": "js.br",
      "/pre/style.css.gz": "css.gz",
      "/pre/docs/index.html.br": "html.br",
    };
    const options: ServeStaticOptions = {
      getContents: vi.fn((id) => files[id]),
      getMeta: vi.fn((id) => (files[id] ? { size: files[id].length } : undefined)),
      encodings: { gzip: ".gz", br: ".br" },
    };

    t.app.all("/pre/**", (event) => {
      return serveStatic(event, options);
    });

    for (const [path, acceptEncoding, body, type] of [
      ["/pre/app.js", "gzip", "js.gz", "text/javascript"],
      ["/pre/app.js", "br, gzip;q=0.5", "js.br", "text/javascript"],
      ["/pre/app.js", "identity", "js", "text/javascript"],
      ["/pre/style.css", "gzip", "css.gz", "text/css"],
      ["/pre/docs", "br", "html.br", "text/html"],
    ] as const) {
      const res = await t.fetch(path, { headers: { "accept-encoding": acceptEncoding } });
      expect(await res.text(), `${path} (${acceptEncoding})`).toBe(body);
      expect(res.headers.get("content-type"), `${path} (${acceptEncoding})`).toBe(type);
    }
  });

  it("does not overwrite a content-length already set on the response", async () => {
    // An explicit response content-length must win over the size derived from
    // meta — consistent with content-type / content-encoding / last-modified,
    // which are only set when not already present on the response.
    const options: ServeStaticOptions = {
      getContents: vi.fn(() => "content"),
      getMeta: vi.fn(() => ({ size: 18 })),
      headers: { "content-length": "999" },
    };

    t.app.all("/clen/**", (event) => {
      return serveStatic(event, options);
    });

    const res = await t.fetch("/clen/file.txt", { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("999");
  });

  it("serves .wasm as application/wasm", async () => {
    // `WebAssembly.instantiateStreaming()` rejects any other type
    const res = await t.fetch("/module.wasm");
    expect(res.headers.get("content-type")).toBe("application/wasm");
  });
});

describe("serve static (malformed url)", () => {
  it("falls through on a malformed `%` instead of throwing", async () => {
    // With `allowMalformedURL`, a raw malformed `%` (e.g. `/foo%`) reaches
    // serveStatic and the final `decodeURI` would throw a URIError — a 500 that
    // bypasses `fallthrough`. The guarded decode falls back to the resolved id
    // so `fallthrough` (and 404 when off) are reached as normal.
    const options: ServeStaticOptions = {
      getContents: () => undefined,
      getMeta: () => undefined,
    };

    const fallthroughApp = new H3({ allowMalformedURL: true })
      .use((event) => serveStatic(event, { ...options, fallthrough: true }))
      .use(() => "next");
    const res = await fallthroughApp.request("/foo%");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("next");

    const notFoundApp = new H3({ allowMalformedURL: true }).all("/**", (event) =>
      serveStatic(event, options),
    );
    const res404 = await notFoundApp.request("/foo%");
    expect(res404.status).toBe(404);
  });

  it("never hands a raw backslash or bare `..` to the backend under allowMalformedURL", async () => {
    // Defense-in-depth guard for the trickiest input we could construct: a
    // malformed `%` (forcing the raw pathname) whose segment is popped by a
    // `..`, leaving single-encoded `%5c` separators. If the on-disk decode
    // (`%5c` → `\`) were not neutralized, the id would become
    // `/..\..\windows\win.ini` — a traversal above the root on backslash-aware
    // (e.g. Windows) filesystem backends. It is neutralized because serveStatic
    // re-resolves dot segments *after* that decode. The event layer cannot help
    // here: canonicalization never decodes a separator (and is skipped entirely
    // for a malformed path), so `%5c` reaches serveStatic in its wire form.
    let servedId: string | undefined;
    const app = new H3({ allowMalformedURL: true }).all("/**", (event) =>
      serveStatic(event, {
        getContents: (id) => {
          servedId = id;
          return `asset:${id}`;
        },
        getMeta: () => ({ size: 1 }),
      }),
    );

    const res = await app.request("/a%ZZ/../..%5c..%5cwindows%5cwin.ini");
    expect(res.status).toBe(200);
    expect(servedId).toBeDefined();
    expect(servedId).not.toContain("\\"); // no raw backslash separator
    expect(servedId).not.toMatch(/(^|[\\/])\.\.([\\/]|$)/); // no bare `..` segment
  });
});

describeMatrix("serve static index resolution", (t, { it, expect }) => {
  const assets: Record<string, string> = {
    "/index.html": "root-index",
    "/about.html": "about-page",
    "/docs/index.html": "docs-index",
  };

  const createOptions = (indexNames?: string[]): ServeStaticOptions => ({
    getContents: (id) => assets[id] ?? null,
    getMeta: (id) => (assets[id] ? { size: assets[id].length } : undefined),
    indexNames,
  });

  it("serves root index.html without double slashes", async () => {
    t.app.all("/**", (event) => serveStatic(event, createOptions(["/index.html"])));
    const res = await t.fetch("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("root-index");
  });

  it("serves subdirectory index.html with leading slash indexName", async () => {
    t.app.all("/**", (event) => serveStatic(event, createOptions(["/index.html"])));
    const res = await t.fetch("/docs");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("docs-index");

    const resSlash = await t.fetch("/docs/");
    expect(resSlash.status).toBe(200);
    expect(await resSlash.text()).toBe("docs-index");
  });

  it("supports extension fallback with indexNames", async () => {
    t.app.all("/**", (event) => serveStatic(event, createOptions([".html", "/index.html"])));
    const res = await t.fetch("/about");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("about-page");
  });

  it("serves index.html when relative indexNames entries lack leading slashes", async () => {
    t.app.all("/**", (event) => serveStatic(event, createOptions(["index.html"])));
    const rootRes = await t.fetch("/");
    expect(rootRes.status).toBe(200);
    expect(await rootRes.text()).toBe("root-index");

    const docsRes = await t.fetch("/docs");
    expect(docsRes.status).toBe(200);
    expect(await docsRes.text()).toBe("docs-index");

    const docsSlashRes = await t.fetch("/docs/");
    expect(docsSlashRes.status).toBe(200);
    expect(await docsSlashRes.text()).toBe("docs-index");
  });

  it("does not add a double slash when joining indexNames", async () => {
    const options = createOptions(["/index.html", "index.html", "//index.html"]);
    const getMeta = vi.fn(options.getMeta);
    t.app.all("/**", (event) => serveStatic(event, { ...options, getMeta }));
    await t.fetch("/");
    await t.fetch("/missing/");
    const ids = getMeta.mock.calls.map(([id]) => id);
    expect(ids).toContain("/index.html");
    expect(ids).toContain("/missing/index.html");
    expect(ids.filter((id) => id.includes("//"))).toEqual([]);
  });

  it("normalizes multiple leading slashes in indexNames entries", async () => {
    t.app.all("/**", (event) => serveStatic(event, createOptions(["//index.html"])));
    const rootRes = await t.fetch("/");
    expect(rootRes.status).toBe(200);
    expect(await rootRes.text()).toBe("root-index");

    const docsRes = await t.fetch("/docs");
    expect(docsRes.status).toBe(200);
    expect(await docsRes.text()).toBe("docs-index");

    const docsSlashRes = await t.fetch("/docs/");
    expect(docsSlashRes.status).toBe(200);
    expect(await docsSlashRes.text()).toBe("docs-index");
  });
});

describeMatrix("serve static preconditions (RFC 9110 §13.2.2)", (t, { it, expect }) => {
  const mtimeMs = 1_700_000_000_500; // sub-second mtime -> truncated to 1_700_000_000_000 (Tue, 14 Nov 2023 22:13:20 GMT)
  const lastModified = new Date(1_700_000_000_000).toUTCString();
  const olderDate = new Date(1_700_000_000_000 - 1000).toUTCString();
  const newerDate = new Date(1_700_000_000_000 + 1000).toUTCString();

  let getContents: Mock<(id: string) => string | undefined>;

  beforeEach(() => {
    getContents = vi.fn((id: string): string | undefined => `asset:${id}`);
    t.app.all("/**", (event) =>
      serveStatic(event, {
        getContents,
        getMeta: (id) => {
          if (id.includes("404")) {
            return;
          }
          if (id.includes("weak-lower")) {
            return { type: "text/plain", etag: "w/123", mtime: mtimeMs, size: 10 };
          }
          if (id.includes("weak")) {
            return { type: "text/plain", etag: 'W/"v1"', mtime: mtimeMs, size: 10 };
          }
          if (id.includes("no-validators")) {
            return { type: "text/plain", size: `asset:${id}`.length };
          }
          if (id.includes("etag-only")) {
            return { type: "text/plain", etag: '"v1"', size: `asset:${id}`.length };
          }
          if (id.includes("comma-etag")) {
            return { type: "text/plain", etag: '"a,b"', mtime: mtimeMs, size: 10 };
          }
          return {
            type: "text/plain",
            etag: '"v1"',
            mtime: mtimeMs,
            size: `asset:${id}`.length,
          };
        },
      }),
    );
  });

  it("serves asset when If-Match matches strong ETag (GET and HEAD)", async () => {
    const res = await t.fetch("/file.txt", {
      headers: { "if-match": '"v1"' },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("asset:/file.txt");

    const headRes = await t.fetch("/file.txt", {
      method: "HEAD",
      headers: { "if-match": '"v1"' },
    });
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe("");
  });

  it("returns 412 when If-Match does not match strong ETag (GET and HEAD)", async () => {
    const res = await t.fetch("/file.txt", {
      headers: { "if-match": '"v0"' },
    });
    expect(res.status).toBe(412);
    expect(await res.text()).toBe("");
    expect(res.headers.get("etag")).toBe('"v1"');
    expect(res.headers.get("last-modified")).toBe(lastModified);
    expect(getContents).not.toHaveBeenCalled();

    const headRes = await t.fetch("/file.txt", {
      method: "HEAD",
      headers: { "if-match": '"v0"' },
    });
    expect(headRes.status).toBe(412);
    expect(await headRes.text()).toBe("");
    expect(getContents).not.toHaveBeenCalled();
  });

  it("supports comma-separated If-Match lists including commas inside quotes", async () => {
    const matched = await t.fetch("/file.txt", {
      headers: { "if-match": '"v0", "v1", "v2"' },
    });
    expect(matched.status).toBe(200);

    const commaMatched = await t.fetch("/comma-etag.txt", {
      headers: { "if-match": '"x", "a,b", "y"' },
    });
    expect(commaMatched.status).toBe(200);

    const unmatched = await t.fetch("/file.txt", {
      headers: { "if-match": '"v0", "v2"' },
    });
    expect(unmatched.status).toBe(412);
  });

  it("uses strong comparison for If-Match (rejects weak ETags)", async () => {
    const weakClient = await t.fetch("/file.txt", {
      headers: { "if-match": 'W/"v1"' },
    });
    expect(weakClient.status).toBe(412);

    for (const ifMatch of ['W/"v1"', '"v1"']) {
      const res = await t.fetch("/weak.txt", {
        headers: { "if-match": ifMatch },
      });
      expect(res.status, ifMatch).toBe(412);
    }

    const lowerWeak = await t.fetch("/weak-lower.txt", {
      headers: { "if-match": "w/123" },
    });
    expect(lowerWeak.status).toBe(412);
  });

  it("handles If-Match: * wildcard correctly", async () => {
    for (const path of ["/file.txt", "/weak.txt", "/weak-lower.txt", "/no-validators.txt"]) {
      const res = await t.fetch(path, {
        headers: { "if-match": "*" },
      });
      expect(res.status, path).toBe(200);
    }

    const missing = await t.fetch("/404.txt", {
      headers: { "if-match": "*" },
    });
    expect(missing.status).toBe(404);
  });

  it("returns 412 for empty or malformed If-Match header", async () => {
    for (const ifMatch of ["", "v1", '"unclosed']) {
      const res = await t.fetch("/file.txt", {
        headers: {
          "if-match": ifMatch,
          "if-unmodified-since": newerDate,
        },
      });
      expect(res.status, JSON.stringify(ifMatch)).toBe(412);
    }
  });

  it("evaluates If-Unmodified-Since at whole-second precision and supports HTTP-date formats", async () => {
    for (const date of [
      lastModified,
      newerDate,
      "Tuesday, 14-Nov-23 22:13:20 GMT", // rfc850-date
      "Tue Nov 14 22:13:20 2023", // asctime-date (UTC)
    ]) {
      const res = await t.fetch("/file.txt", {
        headers: { "if-unmodified-since": date },
      });
      expect(res.status, date).toBe(200);
    }

    getContents.mockClear();
    const stale = await t.fetch("/file.txt", {
      headers: { "if-unmodified-since": olderDate },
    });
    expect(stale.status).toBe(412);
    expect(await stale.text()).toBe("");
    expect(getContents).not.toHaveBeenCalled();

    const staleHead = await t.fetch("/file.txt", {
      method: "HEAD",
      headers: { "if-unmodified-since": olderDate },
    });
    expect(staleHead.status).toBe(412);
  });

  it("ignores If-Unmodified-Since when asset meta has no mtime / last-modified (RFC 9110 §13.1.4)", async () => {
    for (const date of [olderDate, lastModified, newerDate]) {
      const res = await t.fetch("/no-validators.txt", {
        headers: { "if-unmodified-since": date },
      });
      expect(res.status, date).toBe(200);
      expect(res.headers.get("last-modified")).toBeNull();
      expect(await res.text()).toBe("asset:/no-validators.txt");
    }

    const etagOnly200 = await t.fetch("/etag-only.txt", {
      headers: {
        "if-unmodified-since": olderDate,
        "if-none-match": '"v0"',
      },
    });
    expect(etagOnly200.status).toBe(200);
    expect(etagOnly200.headers.get("last-modified")).toBeNull();
    expect(await etagOnly200.text()).toBe("asset:/etag-only.txt");

    const etagOnly304 = await t.fetch("/etag-only.txt", {
      headers: {
        "if-unmodified-since": olderDate,
        "if-none-match": '"v1"',
      },
    });
    expect(etagOnly304.status).toBe(304);
    expect(await etagOnly304.text()).toBe("");
  });

  it("ignores invalid If-Unmodified-Since dates (RFC 9110 §13.1.4)", async () => {
    for (const invalid of [
      "not-a-date",
      "2020-01-01",
      "hello 2020",
      "Sun, 31 Feb 1994 08:49:37 GMT",
      `${olderDate}, ${olderDate}`,
    ]) {
      const res = await t.fetch("/file.txt", {
        headers: { "if-unmodified-since": invalid },
      });
      expect(res.status, invalid).toBe(200);
    }
  });

  it("enforces RFC 9110 §13.2.2 precedence across combined conditional headers", async () => {
    // Step 1 (If-Match matches) ignores Step 2 (stale If-Unmodified-Since) -> 200
    const matchBeatsStaleDate = await t.fetch("/file.txt", {
      headers: {
        "if-match": '"v1"',
        "if-unmodified-since": olderDate,
      },
    });
    expect(matchBeatsStaleDate.status).toBe(200);

    // Step 1 (If-Match fails) precedes Step 3 (matching If-None-Match) -> 412, not 304
    const failMatchBeatsNoneMatch = await t.fetch("/file.txt", {
      headers: {
        "if-match": '"v0"',
        "if-none-match": '"v1"',
      },
    });
    expect(failMatchBeatsNoneMatch.status).toBe(412);

    // Step 1 (If-Match passes) flows into Step 3 (matching If-None-Match) -> 304
    const passMatchThenNoneMatch = await t.fetch("/file.txt", {
      headers: {
        "if-match": '"v1"',
        "if-none-match": '"v1"',
      },
    });
    expect(passMatchThenNoneMatch.status).toBe(304);

    // Step 2 (stale If-Unmodified-Since) precedes Step 3 (matching If-None-Match) -> 412, not 304
    const staleDateBeatsNoneMatch = await t.fetch("/file.txt", {
      headers: {
        "if-unmodified-since": olderDate,
        "if-none-match": '"v1"',
      },
    });
    expect(staleDateBeatsNoneMatch.status).toBe(412);

    // Step 2 (stale If-Unmodified-Since) precedes Step 4 (matching If-Modified-Since) -> 412, not 304
    const staleDateBeatsModSince = await t.fetch("/file.txt", {
      headers: {
        "if-unmodified-since": olderDate,
        "if-modified-since": newerDate,
      },
    });
    expect(staleDateBeatsModSince.status).toBe(412);

    // Step 2 (fresh If-Unmodified-Since) flows into Step 3/4 -> 304
    const freshDateThenNoneMatch = await t.fetch("/file.txt", {
      headers: {
        "if-unmodified-since": lastModified,
        "if-none-match": '"v1"',
      },
    });
    expect(freshDateThenNoneMatch.status).toBe(304);
  });

  it("only evaluates preconditions for GET and HEAD static responses", async () => {
    const postRes = await t.fetch("/file.txt", {
      method: "POST",
      headers: {
        "if-match": '"v0"',
        "if-unmodified-since": olderDate,
      },
    });
    expect(postRes.status).toBe(405);

    const fallthroughApp = new H3()
      .use((event) =>
        serveStatic(event, {
          fallthrough: true,
          getContents: () => "static",
          getMeta: () => ({ etag: '"v1"', mtime: mtimeMs, size: 6 }),
        }),
      )
      .post("/submit", () => "handled-post");

    const ftPost = await fallthroughApp.request("/submit", {
      method: "POST",
      headers: {
        "if-match": '"v0"',
        "if-unmodified-since": olderDate,
      },
    });
    expect(ftPost.status).toBe(200);
    expect(await ftPost.text()).toBe("handled-post");
  });
});
