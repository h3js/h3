import type { H3Event, HTTPEvent, Session, SessionConfig } from "../src/index.ts";
import { vi } from "vitest";
import {
  HTTPError,
  redirect,
  requireSession,
  sessionAuth,
  updateSession,
  useSession,
} from "../src/index.ts";
import { describeMatrix } from "./_setup.ts";

type UserData = { user?: string };

describeMatrix("session auth guard", (t, { it, expect }) => {
  const config: SessionConfig = {
    name: "h3-auth",
    password: "1234567123456712345671234567123456712345671234567",
  };
  const isUser = (session: Session<UserData>) => typeof session.data.user === "string";

  function mountLogin() {
    t.app.post("/login", async (event) => {
      await updateSession<UserData>(event, config, { user: "u1" });
      return "ok";
    });
    t.app.get("/visit", async (event) => {
      await useSession(event, config);
      return "ok";
    });
  }

  async function sealedCookie(path = "/login"): Promise<string> {
    const res = await t.fetch(path, { method: path === "/login" ? "POST" : "GET" });
    const [cookie] = res.headers.getSetCookie();
    expect(cookie).toBeDefined();
    return cookie.split(";")[0].slice("h3-auth=".length);
  }

  it("rejects an anonymous request with the default challenge and no cookie", async () => {
    t.app.get("/", () => "ok", { middleware: [sessionAuth({ ...config, validate: isUser })] });
    const res = await t.fetch("/");
    expect(res.status).toBe(401);
    expect(res.statusText).toBe("Authentication required");
    expect(res.headers.get("www-authenticate")).toBe('Session realm="h3-auth"');
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("derives the default challenge from the default session name", async () => {
    const unnamed = { ...config, name: undefined };
    t.app.get("/", () => "ok", { middleware: [sessionAuth({ ...unnamed, validate: isUser })] });
    t.app.get("/util", async (event) => {
      await requireSession(event, { ...unnamed, validate: isUser });
      return "ok";
    });
    for (const path of ["/", "/util"]) {
      const res = await t.fetch(path);
      expect(res.headers.get("www-authenticate")).toBe('Session realm="h3"');
    }
  });

  it("sanitizes the session name in the default challenge", async () => {
    t.app.get("/", () => "ok", {
      // A name like this is not a valid header name, so the session header is off
      middleware: [
        sessionAuth({ ...config, name: 'a"b\\c', sessionHeader: false, validate: isUser }),
      ],
    });
    const res = await t.fetch("/");
    expect(res.headers.get("www-authenticate")).toBe('Session realm="a\\"b\\\\c"');
  });

  it("uses a custom challenge", async () => {
    t.app.get("/", () => "ok", {
      middleware: [sessionAuth({ ...config, validate: isUser, challenge: 'Cookie realm="app"' })],
    });
    t.app.get("/util", async (event) => {
      await requireSession(event, { ...config, validate: isUser, challenge: "Custom" });
      return "ok";
    });
    expect((await t.fetch("/")).headers.get("www-authenticate")).toBe('Cookie realm="app"');
    expect((await t.fetch("/util")).headers.get("www-authenticate")).toBe("Custom");
  });

  it("passes `(session, event)` to `validate` and exposes `event.context`", async () => {
    const validate = vi.fn((session: Session<UserData>, event: H3Event) => {
      return event.context.db === "db-client" && session.data.user === "u1";
    });
    mountLogin();
    t.app.use((event) => {
      event.context.db = "db-client";
    });
    t.app.get("/", () => "ok", { middleware: [sessionAuth({ ...config, validate })] });
    const sealed = await sealedCookie();
    const res = await t.fetch("/", { headers: { cookie: `h3-auth=${sealed}` } });
    expect(res.status).toBe(200);
    expect(validate).toHaveBeenCalledTimes(1);
    const [session, event] = validate.mock.calls[0];
    expect(session.data).toEqual({ user: "u1" });
    expect(event.context.db).toBe("db-client");
  });

  it("passes a session written by a previous request (cookie)", async () => {
    mountLogin();
    t.app.get("/", (event) => event.context.sessions?.["h3-auth"]?.data, {
      middleware: [sessionAuth({ ...config, validate: isUser })],
    });
    const sealed = await sealedCookie();
    const res = await t.fetch("/", { headers: { cookie: `h3-auth=${sealed}` } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: "u1" });
  });

  it("passes a session written by a previous request (session header)", async () => {
    mountLogin();
    t.app.get("/", () => "ok", { middleware: [sessionAuth({ ...config, validate: isUser })] });
    const sealed = await sealedCookie();
    const res = await t.fetch("/", { headers: { "x-h3-auth-session": sealed } });
    expect(res.status).toBe(200);
  });

  it("rejects a persisted session that `validate` refuses", async () => {
    mountLogin();
    t.app.get("/", () => "ok", { middleware: [sessionAuth({ ...config, validate: isUser })] });
    const sealed = await sealedCookie("/visit");
    const res = await t.fetch("/", { headers: { cookie: `h3-auth=${sealed}` } });
    expect(res.status).toBe(401);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("supports an async `validate`", async () => {
    mountLogin();
    const validate = async (session: Session<UserData>) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return session.data.user === "u1";
    };
    t.app.get("/", () => "ok", { middleware: [sessionAuth({ ...config, validate })] });
    const sealed = await sealedCookie();
    expect((await t.fetch("/", { headers: { cookie: `h3-auth=${sealed}` } })).status).toBe(200);
    expect((await t.fetch("/")).status).toBe(401);
  });

  it("only treats `true` as valid", async () => {
    t.app.get("/", () => "ok", {
      middleware: [sessionAuth({ ...config, validate: (() => 1) as any })],
    });
    expect((await t.fetch("/")).status).toBe(401);
  });

  it("propagates an error thrown by `validate`", async () => {
    const validate = () => {
      throw new HTTPError({ status: 503, message: "db down" });
    };
    t.app.get("/", () => "ok", { middleware: [sessionAuth({ ...config, validate })] });
    t.app.get("/util", async (event) => {
      await requireSession(event, { ...config, validate });
      return "ok";
    });
    expect((await t.fetch("/")).status).toBe(503);
    expect((await t.fetch("/util")).status).toBe(503);
  });

  it("responds 500 when `validate` is missing or not a function", async () => {
    t.app.get("/", () => "ok", { middleware: [sessionAuth({ ...config } as any)] });
    t.app.get("/util", async (event) => {
      await requireSession(event, { ...config, validate: true } as any);
      return "ok";
    });
    expect((await t.fetch("/")).status).toBe(500);
    expect((await t.fetch("/util")).status).toBe(500);
  });

  it("uses `onUnauthenticated` instead of the 401", async () => {
    let handlerRuns = 0;
    t.app.get(
      "/",
      () => {
        handlerRuns++;
        return "ok";
      },
      {
        middleware: [
          sessionAuth({ ...config, validate: isUser, onUnauthenticated: () => redirect("/login") }),
        ],
      },
    );
    const res = await t.fetch("/");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login");
    expect(handlerRuns).toBe(0);
  });

  it("`requireSession` resolves with the validated session", async () => {
    mountLogin();
    t.app.get("/", async (event) => {
      const session = await requireSession<UserData>(event, {
        ...config,
        validate: (s, e) => e.req.method === "GET" && isUser(s),
      });
      return { user: session.data.user };
    });
    const sealed = await sealedCookie();
    const ok = await t.fetch("/", { headers: { cookie: `h3-auth=${sealed}` } });
    expect(await ok.json()).toEqual({ user: "u1" });
    const anonymous = await t.fetch("/");
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("www-authenticate")).toBe('Session realm="h3-auth"');
    expect(anonymous.headers.getSetCookie()).toEqual([]);
  });

  it("`requireSession` accepts a bare HTTP event", async () => {
    mountLogin();
    const sealed = await sealedCookie();
    const event: HTTPEvent = {
      req: new Request("http://localhost/", { headers: { cookie: `h3-auth=${sealed}` } }),
    };
    const session = await requireSession<UserData>(event, { ...config, validate: isUser });
    expect(session.data.user).toBe("u1");
    const anonymous: HTTPEvent = { req: new Request("http://localhost/") };
    await expect(requireSession(anonymous, { ...config, validate: isUser })).rejects.toMatchObject({
      status: 401,
    });
  });
});
