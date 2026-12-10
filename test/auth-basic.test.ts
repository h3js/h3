import type { H3Event } from "../src/index.ts";
import { vi } from "vitest";
import { HTTPError, basicAuth, defineHandler, redirect, requireBasicAuth } from "../src/index.ts";
import { describeMatrix } from "./_setup.ts";

// Count jitter waits instead of measuring wall time. The mock resolves
// immediately and leaves every other export of the module untouched.
const jitter = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../src/utils/internal/auth.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/utils/internal/auth.ts")>();
  return {
    ...actual,
    randomJitter() {
      jitter.calls++;
      return Promise.resolve();
    },
  };
});

const basic = (credentials: string) => ({
  Authorization: `Basic ${Buffer.from(credentials).toString("base64")}`,
});

const rejectedRequests: Array<[string, Record<string, string>]> = [
  ["missing header", {}],
  ["non-Basic scheme", { Authorization: "Bearer token" }],
  ["invalid base64", { Authorization: "Basic !!!" }],
  ["no colon", basic("admin")],
  ["wrong password", basic("admin:wrong")],
];

describeMatrix("basic auth guard", (t, { it, expect }) => {
  it("passes the event to `validate` as third argument (middleware)", async () => {
    let seen: H3Event | undefined;
    t.app.use((event) => {
      event.context.db = "db-client";
    });
    t.app.get("/", () => "ok", {
      middleware: [
        basicAuth({
          validate: (username, password, event) => {
            seen = event;
            return event.context.db === "db-client" && username === "u" && password === "p";
          },
        }),
      ],
    });
    const res = await t.fetch("/", { headers: basic("u:p") });
    expect(res.status).toBe(200);
    expect(seen?.req).toBeDefined();
    expect(seen?.context.db).toBe("db-client");
  });

  it("passes the event to `validate` as third argument (util)", async () => {
    t.app.get(
      "/",
      defineHandler(async (event) => {
        event.context.db = "db-client";
        await requireBasicAuth(event, {
          validate: (_username, _password, e) => e.context.db === "db-client",
        });
        return "ok";
      }),
    );
    const res = await t.fetch("/", { headers: basic("any:thing") });
    expect(await res.text()).toBe("ok");
  });

  for (const [label, headers] of rejectedRequests) {
    it(`jitters exactly once by default on rejection: ${label}`, async () => {
      t.app.get("/mw", () => "ok", {
        middleware: [basicAuth({ username: "admin", password: "secret" })],
      });
      t.app.get("/util", async (event) => {
        await requireBasicAuth(event, { username: "admin", password: "secret" });
        return "ok";
      });
      for (const path of ["/mw", "/util"]) {
        jitter.calls = 0;
        const res = await t.fetch(path, { headers });
        expect(res.status).toBe(401);
        expect(jitter.calls).toBe(1);
      }
    });
  }

  it("does not jitter on success", async () => {
    t.app.get("/", () => "ok", { middleware: [basicAuth({ password: "secret" })] });
    jitter.calls = 0;
    const res = await t.fetch("/", { headers: basic("admin:secret") });
    expect(res.status).toBe(200);
    expect(jitter.calls).toBe(0);
  });

  it("does not jitter with `jitter: false`", async () => {
    t.app.get("/mw", () => "ok", {
      middleware: [basicAuth({ password: "secret", jitter: false })],
    });
    t.app.get("/util", async (event) => {
      await requireBasicAuth(event, { password: "secret", jitter: false });
      return "ok";
    });
    for (const path of ["/mw", "/util"]) {
      jitter.calls = 0;
      const res = await t.fetch(path, { headers: basic("admin:wrong") });
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBe('Basic realm="auth", charset="UTF-8"');
      expect(jitter.calls).toBe(0);
    }
  });

  it("does not jitter on the misconfiguration error", async () => {
    t.app.get("/", () => "ok", { middleware: [basicAuth({} as any)] });
    jitter.calls = 0;
    const res = await t.fetch("/", { headers: basic("a:b") });
    expect(res.status).toBe(500);
    expect(jitter.calls).toBe(0);
  });

  it("uses `onUnauthenticated` instead of the 401 (middleware)", async () => {
    let handlerRuns = 0;
    t.app.get(
      "/",
      () => {
        handlerRuns++;
        return "ok";
      },
      {
        middleware: [
          basicAuth({ password: "secret", onUnauthenticated: () => redirect("/login") }),
        ],
      },
    );
    jitter.calls = 0;
    const res = await t.fetch("/");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login");
    expect(res.headers.get("www-authenticate")).toBeNull();
    expect(jitter.calls).toBe(1);
    expect(handlerRuns).toBe(0);
  });

  it("does not call `onUnauthenticated` on success", async () => {
    const onUnauthenticated = vi.fn(() => redirect("/login"));
    t.app.get("/", () => "ok", {
      middleware: [basicAuth({ password: "secret", onUnauthenticated })],
    });
    const res = await t.fetch("/", { headers: basic("a:secret") });
    expect(await res.text()).toBe("ok");
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it("propagates an error thrown by `validate`", async () => {
    t.app.get("/", () => "ok", {
      middleware: [
        basicAuth({
          validate: () => {
            throw new HTTPError({ status: 503, message: "db down" });
          },
        }),
      ],
    });
    const res = await t.fetch("/", { headers: basic("a:b") });
    expect(res.status).toBe(503);
  });

  it("returns a middleware carrying an auth record", () => {
    const mw = basicAuth({ password: "secret", realm: "r" });
    expect(typeof mw).toBe("function");
    expect(mw["~auth"].challenges).toEqual(['Basic realm="r", charset="UTF-8"']);
    expect(mw["~auth"].jitter).toBe(true);
    expect(basicAuth({ password: "secret", jitter: false })["~auth"].jitter).toBe(false);
  });
});
