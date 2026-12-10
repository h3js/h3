import type {
  AuthMiddleware,
  EventHandler,
  EventHandlerRequest,
  HTTPEvent,
  HTTPHandler,
  H3Event,
  Middleware,
  Session,
  RouteDefinition,
  RouteRules,
  TypedHeaders,
  WebSocketResponse,
} from "../../src/index.ts";
import { H3 } from "../../src/index.ts";
import { describe, it, expectTypeOf } from "vitest";
import {
  defineHandler,
  getQuery,
  readBody,
  readValidatedBody,
  getValidatedQuery,
  defineValidatedHandler,
  defineWebSocketHandler,
  defineLazyEventHandler,
  defineRoute,
  toEventHandler,
  withBase,
  requireBasicAuth,
  requireSession,
  sessionAuth,
  basicAuth,
  defineAuthMiddleware,
  anyAuth,
} from "../../src/index.ts";
import {
  appendHeaders,
  appendResponseHeaders,
  defineEventHandler,
  sendRedirect,
} from "../../src/_deprecated.ts";
import { z } from "zod";

describe("types", () => {
  it("exports TypedHeaders", () => {
    type RequestHeaders = TypedHeaders<{ authorization: string }>;
    const getAuthorization = (headers: RequestHeaders) => headers.get("authorization");
    expectTypeOf(getAuthorization).returns.toEqualTypeOf<string | null>();
  });

  it("event.req.headers uses request header names", () => {
    type HeaderName = Parameters<H3Event["req"]["headers"]["delete"]>[0];
    expectTypeOf<Extract<HeaderName, "Authorization">>().toEqualTypeOf<"Authorization">();
    expectTypeOf<Extract<HeaderName, "X-Powered-By">>().toBeNever();
  });

  type ReqOf<H> = H extends (event: H3Event<infer R>) => any ? R : never;

  describe("eventHandler", () => {
    it("return type (inferred)", () => {
      const handler = defineHandler(() => {
        return {
          foo: "bar",
        };
      });
      const response = handler({} as H3Event);
      expectTypeOf(response).toEqualTypeOf<{ foo: string }>();
    });
  });

  describe("readBody", () => {
    it("untyped", () => {
      defineHandler(async (event) => {
        const body = await readBody(event);
        expectTypeOf(body).toBeUnknown;
      });
    });

    it("typed via generic", () => {
      defineHandler(async (event) => {
        const body = await readBody<string>(event);
        expectTypeOf(body).not.toBeAny();
        expectTypeOf(body!).toBeString;
      });
    });

    it("typed via validator", () => {
      defineHandler(async (event) => {
        const validator = (body: unknown) => body as { id: string };
        const body = await readValidatedBody(event, validator);
        expectTypeOf(body).not.toBeAny();
        expectTypeOf(body).toEqualTypeOf<{ id: string }>;
      });
    });

    it("typed via event handler", () => {
      defineHandler<{ body: { id: string } }>(async (event) => {
        const body = await readBody(event);
        expectTypeOf(body).not.toBeAny();
        expectTypeOf(body).toEqualTypeOf<{ id: string } | undefined>();
      });
    });

    it("typed via validated event handler", () => {
      defineValidatedHandler({
        validate: {
          body: z.object({
            id: z.string(),
          }),
          headers: z.object({
            "x-thing": z.string(),
          }),
          query: z.object({
            search: z.string().optional(),
          }),
        },
        async handler(event) {
          const query = getQuery(event);
          expectTypeOf(query.search).not.toBeAny();
          expectTypeOf(query.search).toEqualTypeOf<string | undefined>();

          // TODO:
          // type PossibleParams = Parameters<typeof event.url.searchParams.get>[0]
          // expectTypeOf<PossibleParams>().toEqualTypeOf<(string & {}) | "search">();

          const value = await event.req.json();
          expectTypeOf(value).toEqualTypeOf<{ id: string }>();

          const body = await readBody(event);
          expectTypeOf(body).not.toBeAny();
          expectTypeOf(body).toEqualTypeOf<{ id: string } | undefined>();
        },
      });
    });
  });

  describe("defineValidatedHandler", () => {
    it("returned handler exposes validated body, query and headers", () => {
      const handler = defineValidatedHandler({
        validate: {
          body: z.object({ title: z.string(), count: z.number() }),
          headers: z.object({ "x-thing": z.string() }),
          query: z.object({ page: z.string().optional() }),
        },
        handler: () => "ok",
      });

      type Req = ReqOf<typeof handler>;

      expectTypeOf<Req["body"]>().toEqualTypeOf<{ title: string; count: number }>();
      expectTypeOf<Req["query"]>().toEqualTypeOf<{ page?: string | undefined }>();
      expectTypeOf<Req["headers"]>().toEqualTypeOf<{ "x-thing": string }>();
    });

    it("keeps array query values", () => {
      const handler = defineValidatedHandler({
        validate: {
          query: z.object({ tag: z.array(z.string()), page: z.string().optional() }),
        },
        handler: (event) => {
          const query = getQuery(event);
          expectTypeOf(query.tag).toEqualTypeOf<string[]>();
          return "ok";
        },
      });

      type Req = ReqOf<typeof handler>;
      expectTypeOf<Req["query"]>().toEqualTypeOf<{ tag: string[]; page?: string | undefined }>();
    });

    it("leaves unvalidated parts of the request empty", () => {
      const bodyOnly = defineValidatedHandler({
        validate: { body: z.object({ title: z.string() }) },
        handler: () => "ok",
      });
      type BodyOnlyReq = ReqOf<typeof bodyOnly>;

      expectTypeOf<BodyOnlyReq["body"]>().toEqualTypeOf<{ title: string }>();
      expectTypeOf<BodyOnlyReq["query"]>().toEqualTypeOf<{}>();
      expectTypeOf<BodyOnlyReq["headers"]>().toEqualTypeOf<{}>();
    });

    it("types the request as unvalidated when no schema is given", () => {
      const unvalidated = defineValidatedHandler({ handler: () => "ok" });
      type UnvalidatedReq = ReqOf<typeof unvalidated>;

      expectTypeOf<UnvalidatedReq["body"]>().toBeUnknown();
      expectTypeOf<UnvalidatedReq["query"]>().toEqualTypeOf<{}>();
      expectTypeOf<UnvalidatedReq["headers"]>().toEqualTypeOf<{}>();
    });

    it("handlers with a concrete request type can be registered on an app", () => {
      const validated = defineValidatedHandler({
        validate: { body: z.object({ title: z.string() }) },
        handler: () => "ok",
      });
      const typed = defineHandler<{ body: { id: string } }, string>(() => "ok");

      new H3().get("/validated", validated).post("/typed", typed).all("/all", validated);

      // @ts-expect-error not an event handler
      new H3().get("/bad", (n: number) => n);
    });
  });

  describe("defineRoute", () => {
    it("keeps the bare RouteDefinition handler untyped", () => {
      expectTypeOf<RouteDefinition["handler"]>().toEqualTypeOf<EventHandler>();
    });

    it("types the handler event from validation schemas", () => {
      defineRoute({
        method: "POST",
        route: "/",
        validate: {
          body: z.object({ title: z.string() }),
          headers: z.object({ "x-thing": z.string() }),
          query: z.object({ tag: z.array(z.string()), page: z.string().optional() }),
        },
        async handler(event) {
          expectTypeOf(await event.req.json()).toEqualTypeOf<{ title: string }>();
          expectTypeOf(await readBody(event)).toEqualTypeOf<{ title: string } | undefined>();
          expectTypeOf(getQuery(event)).toEqualTypeOf<{
            tag: string[];
            page?: string | undefined;
          }>();
          type Req = ReqOf<(e: typeof event) => void>;
          expectTypeOf<Req["headers"]>().toEqualTypeOf<{ "x-thing": string }>();
          return "ok";
        },
      });
    });

    it("leaves unvalidated parts of the request empty", () => {
      defineRoute({
        method: "POST",
        route: "/",
        validate: { body: z.object({ title: z.string() }) },
        handler(event) {
          type Req = ReqOf<(e: typeof event) => void>;
          expectTypeOf<Req["body"]>().toEqualTypeOf<{ title: string }>();
          expectTypeOf<Req["query"]>().toEqualTypeOf<{}>();
          expectTypeOf<Req["headers"]>().toEqualTypeOf<{}>();
          return "ok";
        },
      });
    });

    it("uses the default request type without validation", () => {
      defineRoute({
        method: "GET",
        route: "/",
        handler(event) {
          expectTypeOf(event).toEqualTypeOf<H3Event<EventHandlerRequest>>();
          return "ok";
        },
      });
    });

    it("accepts handlers typed against plain H3Event", () => {
      const plain = (event: H3Event) => event.url.pathname;
      const untyped: EventHandler = plain;
      const validate = { body: z.object({ title: z.string() }) };

      defineRoute({ method: "POST", route: "/", validate, handler: plain });
      defineRoute({ method: "POST", route: "/", validate, handler: untyped });
      defineRoute({ method: "GET", route: "/", handler: untyped });

      const def: RouteDefinition = { method: "GET", route: "/", handler: untyped };
      defineRoute(def);
    });

    it("accepts validate.onError", () => {
      defineRoute({
        method: "POST",
        route: "/",
        validate: {
          body: z.object({ title: z.string() }),
          onError: (result) => {
            expectTypeOf(result._source).toEqualTypeOf<string | undefined>();
            return { status: 422, message: "Invalid", data: result.issues };
          },
        },
        handler: () => "ok",
      });
    });

    it("accepts explicit schema generics", () => {
      const body = z.object({ title: z.string() });
      const def: RouteDefinition<typeof body> = {
        method: "POST",
        route: "/",
        validate: { body },
        handler: async (event) => {
          expectTypeOf(await event.req.json()).toEqualTypeOf<{ title: string }>();
          return "ok";
        },
      };
      defineRoute(def);
    });
  });

  describe("routes", () => {
    it("types the event of an inline method handler", () => {
      new H3().get("/", (event) => {
        expectTypeOf(event).toEqualTypeOf<H3Event<EventHandlerRequest>>();
        return "ok";
      });
    });

    it("types the event of an inline `on` handler", () => {
      new H3().on("GET", "/", (event) => {
        expectTypeOf(event).toEqualTypeOf<H3Event<EventHandlerRequest>>();
        return "ok";
      });
    });

    it("accepts a handler with a concrete request type in an untyped slot", () => {
      expectTypeOf<EventHandler<{ body: { id: string } }>>().toExtend<HTTPHandler>();
    });
  });

  describe("handler passthrough", () => {
    const handler = defineValidatedHandler({
      validate: { body: z.object({ title: z.string() }) },
      handler: () => "ok",
    });

    it("keeps the request type through toEventHandler", () => {
      const normalized = toEventHandler(handler)!;
      expectTypeOf<ReqOf<typeof normalized>["body"]>().toEqualTypeOf<{ title: string }>();
    });

    it("keeps the request type through withBase", () => {
      const based = withBase("/api", handler);
      expectTypeOf<ReqOf<typeof based>["body"]>().toEqualTypeOf<{ title: string }>();
    });

    it("keeps the request type through defineLazyEventHandler", () => {
      const lazy = defineLazyEventHandler(() => handler);
      expectTypeOf<ReqOf<typeof lazy>["body"]>().toEqualTypeOf<{ title: string }>();
    });

    it("does not leak any for a plain HTTPHandler", () => {
      const plain = handler as HTTPHandler;

      const normalized = toEventHandler(plain)!;
      expectTypeOf<ReqOf<typeof normalized>>().not.toBeAny();
      expectTypeOf<ReqOf<typeof normalized>>().toEqualTypeOf<EventHandlerRequest>();

      const based = withBase("/api", plain);
      expectTypeOf<ReqOf<typeof based>>().not.toBeAny();
      expectTypeOf<ReqOf<typeof based>>().toEqualTypeOf<EventHandlerRequest>();

      const lazy = defineLazyEventHandler(() => plain);
      expectTypeOf<ReqOf<typeof lazy>>().not.toBeAny();
      expectTypeOf<ReqOf<typeof lazy>>().toEqualTypeOf<EventHandlerRequest>();
    });

    it("uses the default request type for an H3 instance", () => {
      const normalized = toEventHandler(new H3())!;
      expectTypeOf<ReqOf<typeof normalized>>().not.toBeAny();
      expectTypeOf<ReqOf<typeof normalized>>().toEqualTypeOf<EventHandlerRequest>();
    });
  });

  describe("getQuery", () => {
    it("untyped", () => {
      defineHandler((event) => {
        const query = getQuery(event);
        expectTypeOf(query).not.toBeAny();
        expectTypeOf(query).toEqualTypeOf<Partial<Record<string, string | string[]>>>();
      });
    });

    it("typed via generic", () => {
      defineHandler((event) => {
        const query = getQuery<{ id: string }>(event);
        expectTypeOf(query).not.toBeAny();
        expectTypeOf(query).toEqualTypeOf<{ id: string }>();
      });
    });

    it("typed via validator", () => {
      defineHandler(async (event) => {
        const validator = (body: unknown) => body as { id: string };
        const body = await getValidatedQuery(event, validator);
        expectTypeOf(body).not.toBeAny();
        expectTypeOf(body).toEqualTypeOf<{ id: string }>();
      });
    });

    it("typed via zod schema", () => {
      defineHandler(async (event) => {
        const query = await getValidatedQuery(
          event,
          z.object({
            search: z.string().optional(),
          }),
        );
        expectTypeOf(query).not.toBeAny();
        expectTypeOf(query).toEqualTypeOf<{ search?: string | undefined }>();
      });
    });

    it("typed via zod schema in defineEventHandler object", () => {
      defineEventHandler({
        async handler(event) {
          const query = await getValidatedQuery(
            event,
            z.object({
              search: z.string().optional(),
            }),
          );
          expectTypeOf(query).not.toBeAny();
          expectTypeOf(query).toEqualTypeOf<{ search?: string | undefined }>();
        },
      });
    });

    it("typed via event handler", () => {
      defineHandler<{ query: { id: string } }>((event) => {
        const query = getQuery(event);
        expectTypeOf(query).not.toBeAny();
        expectTypeOf(query).toEqualTypeOf<{ id: string }>();
      });
    });
  });

  describe("defineWebSocketHandler", () => {
    it("exposes crossws on the returned response type without a cast", () => {
      // https://github.com/h3js/h3/issues/1258
      // Given a WebSocket handler defined via defineWebSocketHandler
      const wsHandler = defineWebSocketHandler({ message: () => {} });
      // When the handler is invoked directly (as crossws adapters do)
      const res = wsHandler({} as H3Event);
      // Then `crossws` must be visible on the returned type, with no `as any` cast
      expectTypeOf(res).toHaveProperty("crossws");
    });

    it("still types the http fallback handler's return value", () => {
      // Given a WebSocket handler with an http fallback returning a string
      const wsHandler = defineWebSocketHandler({ message: () => {} }, () => "hello");
      const res = wsHandler({} as H3Event);
      // Then the returned type is the union of the WebSocket response
      // (with `crossws` visible) and the http handler's return type —
      // neither branch is widened away.
      expectTypeOf(res).toExtend<string | (Response & { crossws?: unknown })>();
      expectTypeOf(res).not.toBeUnknown();
    });

    it("types an async hooks factory's return value without a cast", async () => {
      // Given a WebSocket handler defined with an async hooks factory
      const wsHandler = defineWebSocketHandler(async (_event) => {
        await Promise.resolve();
        return { message: () => {} };
      });
      // When the handler is invoked directly (as crossws adapters do)
      const res = wsHandler({} as H3Event);
      // Then the return type must itself be the union of the sync response
      // and a Promise of it, not just `WebSocketResponse`. Otherwise
      // await-ing a sync-typed value would be a no-op and this assertion
      // would pass regardless of whether the factory was actually awaited.
      expectTypeOf(res).toEqualTypeOf<WebSocketResponse | Promise<WebSocketResponse>>();
      // And the resolved value still exposes `crossws` with no cast.
      const awaited = await res;
      expectTypeOf(awaited).toHaveProperty("crossws");
    });
  });
});

// Route rules are declared empty by h3 and filled in by modules
// (`h3-rules`, Nitro, ...) through declaration merging.
declare module "../../src/index.ts" {
  interface RouteRules {
    swr?: number | boolean;
  }
}

describe("routeRules", () => {
  it("augmented keys merge into the interface used by the event context", () => {
    defineHandler((event) => {
      // The augmentation reaches `RouteRules` through h3's re-export, so the
      // key keeps its declared type rather than widening to `any`/`unknown`.
      expectTypeOf(event.context.routeRules?.swr).toEqualTypeOf<number | boolean | undefined>();
    });
  });

  it("stays closed for keys nobody declared", () => {
    defineHandler((event) => {
      // @ts-expect-error unknown rule keys are a compile error until augmented
      event.context.routeRules?.notDeclaredAnywhere;
    });
  });

  it("exposes matched rules as readonly", () => {
    defineHandler((event) => {
      // Matchers are typically memoized, so a matched object can be shared
      // between requests. Rules are readonly even though augmenters declare
      // their keys as mutable.
      // @ts-expect-error matched rules must not be mutated in place
      event.context.routeRules.swr = 60;
    });
  });

  it("allows replacing the whole object", () => {
    defineHandler((event) => {
      // How rule modules attach matched rules (see Nitro's generated middleware).
      event.context.routeRules = {} as RouteRules;
    });
  });
});

describe("deprecated v1 signatures", () => {
  // The v1 signature took a headers record; the implementation still iterates one
  // with `Object.entries`, so the declared `string` makes the export uncallable.
  it("appendResponseHeaders takes a headers record", () => {
    expectTypeOf(appendResponseHeaders).toBeCallableWith({} as H3Event, { "x-foo": "bar" });
    expectTypeOf(appendHeaders).toBeCallableWith({} as H3Event, { "x-foo": "bar" });
  });

  // v1 defaulted to 302 and the delegated `redirect()` still does, so the status is optional.
  it("sendRedirect leaves the status code optional", () => {
    expectTypeOf(sendRedirect).toBeCallableWith({} as H3Event, "/target");
  });
});

describe("basicAuth context", () => {
  // `requireBasicAuth` has a single write site and it always assigns `username`
  // (a `slice` result) and `realm` (`opts.realm ?? "auth"`) as strings, so
  // reading them back must not require a redundant `undefined` check.
  // `password` stays optional so it can be dropped from the context later
  // without a breaking type change.
  it("exposes username and realm as strings once set", () => {
    defineHandler(async (event) => {
      await requireBasicAuth(event, { password: "test" });
      const auth = event.context.basicAuth!;
      expectTypeOf(auth.username).toEqualTypeOf<string>();
      expectTypeOf(auth.password).toEqualTypeOf<string | undefined>();
      expectTypeOf(auth.realm).toEqualTypeOf<string>();
    });
  });

  // The property itself stays optional: it is absent until a request authenticates.
  it("stays optional until a request is authenticated", () => {
    defineHandler((event) => {
      expectTypeOf(event.context.basicAuth).toEqualTypeOf<
        { username: string; password?: string; realm: string } | undefined
      >();
    });
  });
});

describe("auth guards", () => {
  type UserData = { user: string };
  const password = "1234567123456712345671234567123456712345671234567";

  it("auth middlewares are plain middlewares", () => {
    expectTypeOf(basicAuth({ password: "x" })).toEqualTypeOf<AuthMiddleware>();
    expectTypeOf(basicAuth({ password: "x" })).toExtend<Middleware>();
    expectTypeOf(sessionAuth({ password, validate: () => true })).toExtend<Middleware>();
    expectTypeOf(defineAuthMiddleware({ authenticate: () => true })).toExtend<Middleware>();
    expectTypeOf(anyAuth([basicAuth({ password: "x" })])).toEqualTypeOf<AuthMiddleware>();
  });

  it("anyAuth refuses plain middlewares", () => {
    const plain: Middleware = (_event, next) => next();
    // @ts-expect-error a plain middleware carries no auth record
    anyAuth([plain]);
  });

  it("middleware callbacks receive H3Event", () => {
    defineAuthMiddleware({
      authenticate: (event) => {
        expectTypeOf(event).toEqualTypeOf<H3Event>();
        return true;
      },
      onUnauthenticated: (event) => expectTypeOf(event).toEqualTypeOf<H3Event>(),
    });
    basicAuth({
      validate: (username, password, event) => {
        expectTypeOf(username).toEqualTypeOf<string>();
        expectTypeOf(password).toEqualTypeOf<string>();
        expectTypeOf(event).toEqualTypeOf<H3Event>();
        return true;
      },
      onUnauthenticated: (event) => expectTypeOf(event).toEqualTypeOf<H3Event>(),
    });
    sessionAuth<UserData>({
      password,
      validate: (session, event) => {
        expectTypeOf(session).toEqualTypeOf<Session<UserData>>();
        expectTypeOf(event).toEqualTypeOf<H3Event>();
        return true;
      },
    });
    anyAuth([basicAuth({ password: "x" })], {
      onUnauthenticated: (event) => expectTypeOf(event).toEqualTypeOf<H3Event>(),
    });
  });

  it("authenticate / validate may be sync or async", () => {
    defineAuthMiddleware({ authenticate: async () => true });
    sessionAuth({ password, validate: async () => true });
    basicAuth({ validate: async () => true });
    // @ts-expect-error must resolve to a boolean
    defineAuthMiddleware({ authenticate: () => "yes" });
  });

  it("requireBasicAuth types `validate`'s event as the event passed in", () => {
    defineHandler(async (event) => {
      await requireBasicAuth(event, {
        validate: (_u, _p, e) => {
          expectTypeOf(e).toEqualTypeOf<H3Event<EventHandlerRequest>>();
          return true;
        },
      });
    });
    const bare = {} as HTTPEvent;
    expectTypeOf(
      requireBasicAuth(bare, {
        validate: (_u, _p, e) => {
          expectTypeOf(e).toEqualTypeOf<HTTPEvent>();
          return true;
        },
      }),
    ).toEqualTypeOf<Promise<true>>();
    requireBasicAuth(bare, {
      // @ts-expect-error a bare HTTP event has no context
      validate: (_u, _p, e: H3Event) => !!e.context,
    });
  });

  it("requireSession types `validate`'s event as the event passed in", () => {
    defineHandler(async (event) => {
      const inferred = await requireSession(event, {
        password,
        validate: (session, e) => {
          expectTypeOf(e).toEqualTypeOf<H3Event<EventHandlerRequest>>();
          expectTypeOf(session).toEqualTypeOf<Session>();
          return true;
        },
      });
      expectTypeOf(inferred).toEqualTypeOf<Session>();

      // Explicit session data must not reset the event type
      const explicit = await requireSession<UserData>(event, {
        password,
        validate: (session, e) => {
          expectTypeOf(e).toEqualTypeOf<H3Event>();
          expectTypeOf(session).toEqualTypeOf<Session<UserData>>();
          return true;
        },
      });
      expectTypeOf(explicit).toEqualTypeOf<Session<UserData>>();
    });

    const bare = {} as HTTPEvent;
    requireSession(bare, {
      password,
      validate: (_session, e) => {
        expectTypeOf(e).toEqualTypeOf<HTTPEvent>();
        return true;
      },
    });
    requireSession<UserData>(bare, {
      password,
      validate: (session, e) => {
        expectTypeOf(e).toEqualTypeOf<HTTPEvent>();
        expectTypeOf(session).toEqualTypeOf<Session<UserData>>();
        return true;
      },
    });
    // @ts-expect-error `validate` is required
    requireSession(bare, { password });
  });
});
