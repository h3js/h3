import {
  getCookie,
  parseCookies,
  setCookie,
  deleteCookie,
  getChunkedCookie,
  setChunkedCookie,
  deleteChunkedCookie,
  getValidatedCookies,
} from "../src/utils/cookie.ts";
import { describeMatrix } from "./_setup.ts";

describeMatrix("cookies", (t, { it, expect, describe }) => {
  describe("parseCookies", () => {
    it("can parse cookies", async () => {
      t.app.get("/", (event) => {
        const cookies = parseCookies(event);
        expect(cookies).toEqual({ Authorization: "1234567" });
        return "200";
      });

      const result = await t.fetch("/", {
        headers: {
          Cookie: "Authorization=1234567",
        },
      });

      expect(await result.text()).toBe("200");
    });

    it("can parse empty cookies", async () => {
      t.app.get("/", (event) => {
        const cookies = parseCookies(event);
        expect(cookies).toEqual({});
        return "200";
      });

      const result = await t.fetch("/");

      expect(await result.text()).toBe("200");
    });

    it("can parse multiple cookies", async () => {
      t.app.get("/", (event) => {
        const cookies = parseCookies(event);
        expect(cookies).toEqual({
          session: "abc",
          theme: "dark",
          lang: "en",
        });
        return "200";
      });

      const result = await t.fetch("/", {
        headers: {
          Cookie: "session=abc; theme=dark; lang=en",
        },
      });

      expect(await result.text()).toBe("200");
    });

    it("returns a fresh null-prototype copy isolated from later cookie reads", async () => {
      t.app.get("/", (event) => {
        const first = parseCookies(event);
        expect(Object.prototype.isPrototypeOf(first)).toBe(false);
        first.session = "tampered";
        expect(getCookie(event, "session")).toBe("abc");
        expect(parseCookies(event).session).toBe("abc");
        return "200";
      });

      const result = await t.fetch("/", {
        headers: { Cookie: "session=abc; theme=dark" },
      });
      expect(await result.text()).toBe("200");
    });
  });

  describe("getCookie", () => {
    it("can parse cookie with name", async () => {
      t.app.get("/", (event) => {
        const authorization = getCookie(event, "Authorization");
        expect(authorization).toEqual("1234567");
        return "200";
      });

      const result = await t.fetch("/", {
        headers: {
          Cookie: "Authorization=1234567",
        },
      });

      expect(await result.text()).toBe("200");
    });

    it("returns undefined for missing cookie", async () => {
      t.app.get("/", (event) => {
        const value = getCookie(event, "missing");
        expect(value).toBeUndefined();
        return "200";
      });

      const result = await t.fetch("/");
      expect(await result.text()).toBe("200");
    });

    it("reflects cookie header updates mid-request", async () => {
      t.app.get("/", (event) => {
        expect(getCookie(event, "session")).toBe("before");
        event.req.headers.set("cookie", "session=after; extra=1");
        expect(getCookie(event, "session")).toBe("after");
        expect(getCookie(event, "extra")).toBe("1");
        return "200";
      });

      const result = await t.fetch("/", {
        headers: { Cookie: "session=before" },
      });
      expect(await result.text()).toBe("200");
    });
  });

  describe("setCookie", () => {
    it("can set-cookie with setCookie", async () => {
      t.app.get("/", (event) => {
        setCookie(event, "Authorization", "1234567", {});
        return "200";
      });
      const result = await t.fetch("/");
      expect(result.headers.getSetCookie()).toEqual(["Authorization=1234567; Path=/"]);
      expect(await result.text()).toBe("200");
    });

    it("can set cookies with the same name but different serializeOptions", async () => {
      t.app.get("/", (event) => {
        setCookie(event, "Authorization", "1234567", {
          domain: "example1.test",
        });
        setCookie(event, "Authorization", "7654321", {
          domain: "example2.test",
        });
        return "200";
      });
      const result = await t.fetch("/");
      expect(result.headers.getSetCookie()).toEqual([
        "Authorization=1234567; Domain=example1.test; Path=/",
        "Authorization=7654321; Domain=example2.test; Path=/",
      ]);
      expect(await result.text()).toBe("200");
    });

    it("deduplicates cookies with same name, domain, and path", async () => {
      t.app.get("/", (event) => {
        setCookie(event, "token", "old", { domain: "example.test", path: "/app" });
        setCookie(event, "token", "new", { domain: "example.test", path: "/app" });
        return "200";
      });
      const result = await t.fetch("/");
      expect(result.headers.getSetCookie()).toEqual(["token=new; Domain=example.test; Path=/app"]);
      expect(await result.text()).toBe("200");
    });

    it("preserves set-cookie headers written directly to res.headers", async () => {
      t.app.get("/", (event) => {
        setCookie(event, "token", "old");
        // A middleware / plugin writes a set-cookie header directly, bypassing setCookie
        event.res.headers.append("set-cookie", "external=9; Path=/");
        // Overwriting an h3-managed cookie must not drop the external one
        setCookie(event, "token", "new");
        return "200";
      });
      const result = await t.fetch("/");
      expect(result.headers.getSetCookie()).toEqual(["external=9; Path=/", "token=new; Path=/"]);
      expect(await result.text()).toBe("200");
    });

    it("preserves cookies the set-cookie parser cannot understand", async () => {
      const bigValue = "x".repeat(4100); // over the 4096 name+value parse limit
      t.app.get("/", (event) => {
        setCookie(event, "prefs", bigValue);
        // `toString` conflicts with Object.prototype and is also unparseable
        setCookie(event, "toString", "1");
        setCookie(event, "token", "old");
        // Merging an unrelated cookie must not drop the unparseable ones
        setCookie(event, "token", "new");
        return "200";
      });
      const result = await t.fetch("/");
      expect(result.headers.getSetCookie()).toEqual([
        `prefs=${bigValue}; Path=/`,
        "toString=1; Path=/",
        "token=new; Path=/",
      ]);
      expect(await result.text()).toBe("200");
    });

    it("still replaces unparseable cookies with the same name", async () => {
      t.app.get("/", (event) => {
        setCookie(event, "prefs", "x".repeat(4100));
        setCookie(event, "prefs", "small");
        return "200";
      });
      const result = await t.fetch("/");
      expect(result.headers.getSetCookie()).toEqual(["prefs=small; Path=/"]);
      expect(await result.text()).toBe("200");
    });

    it("does not deduplicate cookies that differ only by `partitioned` (CHIPS keeps them in separate jars)", async () => {
      t.app.get("/", (event) => {
        // e.g. clearing a legacy, pre-CHIPS cookie while also (re)writing
        // today's partitioned one -- these must never collapse into one.
        setCookie(event, "session", "", { sameSite: "lax", maxAge: 0 });
        setCookie(event, "session", "new-value", {
          sameSite: "none",
          secure: true,
          partitioned: true,
        });
        return "200";
      });
      const result = await t.fetch("/");
      const cookies = result.headers.getSetCookie();
      expect(cookies).toHaveLength(2);
      expect(cookies[0]).toContain("Max-Age=0");
      expect(cookies[0]).not.toContain("Partitioned");
      expect(cookies[1]).toContain("session=new-value");
      expect(cookies[1]).toContain("Partitioned");
      expect(await result.text()).toBe("200");
    });

    it("still deduplicates cookies with the same `partitioned` value", async () => {
      t.app.get("/", (event) => {
        setCookie(event, "session", "old", { partitioned: true, secure: true, sameSite: "none" });
        setCookie(event, "session", "new", { partitioned: true, secure: true, sameSite: "none" });
        return "200";
      });
      const result = await t.fetch("/");
      const cookies = result.headers.getSetCookie();
      expect(cookies).toHaveLength(1);
      expect(cookies[0]).toContain("session=new");
      expect(await result.text()).toBe("200");
    });

    it("deduplicates cookies with leading-dot / mixed-case domains", async () => {
      t.app.get("/", (event) => {
        setCookie(event, "foo", "old", { domain: ".Example.com" });
        setCookie(event, "foo", "new", { domain: ".Example.com" });
        return "200";
      });
      const result = await t.fetch("/");
      expect(result.headers.getSetCookie()).toEqual(["foo=new; Domain=.Example.com; Path=/"]);
      expect(await result.text()).toBe("200");
    });

    it("can set multiple different cookies", async () => {
      t.app.get("/", (event) => {
        setCookie(event, "a", "1");
        setCookie(event, "b", "2");
        setCookie(event, "c", "3");
        return "200";
      });
      const result = await t.fetch("/");
      expect(result.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/", "c=3; Path=/"]);
      expect(await result.text()).toBe("200");
    });

    it("respects custom encode option", async () => {
      t.app.get("/", (event) => {
        setCookie(event, "x", "%22true%22", { encode: (v) => v });
        return "200";
      });
      const result = await t.fetch("/");
      expect(result.headers.getSetCookie()).toEqual(["x=%22true%22; Path=/"]);
    });

    it("can set cookie with all options", async () => {
      t.app.get("/", (event) => {
        setCookie(event, "session", "xyz", {
          httpOnly: true,
          secure: true,
          sameSite: "strict",
          maxAge: 3600,
          domain: "example.test",
          path: "/secure",
        });
        return "200";
      });
      const result = await t.fetch("/");
      const cookie = result.headers.getSetCookie()[0];
      expect(cookie).toContain("session=xyz");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("Secure");
      expect(cookie).toContain("SameSite=Strict");
      expect(cookie).toContain("Max-Age=3600");
      expect(cookie).toContain("Domain=example.test");
      expect(cookie).toContain("Path=/secure");
    });
  });

  describe("deleteCookie", () => {
    it("sets cookie with maxAge=0", async () => {
      t.app.get("/", (event) => {
        deleteCookie(event, "session");
        return "200";
      });
      const result = await t.fetch("/");
      expect(result.headers.getSetCookie()).toEqual(["session=; Max-Age=0; Path=/"]);
      expect(await result.text()).toBe("200");
    });

    it("preserves options when deleting", async () => {
      t.app.get("/", (event) => {
        deleteCookie(event, "session", {
          domain: "example.test",
          path: "/app",
        });
        return "200";
      });
      const result = await t.fetch("/");
      const cookie = result.headers.getSetCookie()[0];
      expect(cookie).toContain("Max-Age=0");
      expect(cookie).toContain("Domain=example.test");
      expect(cookie).toContain("Path=/app");
    });
  });

  describe("getValidatedCookies", () => {
    it("validates cookies with custom validator", async () => {
      t.app.get("/", async (event) => {
        const cookies = await getValidatedCookies(event, (data) => {
          return { theme: data.theme, lang: data.lang };
        });
        expect(cookies).toEqual({ theme: "dark", lang: "en" });
        return "200";
      });

      const result = await t.fetch("/", {
        headers: { Cookie: "theme=dark; lang=en" },
      });
      expect(await result.text()).toBe("200");
    });

    it("throws on validation failure", async () => {
      t.app.get("/", async (event) => {
        const cookies = await getValidatedCookies(event, () => {
          throw new Error("invalid");
        });
        return cookies;
      });

      const result = await t.fetch("/", {
        headers: { Cookie: "bad=value" },
      });
      expect(result.status).toBe(400);
    });
  });

  it("can merge unique cookies", async () => {
    t.app.get("/", (event) => {
      setCookie(event, "session", "abc", { path: "/a" });
      setCookie(event, "session", "cba", { path: "/b" });

      setCookie(event, "session", "123", { httpOnly: false });
      setCookie(event, "session", "321", { httpOnly: true });

      setCookie(event, "session", "456", { secure: false });
      setCookie(event, "session", "654", { secure: true });

      setCookie(event, "session", "789", { sameSite: false });
      setCookie(event, "session", "987", { sameSite: true });

      return "200";
    });
    const result = await t.fetch("/");
    expect(result.headers.getSetCookie()).toEqual([
      "session=abc; Path=/a",
      "session=cba; Path=/b",
      "session=987; Path=/; SameSite=Strict",
    ]);
    expect(await result.text()).toBe("200");
  });

  describeMatrix("chunked", (t, { it, expect, describe }) => {
    const CHUNKED_COOKIE = "__chunked__";

    describe("getChunkedCookie", () => {
      it("can parse cookie that is chunked", async () => {
        t.app.get("/", (event) => {
          const authorization = getChunkedCookie(event, "Authorization");
          expect(authorization).toEqual("123456789");
          return "200";
        });

        const result = await t.fetch("/", {
          headers: {
            Cookie: [
              `Authorization=${CHUNKED_COOKIE}3`,
              "Authorization.1=123",
              "Authorization.2=456",
              "Authorization.3=789",
            ].join("; "),
          },
        });

        expect(await result.text()).toBe("200");
      });

      it("can parse cookie that is not chunked", async () => {
        t.app.get("/", (event) => {
          const authorization = getChunkedCookie(event, "Authorization");
          expect(authorization).toEqual("not-chunked");
          return "200";
        });

        const result = await t.fetch("/", {
          headers: {
            Cookie: ["Authorization=not-chunked"].join("; "),
          },
        });

        expect(await result.text()).toBe("200");
      });

      it("returns undefined when cookie does not exist", async () => {
        t.app.get("/", (event) => {
          expect(getChunkedCookie(event, "missing")).toBeUndefined();
          return "200";
        });

        const result = await t.fetch("/");
        expect(await result.text()).toBe("200");
      });

      it("returns undefined when a chunk is missing", async () => {
        t.app.get("/", (event) => {
          expect(getChunkedCookie(event, "data")).toBeUndefined();
          return "200";
        });

        const result = await t.fetch("/", {
          headers: {
            Cookie: [
              `data=${CHUNKED_COOKIE}3`,
              "data.1=aaa",
              // data.2 missing
              "data.3=ccc",
            ].join("; "),
          },
        });

        expect(await result.text()).toBe("200");
      });

      it("returns empty string for invalid chunk count", async () => {
        t.app.get("/", (event) => {
          // NaN chunk count means the loop runs 0 times, joining empty array
          expect(getChunkedCookie(event, "data")).toBe("");
          return "200";
        });

        const result = await t.fetch("/", {
          headers: {
            Cookie: `data=${CHUNKED_COOKIE}abc`,
          },
        });

        expect(await result.text()).toBe("200");
      });

      it("returns empty string for negative chunk count", async () => {
        t.app.get("/", (event) => {
          expect(getChunkedCookie(event, "data")).toBe("");
          return "200";
        });

        const result = await t.fetch("/", {
          headers: {
            Cookie: `data=${CHUNKED_COOKIE}-5`,
          },
        });

        expect(await result.text()).toBe("200");
      });
    });

    describe("chunked cookie DoS protection", () => {
      it("setChunkedCookie ignores excessively large chunk count from request cookie", async () => {
        t.app.get("/", (event) => {
          // This should NOT loop 999999 times
          setChunkedCookie(event, "session", "newvalue", {
            chunkMaxLength: 5,
          });
          return "200";
        });
        const result = await t.fetch("/", {
          headers: {
            Cookie: "session=__chunked__999999",
          },
        });
        expect(await result.text()).toBe("200");
        // Should only have the new cookie set, no massive cleanup
        expect(result.headers.getSetCookie().length).toBeLessThan(10);
      });

      it("deleteChunkedCookie ignores excessively large chunk count from request cookie", async () => {
        t.app.get("/", (event) => {
          // This should NOT loop 999999 times
          deleteChunkedCookie(event, "session");
          return "200";
        });
        const result = await t.fetch("/", {
          headers: {
            Cookie: "session=__chunked__999999",
          },
        });
        expect(await result.text()).toBe("200");
        // Should only delete the main cookie, not 999999 chunks
        expect(result.headers.getSetCookie().length).toBeLessThan(10);
      });
    });

    describe("setChunkedCookie", () => {
      it("can set-cookie with setChunkedCookie", async () => {
        t.app.get("/", (event) => {
          setChunkedCookie(event, "Authorization", "1234567890ABCDEFGHIJXYZ", {
            chunkMaxLength: 10,
          });
          return "200";
        });
        const result = await t.fetch("/");
        expect(result.headers.getSetCookie()).toMatchInlineSnapshot(`
          [
            "Authorization=__chunked__3; Path=/",
            "Authorization.1=1234567890; Path=/",
            "Authorization.2=ABCDEFGHIJ; Path=/",
            "Authorization.3=XYZ; Path=/",
          ]
        `);
        expect(await result.text()).toBe("200");
      });

      it("sets as normal cookie when value fits in one chunk", async () => {
        t.app.get("/", (event) => {
          setChunkedCookie(event, "small", "tiny", { chunkMaxLength: 10 });
          return "200";
        });
        const result = await t.fetch("/");
        expect(result.headers.getSetCookie()).toEqual(["small=tiny; Path=/"]);
        expect(await result.text()).toBe("200");
      });

      it("smaller set-cookie removes superfluous chunks", async () => {
        // set smaller cookie with fewer chunks, should have deleted superfluous chunks
        t.app.get("/", (event) => {
          setChunkedCookie(event, "Authorization", "0000100002", {
            chunkMaxLength: 5,
          });
          return "200";
        });
        const result = await t.fetch("/", {
          headers: {
            Cookie: [
              `Authorization=${CHUNKED_COOKIE}4; Path=/`,
              "Authorization.1=00001; Path=/",
              "Authorization.2=00002; Path=/",
              "Authorization.3=00003; Path=/",
              "Authorization.4=00004; Path=/",
            ].join("; "),
          },
        });
        expect(result.headers.getSetCookie()).toMatchInlineSnapshot(`
          [
            "Authorization.3=; Max-Age=0; Path=/",
            "Authorization.4=; Max-Age=0; Path=/",
            "Authorization=__chunked__2; Path=/",
            "Authorization.1=00001; Path=/",
            "Authorization.2=00002; Path=/",
          ]
        `);
        expect(await result.text()).toBe("200");
      });

      it("does not clean up when previous cookie is not chunked", async () => {
        t.app.get("/", (event) => {
          setChunkedCookie(event, "session", "AABBCCDD", { chunkMaxLength: 4 });
          return "200";
        });
        const result = await t.fetch("/", {
          headers: {
            Cookie: "session=plain-value",
          },
        });
        expect(result.headers.getSetCookie()).toEqual([
          "session=__chunked__2; Path=/",
          "session.1=AABB; Path=/",
          "session.2=CCDD; Path=/",
        ]);
        expect(await result.text()).toBe("200");
      });

      it("throws when value exceeds the maximum chunk count", async () => {
        t.app.get("/", (event) => {
          // 101 chunks of 1 char each exceeds the cap of 100 that the reader supports.
          const bigValue = "x".repeat(101);
          expect(() => setChunkedCookie(event, "session", bigValue, { chunkMaxLength: 1 })).toThrow(
            /chunk/i,
          );
          // Nothing should have been written when the value is rejected.
          expect(event.res.headers.getSetCookie()).toEqual([]);
          return "200";
        });
        const result = await t.fetch("/");
        expect(await result.text()).toBe("200");
      });

      it("allows a value at exactly the maximum chunk count and it stays readable", async () => {
        t.app.get("/", (event) => {
          const value = "x".repeat(100); // exactly 100 chunks
          setChunkedCookie(event, "session", value, { chunkMaxLength: 1 });
          // main cookie + 100 chunks
          expect(event.res.headers.getSetCookie().length).toBe(101);
          return "200";
        });
        const result = await t.fetch("/");
        expect(await result.text()).toBe("200");

        // Round-trip: the written value must be re-readable (count is within the reader cap).
        const cookieHeader = result.headers
          .getSetCookie()
          .map((c) => c.split(";")[0])
          .join("; ");
        t.app.get("/read", (event) => getChunkedCookie(event, "session") ?? "MISSING");
        const readResult = await t.fetch("/read", {
          headers: { Cookie: cookieHeader },
        });
        expect(await readResult.text()).toBe("x".repeat(100));
      });

      it("keeps every encoded chunk within chunkMaxLength and readable", async () => {
        // `"`, `{`, `:` and `,` are percent-encoded to three bytes each, so the
        // raw value length understates what the browser has to store.
        // 2771 characters, but 7453 once serialized.
        const value = JSON.stringify(
          Array.from({ length: 120 }, (_, i) => ({ id: i, name: "é😀" })),
        );
        t.app.get("/", (event) => {
          setChunkedCookie(event, "cart", value);
          return "200";
        });
        const result = await t.fetch("/");
        expect(await result.text()).toBe("200");
        const pairs = result.headers.getSetCookie().map((c) => c.split(";")[0]);
        for (const pair of pairs) {
          expect(pair.slice(pair.indexOf("=") + 1).length).toBeLessThanOrEqual(4000);
        }

        t.app.get("/read", (event) => getChunkedCookie(event, "cart") ?? "MISSING");
        const readResult = await t.fetch("/read", {
          headers: { Cookie: pairs.join("; ") },
        });
        expect(await readResult.text()).toBe(value);
      });

      it("does not split a surrogate pair across chunks", async () => {
        // UTF-16 slicing at 12 would cut the emoji's surrogate pair in half.
        const value = "12345678901😀abc";
        t.app.get("/", (event) => {
          setChunkedCookie(event, "emoji", value, { chunkMaxLength: 12 });
          return "200";
        });
        const result = await t.fetch("/");
        expect(await result.text()).toBe("200");
        const pairs = result.headers.getSetCookie().map((c) => c.split(";")[0]);

        t.app.get("/read", (event) => getChunkedCookie(event, "emoji") ?? "MISSING");
        const readResult = await t.fetch("/read", {
          headers: { Cookie: pairs.join("; ") },
        });
        expect(await readResult.text()).toBe(value);
      });

      it("sizes chunks for a custom encoder by the whole encoded chunk", async () => {
        const encode = (v: string) => btoa(v);
        const decode = (v: string) => atob(v);
        const value = "a".repeat(100);
        t.app.get("/", (event) => {
          setChunkedCookie(event, "b64", value, { chunkMaxLength: 40, encode });
          return "200";
        });
        const result = await t.fetch("/");
        expect(await result.text()).toBe("200");
        const pairs = result.headers.getSetCookie().map((c) => c.split(";")[0]);
        // 30 characters encode to exactly 40, so 100 characters need 4 chunks.
        expect(pairs[0]).toBe(`b64=${btoa("__chunked__4")}`);
        for (const pair of pairs) {
          expect(pair.slice(pair.indexOf("=") + 1).length).toBeLessThanOrEqual(40);
        }
        const chunks = pairs.slice(1).map((p) => decode(p.slice(p.indexOf("=") + 1)));
        expect(chunks.join("")).toBe(value);
      });

      it("throws when a single character cannot fit in chunkMaxLength", async () => {
        t.app.get("/", (event) => {
          expect(() => setChunkedCookie(event, "emoji", "abcdef😀", { chunkMaxLength: 5 })).toThrow(
            /does not fit/,
          );
          expect(event.res.headers.getSetCookie()).toEqual([]);
          return "200";
        });
        const result = await t.fetch("/");
        expect(await result.text()).toBe("200");
      });

      it("removes all previous chunks when reducing to a single non-chunked value", async () => {
        t.app.get("/", (event) => {
          // New value fits in one cookie, so it is stored unchunked with no `session.N`.
          setChunkedCookie(event, "session", "tiny", { chunkMaxLength: 10 });
          return "200";
        });
        const result = await t.fetch("/", {
          headers: {
            Cookie: [
              `session=${CHUNKED_COOKIE}3`,
              "session.1=aaa",
              "session.2=bbb",
              "session.3=ccc",
            ].join("; "),
          },
        });
        // All three previous chunks (including `session.1`) must be deleted.
        expect(result.headers.getSetCookie()).toEqual([
          "session.1=; Max-Age=0; Path=/",
          "session.2=; Max-Age=0; Path=/",
          "session.3=; Max-Age=0; Path=/",
          "session=tiny; Path=/",
        ]);
        expect(await result.text()).toBe("200");
      });

      it("removes chunks set earlier in the same request", async () => {
        t.app.get("/", (event) => {
          setChunkedCookie(event, "session", "AABBCCDDEE", { chunkMaxLength: 4 });
          setChunkedCookie(event, "session", "FFGGHH", { chunkMaxLength: 4 });
          return "200";
        });
        const result = await t.fetch("/");
        expect(result.headers.getSetCookie()).toEqual([
          "session.3=; Max-Age=0; Path=/",
          "session=__chunked__2; Path=/",
          "session.1=FFGG; Path=/",
          "session.2=HH; Path=/",
        ]);
      });

      it("removes chunks set earlier in the same request when the new value is unchunked", async () => {
        t.app.get("/", (event) => {
          setChunkedCookie(event, "session", "AABBCCDD", { chunkMaxLength: 4 });
          setChunkedCookie(event, "session", "tiny", { chunkMaxLength: 4 });
          return "200";
        });
        const result = await t.fetch("/");
        expect(result.headers.getSetCookie()).toEqual([
          "session.1=; Max-Age=0; Path=/",
          "session.2=; Max-Age=0; Path=/",
          "session=tiny; Path=/",
        ]);
      });

      it("removes chunks set earlier in the same request with a custom encoder", async () => {
        t.app.get("/", (event) => {
          setChunkedCookie(event, "session", "AABBCCDDEEFF", { chunkMaxLength: 8, encode: btoa });
          setChunkedCookie(event, "session", "ti", { chunkMaxLength: 8, encode: btoa });
          return "200";
        });
        const result = await t.fetch("/");
        expect(result.headers.getSetCookie().map((c) => c.split(";")[0])).toEqual([
          "session.1=",
          "session.2=",
          `session=${btoa("ti")}`,
        ]);
      });

      it("removes chunks from both the request and the same response", async () => {
        t.app.get("/", (event) => {
          setChunkedCookie(event, "session", "AABBCCDD", { chunkMaxLength: 4 });
          setChunkedCookie(event, "session", "tiny", { chunkMaxLength: 4 });
          return "200";
        });
        const result = await t.fetch("/", {
          headers: {
            Cookie: [
              `session=${CHUNKED_COOKIE}3`,
              "session.1=aaa",
              "session.2=bbb",
              "session.3=ccc",
            ].join("; "),
          },
        });
        expect(result.headers.getSetCookie()).toEqual([
          "session.1=; Max-Age=0; Path=/",
          "session.2=; Max-Age=0; Path=/",
          "session.3=; Max-Age=0; Path=/",
          "session=tiny; Path=/",
        ]);
      });
    });

    describe("deleteChunkedCookie", () => {
      it("deletes chunks set earlier in the same request", async () => {
        t.app.get("/", (event) => {
          setChunkedCookie(event, "session", "AABBCCDD", { chunkMaxLength: 4 });
          deleteChunkedCookie(event, "session");
          return "200";
        });
        const result = await t.fetch("/");
        expect(result.headers.getSetCookie()).toEqual([
          "session=; Max-Age=0; Path=/",
          "session.1=; Max-Age=0; Path=/",
          "session.2=; Max-Age=0; Path=/",
        ]);
      });

      it("deletes staged chunks after the main cookie was overwritten", async () => {
        t.app.get("/", (event) => {
          setChunkedCookie(event, "session", "AABBCCDD", { chunkMaxLength: 4 });
          setCookie(event, "session", "plain");
          deleteChunkedCookie(event, "session");
          return "200";
        });
        const result = await t.fetch("/");
        expect(result.headers.getSetCookie()).toEqual([
          "session=; Max-Age=0; Path=/",
          "session.1=; Max-Age=0; Path=/",
          "session.2=; Max-Age=0; Path=/",
        ]);
      });

      it("ignores other cookies whose name starts with the same prefix", async () => {
        t.app.get("/", (event) => {
          setCookie(event, "session-id", `${CHUNKED_COOKIE}2`);
          setCookie(event, "session.x", "1");
          setCookie(event, "session.999", "1");
          deleteChunkedCookie(event, "session");
          return "200";
        });
        const result = await t.fetch("/");
        expect(result.headers.getSetCookie()).toEqual([
          `session-id=${CHUNKED_COOKIE}2; Path=/`,
          "session.x=1; Path=/",
          "session.999=1; Path=/",
          "session=; Max-Age=0; Path=/",
        ]);
      });

      it("deletes all chunks of a chunked cookie", async () => {
        t.app.get("/", (event) => {
          deleteChunkedCookie(event, "session");
          return "200";
        });
        const result = await t.fetch("/", {
          headers: {
            Cookie: [
              `session=${CHUNKED_COOKIE}3`,
              "session.1=aaa",
              "session.2=bbb",
              "session.3=ccc",
            ].join("; "),
          },
        });
        const cookies = result.headers.getSetCookie();
        // Main cookie + 3 chunks should all be deleted
        expect(cookies).toEqual([
          "session=; Max-Age=0; Path=/",
          "session.1=; Max-Age=0; Path=/",
          "session.2=; Max-Age=0; Path=/",
          "session.3=; Max-Age=0; Path=/",
        ]);
      });

      it("deletes only main cookie when not chunked", async () => {
        t.app.get("/", (event) => {
          deleteChunkedCookie(event, "session");
          return "200";
        });
        const result = await t.fetch("/", {
          headers: {
            Cookie: "session=plain-value",
          },
        });
        expect(result.headers.getSetCookie()).toEqual(["session=; Max-Age=0; Path=/"]);
      });

      it("deletes only main cookie when cookie does not exist", async () => {
        t.app.get("/", (event) => {
          deleteChunkedCookie(event, "session");
          return "200";
        });
        const result = await t.fetch("/");
        expect(result.headers.getSetCookie()).toEqual(["session=; Max-Age=0; Path=/"]);
      });

      it("preserves options when deleting chunks", async () => {
        t.app.get("/", (event) => {
          deleteChunkedCookie(event, "session", {
            domain: "example.test",
            path: "/app",
          });
          return "200";
        });
        const result = await t.fetch("/", {
          headers: {
            Cookie: [`session=${CHUNKED_COOKIE}1`, "session.1=aaa"].join("; "),
          },
        });
        const cookies = result.headers.getSetCookie();
        for (const cookie of cookies) {
          expect(cookie).toContain("Max-Age=0");
          expect(cookie).toContain("Domain=example.test");
          expect(cookie).toContain("Path=/app");
        }
      });
    });
  });
});
