import type { H3Event, Middleware } from "../src/index.ts";
import { vi } from "vitest";
import {
  HTTPError,
  anyAuth,
  basicAuth,
  defineAuthMiddleware,
  redirect,
  sessionAuth,
  updateSession,
} from "../src/index.ts";
import { kNotFound } from "../src/response.ts";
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

const tokenAuth = (token: string, challenge: string | string[] = `Bearer realm="${token}"`) =>
  defineAuthMiddleware({
    authenticate: (event) => event.req.headers.get("authorization") === `Bearer ${token}`,
    challenge,
  });

describeMatrix("defineAuthMiddleware", (t, { it, expect }) => {
  it("calls the handler when authenticated", async () => {
    t.app.get("/", () => "ok", { middleware: [tokenAuth("a")] });
    const res = await t.fetch("/", { headers: { Authorization: "Bearer a" } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  it("rejects with a single challenge", async () => {
    t.app.get("/", () => "ok", { middleware: [tokenAuth("a")] });
    const res = await t.fetch("/");
    expect(res.status).toBe(401);
    expect(res.statusText).toBe("Authentication required");
    expect(res.headers.get("www-authenticate")).toBe('Bearer realm="a"');
  });

  it("rejects with multiple challenges in order", async () => {
    t.app.get("/", () => "ok", {
      middleware: [tokenAuth("a", ['Bearer realm="a"', 'Basic realm="b"'])],
    });
    const res = await t.fetch("/");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe('Bearer realm="a", Basic realm="b"');
  });

  it("rejects without a challenge", async () => {
    t.app.get("/", () => "ok", {
      middleware: [defineAuthMiddleware({ authenticate: () => false })],
    });
    const res = await t.fetch("/");
    expect(res.status).toBe(401);
    expect(res.statusText).toBe("Authentication required");
    expect(res.headers.get("www-authenticate")).toBeNull();
  });

  it("supports an async `authenticate`", async () => {
    const auth = defineAuthMiddleware({
      authenticate: async (event) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return event.req.headers.get("x-ok") === "1";
      },
    });
    t.app.get("/", () => "ok", { middleware: [auth] });
    expect((await t.fetch("/", { headers: { "x-ok": "1" } })).status).toBe(200);
    expect((await t.fetch("/")).status).toBe(401);
  });

  it("only treats `true` as authenticated", async () => {
    const auth = defineAuthMiddleware({ authenticate: (() => "yes") as any });
    t.app.get("/", () => "ok", { middleware: [auth] });
    expect((await t.fetch("/")).status).toBe(401);
  });

  it("returns the `onUnauthenticated` result as the response", async () => {
    const auth = defineAuthMiddleware({
      authenticate: () => false,
      challenge: "Bearer",
      onUnauthenticated: () => redirect("/login"),
    });
    t.app.get("/", () => "ok", { middleware: [auth] });
    const res = await t.fetch("/");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login");
    expect(res.headers.get("www-authenticate")).toBeNull();
  });

  it("supports an async `onUnauthenticated`", async () => {
    const auth = defineAuthMiddleware({
      authenticate: () => false,
      onUnauthenticated: async () => new Response("go away", { status: 403 }),
    });
    t.app.get("/", () => "ok", { middleware: [auth] });
    const res = await t.fetch("/");
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("go away");
  });

  it("propagates an error thrown by `onUnauthenticated`", async () => {
    const auth = defineAuthMiddleware({
      authenticate: () => false,
      onUnauthenticated: () => {
        throw new HTTPError({ status: 403, message: "forbidden" });
      },
    });
    t.app.get("/", () => "ok", { middleware: [auth] });
    expect((await t.fetch("/")).status).toBe(403);
  });

  it("falls back to the 401 when `onUnauthenticated` returns nothing", async () => {
    let handlerRuns = 0;
    const onUnauthenticated = vi.fn(() => undefined);
    const asyncOnUnauthenticated = vi.fn(async () => undefined);
    t.app.get(
      "/",
      () => {
        handlerRuns++;
        return "ok";
      },
      {
        middleware: [
          defineAuthMiddleware({ authenticate: () => false, challenge: "A", onUnauthenticated }),
        ],
      },
    );
    t.app.get(
      "/async",
      () => {
        handlerRuns++;
        return "ok";
      },
      {
        middleware: [
          defineAuthMiddleware({
            authenticate: () => false,
            challenge: "A",
            onUnauthenticated: asyncOnUnauthenticated,
          }),
        ],
      },
    );
    for (const path of ["/", "/async"]) {
      const res = await t.fetch(path);
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBe("A");
    }
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
    expect(asyncOnUnauthenticated).toHaveBeenCalledTimes(1);
    expect(handlerRuns).toBe(0);
  });

  it("falls back to the 401 when `onUnauthenticated` returns `kNotFound`", async () => {
    t.app.get("/", () => "ok", {
      middleware: [
        defineAuthMiddleware({ authenticate: () => false, onUnauthenticated: () => kNotFound }),
      ],
    });
    expect((await t.fetch("/")).status).toBe(401);
  });

  it("propagates an error thrown by `authenticate`", async () => {
    const onUnauthenticated = vi.fn();
    const syncAuth = defineAuthMiddleware({
      authenticate: () => {
        throw new HTTPError({ status: 503, message: "db down" });
      },
      onUnauthenticated,
    });
    const asyncAuth = defineAuthMiddleware({
      authenticate: () => Promise.reject(new HTTPError({ status: 503, message: "db down" })),
      onUnauthenticated,
    });
    t.app.get("/sync", () => "ok", { middleware: [syncAuth] });
    t.app.get("/async", () => "ok", { middleware: [asyncAuth] });
    jitter.calls = 0;
    expect((await t.fetch("/sync")).status).toBe(503);
    expect((await t.fetch("/async")).status).toBe(503);
    expect(onUnauthenticated).not.toHaveBeenCalled();
    expect(jitter.calls).toBe(0);
  });

  it("jitters once before rejecting when enabled", async () => {
    const onUnauthenticated = vi.fn(() => {
      expect(jitter.calls).toBe(1);
      return redirect("/login");
    });
    t.app.get("/default", () => "ok", {
      middleware: [defineAuthMiddleware({ authenticate: () => false, jitter: true })],
    });
    t.app.get("/hook", () => "ok", {
      middleware: [
        defineAuthMiddleware({ authenticate: () => false, jitter: true, onUnauthenticated }),
      ],
    });
    t.app.get("/pass", () => "ok", {
      middleware: [defineAuthMiddleware({ authenticate: () => true, jitter: true })],
    });
    jitter.calls = 0;
    expect((await t.fetch("/default")).status).toBe(401);
    expect(jitter.calls).toBe(1);
    jitter.calls = 0;
    expect((await t.fetch("/hook")).status).toBe(302);
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
    jitter.calls = 0;
    expect((await t.fetch("/pass")).status).toBe(200);
    expect(jitter.calls).toBe(0);
  });

  it("does not jitter by default", async () => {
    t.app.get("/", () => "ok", {
      middleware: [defineAuthMiddleware({ authenticate: () => false })],
    });
    jitter.calls = 0;
    expect((await t.fetch("/")).status).toBe(401);
    expect(jitter.calls).toBe(0);
  });

  it("is usable as a plain middleware", async () => {
    const auth: Middleware = tokenAuth("a");
    t.app.use("/admin/**", auth);
    t.app.get("/admin/x", () => "admin");
    t.app.get("/public", () => "public");
    expect((await t.fetch("/public")).status).toBe(200);
    expect((await t.fetch("/admin/x")).status).toBe(401);
    expect(
      await (await t.fetch("/admin/x", { headers: { Authorization: "Bearer a" } })).text(),
    ).toBe("admin");
  });

  it("exposes a normalized, frozen and non-enumerable auth record", () => {
    const authenticate = () => true;
    const single = defineAuthMiddleware({ authenticate, challenge: "A" });
    expect(single["~auth"]).toEqual({ authenticate, challenges: ["A"], jitter: false });
    expect(Object.isFrozen(single["~auth"])).toBe(true);
    expect(Object.keys(single)).not.toContain("~auth");
    expect(defineAuthMiddleware({ authenticate })["~auth"].challenges).toEqual([]);
    expect(
      defineAuthMiddleware({ authenticate, challenge: ["A", "B"], jitter: true })["~auth"],
    ).toMatchObject({ challenges: ["A", "B"], jitter: true });
  });

  it("throws at definition time without an `authenticate` function", () => {
    expect(() => defineAuthMiddleware({} as any)).toThrow(TypeError);
  });
});

describeMatrix("anyAuth", (t, { it, expect }) => {
  const sessionConfig = {
    name: "h3-any",
    password: "1234567123456712345671234567123456712345671234567",
  };
  const basic = basicAuth({ username: "admin", password: "secret" });
  const session = sessionAuth<{ user?: string }>({
    ...sessionConfig,
    validate: (s) => typeof s.data.user === "string",
  });
  const basicHeader = { Authorization: `Basic ${Buffer.from("admin:secret").toString("base64")}` };

  async function login(): Promise<string> {
    t.app.post("/login", async (event) => {
      await updateSession(event, sessionConfig, { user: "u1" });
      return "ok";
    });
    const res = await t.fetch("/login", { method: "POST" });
    return res.headers.getSetCookie()[0].split(";")[0];
  }

  it("passes with either member", async () => {
    t.app.get("/", () => "ok", { middleware: [anyAuth([basic, session])] });
    const cookie = await login();
    expect((await t.fetch("/", { headers: basicHeader })).status).toBe(200);
    expect((await t.fetch("/", { headers: { cookie } })).status).toBe(200);
  });

  it("rejects with every member's challenge in order", async () => {
    t.app.get("/", () => "ok", { middleware: [anyAuth([basic, session])] });
    t.app.get("/reversed", () => "ok", { middleware: [anyAuth([session, basic])] });
    const res = await t.fetch("/");
    expect(res.status).toBe(401);
    expect(res.statusText).toBe("Authentication required");
    expect(res.headers.get("www-authenticate")).toBe(
      'Basic realm="auth", charset="UTF-8", Session realm="h3-any"',
    );
    const reversed = await t.fetch("/reversed");
    expect(reversed.headers.get("www-authenticate")).toBe(
      'Session realm="h3-any", Basic realm="auth", charset="UTF-8"',
    );
  });

  it("probes members in order and stops at the first pass", async () => {
    const calls: string[] = [];
    const member = (name: string, ok: boolean) =>
      defineAuthMiddleware({
        authenticate: async () => {
          calls.push(name);
          return ok;
        },
      });
    t.app.get("/", () => "ok", {
      middleware: [anyAuth([member("a", false), member("b", true), member("c", true)])],
    });
    expect((await t.fetch("/")).status).toBe(200);
    expect(calls).toEqual(["a", "b"]);
  });

  it("stops at a sync pass without probing later members", async () => {
    const later = vi.fn(() => true);
    t.app.get("/", () => "ok", {
      middleware: [
        anyAuth([
          defineAuthMiddleware({ authenticate: () => true }),
          defineAuthMiddleware({ authenticate: later }),
        ]),
      ],
    });
    expect((await t.fetch("/")).status).toBe(200);
    expect(later).not.toHaveBeenCalled();
  });

  it("runs the route handler exactly once", async () => {
    let handlerRuns = 0;
    t.app.get(
      "/",
      () => {
        handlerRuns++;
        return "ok";
      },
      { middleware: [anyAuth([basic, session])] },
    );
    await t.fetch("/", { headers: basicHeader });
    expect(handlerRuns).toBe(1);
  });

  it("jitters once when any member jitters", async () => {
    t.app.get("/", () => "ok", { middleware: [anyAuth([basic, session])] });
    t.app.get("/none", () => "ok", {
      middleware: [anyAuth([basicAuth({ password: "x", jitter: false }), session])],
    });
    jitter.calls = 0;
    expect((await t.fetch("/")).status).toBe(401);
    expect(jitter.calls).toBe(1);
    expect(anyAuth([basic, session])["~auth"].jitter).toBe(true);

    jitter.calls = 0;
    expect((await t.fetch("/none")).status).toBe(401);
    expect(jitter.calls).toBe(0);
  });

  it("uses its own `onUnauthenticated` and ignores the members' hooks", async () => {
    const memberHook = vi.fn(() => redirect("/member"));
    const member = basicAuth({ password: "secret", onUnauthenticated: memberHook });
    t.app.get("/", () => "ok", {
      middleware: [anyAuth([member, session], { onUnauthenticated: () => redirect("/login") })],
    });
    t.app.get("/default", () => "ok", { middleware: [anyAuth([member, session])] });
    const res = await t.fetch("/");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login");
    const fallback = await t.fetch("/default");
    expect(fallback.status).toBe(401);
    expect(memberHook).not.toHaveBeenCalled();
  });

  it("nests", async () => {
    const token = tokenAuth("t");
    const nested = anyAuth([token, anyAuth([basic, session])]);
    expect(nested["~auth"].challenges).toEqual([
      'Bearer realm="t"',
      'Basic realm="auth", charset="UTF-8"',
      'Session realm="h3-any"',
    ]);
    t.app.get("/", () => "ok", { middleware: [nested] });
    const cookie = await login();
    expect((await t.fetch("/", { headers: { Authorization: "Bearer t" } })).status).toBe(200);
    expect((await t.fetch("/", { headers: basicHeader })).status).toBe(200);
    expect((await t.fetch("/", { headers: { cookie } })).status).toBe(200);
    expect((await t.fetch("/")).status).toBe(401);
  });

  it("propagates a member error instead of probing further", async () => {
    const later = vi.fn(() => true);
    t.app.get("/", () => "ok", {
      middleware: [
        anyAuth([
          defineAuthMiddleware({
            authenticate: () => {
              throw new HTTPError({ status: 503, message: "db down" });
            },
          }),
          defineAuthMiddleware({ authenticate: later }),
        ]),
      ],
    });
    expect((await t.fetch("/")).status).toBe(503);
    expect(later).not.toHaveBeenCalled();
  });

  it("sets the context of the member that passed", async () => {
    t.app.get("/", (event: H3Event) => event.context.basicAuth?.username ?? "none", {
      middleware: [anyAuth([session, basic])],
    });
    expect(await (await t.fetch("/", { headers: basicHeader })).text()).toBe("admin");
  });

  it("throws at definition time for a plain middleware member", () => {
    const plain: Middleware = (_event, next) => next();
    // @ts-expect-error a plain middleware has no auth record
    expect(() => anyAuth([basic, plain])).toThrow(TypeError);
  });

  it("throws at definition time for an empty member list", () => {
    expect(() => anyAuth([])).toThrow(TypeError);
    expect(() => anyAuth(undefined as any)).toThrow(TypeError);
  });
});
