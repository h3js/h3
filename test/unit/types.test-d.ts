import type {
  EventHandler,
  EventHandlerRequest,
  HTTPHandler,
  H3Event,
  RouteDefinition,
  RouteRules,
  TypedHeaders,
  WebSocketResponse,
} from "../../src/index.ts";
import { H3 } from "../../src/index.ts";
import type { InferRouteParams } from "rou3";
import { describe, it, expectTypeOf } from "vitest";
import {
  defineHandler,
  getQuery,
  getRouterParam,
  getRouterParams,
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
  withCacheIsolation,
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
        expectTypeOf(event).toEqualTypeOf<H3Event<{ routerParams: undefined }>>();
        return "ok";
      });
    });

    it("types the event of an inline `on` handler", () => {
      new H3().on("GET", "/", (event) => {
        expectTypeOf(event).toEqualTypeOf<H3Event<{ routerParams: undefined }>>();
        return "ok";
      });
    });

    it("accepts a handler with a concrete request type in an untyped slot", () => {
      expectTypeOf<EventHandler<{ body: { id: string } }>>().toExtend<HTTPHandler>();
    });
  });

  describe("routerParams inference", () => {
    it("should infer router params from EventHandlerRequest (non-optional)", () => {
      defineHandler<{
        routerParams: { id: string; name: string };
      }>((event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{
          id: string;
          name: string;
        }>();
        expectTypeOf(event.context.params.id).toEqualTypeOf<string>();
        expectTypeOf(event.context.params.name).toEqualTypeOf<string>();
      });
    });

    it("should default to optional Record<string, string> when no routerParams specified", () => {
      defineHandler((event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<Record<string, string> | undefined>();
      });
    });

    it("should work with specific param types (non-optional)", () => {
      defineHandler<{
        routerParams: { userId: string; postId: string };
      }>((event) => {
        const userId = event.context.params.userId;
        const postId = event.context.params.postId;
        expectTypeOf(userId).toEqualTypeOf<string>();
        expectTypeOf(postId).toEqualTypeOf<string>();
      });
    });

    it("should work with getRouterParams helper", () => {
      defineHandler<{
        routerParams: { id: string; slug: string };
      }>((event) => {
        const params = getRouterParams(event);
        expectTypeOf(params).toEqualTypeOf<{ id: string; slug: string }>();
        expectTypeOf(params.id).toEqualTypeOf<string>();
        expectTypeOf(params.slug).toEqualTypeOf<string>();
      });
    });

    it("should work with getRouterParam helper", () => {
      defineHandler<{
        routerParams: { id: string; slug: string };
      }>((event) => {
        const id = getRouterParam(event, "id");
        const slug = getRouterParam(event, "slug");
        expectTypeOf(id).toEqualTypeOf<string>();
        expectTypeOf(slug).toEqualTypeOf<string>();
      });
    });

    it("getRouterParam should provide autocomplete for param keys", () => {
      defineHandler<{
        routerParams: { userId: string; postId: string };
      }>((event) => {
        // This should only allow "userId" | "postId" as the second parameter
        const userId = getRouterParam(event, "userId");
        expectTypeOf(userId).toEqualTypeOf<string>();
      });
    });
  });

  describe("app route inference", () => {
    describe("simple dynamic routes", () => {
      it("should infer params from app.get()", () => {
        const app = new H3();

        app.get("/users/:id", (event) => {
          expectTypeOf(event.context.params).toEqualTypeOf<{ id: string }>();
          expectTypeOf(event.context.params.id).toEqualTypeOf<string>();
        });
      });

      it("should infer params from app.post()", () => {
        const app = new H3();

        app.post("/users/:id", (event) => {
          expectTypeOf(event.context.params).toEqualTypeOf<{ id: string }>();
          expectTypeOf(event.context.params.id).toEqualTypeOf<string>();
        });
      });

      it("should not infer params from static route", () => {
        const app = new H3();

        app.get("/about", (event) => {
          expectTypeOf(event.context.params).toEqualTypeOf<undefined>();
        });
      });
    });

    it("infers optional captures without requiring their values", () => {
      expectTypeOf<InferRouteParams<"/users/:id?">>().toEqualTypeOf<{
        id: string | undefined;
      }>();
      new H3().get("/users/:id?", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ id?: string } | undefined>();
        expectTypeOf(event.context.params?.id).toEqualTypeOf<string | undefined>();
        expectTypeOf(getRouterParam(event, "id")).toEqualTypeOf<string | undefined>();
      });
      new H3().get("/users/:userId/posts/:postId?", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{
          userId: string;
          postId?: string;
        }>();
      });
      new H3().get("/files/:path*", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ path?: string } | undefined>();
      });
    });

    it("infers the name of a regex-constrained param", () => {
      new H3().get("/users/:id(\\d+)", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ id: string }>();
      });
    });

    it("infers one-or-more repeat params as required strings", () => {
      expectTypeOf<InferRouteParams<"/files/:path+">>().toEqualTypeOf<{ path: string }>();
      new H3().get("/files/:path+", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ path: string }>();
        expectTypeOf(getRouterParams(event)).toEqualTypeOf<{ path: string }>();
        expectTypeOf(getRouterParam(event, "path")).toEqualTypeOf<string>();
      });
      new H3().get("/files/:path+/edit", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ path: string }>();
      });
    });

    it("infers a non-trailing wildcard as a required numbered capture", () => {
      expectTypeOf<InferRouteParams<"/files/*/edit">>().toEqualTypeOf<{ "0": string }>();
      new H3().get("/files/*/edit", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ "0": string }>();
        expectTypeOf(getRouterParams(event)).toEqualTypeOf<{ "0": string }>();
        expectTypeOf(getRouterParam(event, "0")).toEqualTypeOf<string>();
      });
    });

    it("infers a trailing wildcard as an optional numbered capture", () => {
      expectTypeOf<InferRouteParams<"/files/*">>().toEqualTypeOf<{
        "0": string | undefined;
      }>();
      new H3().get("/files/*", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ "0"?: string } | undefined>();
        expectTypeOf(getRouterParams(event)).toEqualTypeOf<{ "0"?: string } | undefined>();
        expectTypeOf(getRouterParam(event, "0")).toEqualTypeOf<string | undefined>();
      });
      new H3().get("/users/:id/files/*", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ id: string; "0"?: string }>();
        expectTypeOf(getRouterParam(event, "id")).toEqualTypeOf<string>();
      });
      new H3().get("/files/*/", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ "0"?: string } | undefined>();
      });
    });

    it("infers a bare catch-all's numbered capture and legacy alias as optional", () => {
      expectTypeOf<InferRouteParams<"/files/**">>().toEqualTypeOf<{
        "0": string | undefined;
        _?: string;
      }>();
      new H3().get("/files/**", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<
          { "0"?: string; _?: string } | undefined
        >();
        expectTypeOf(getRouterParam(event, "0")).toEqualTypeOf<string | undefined>();
        expectTypeOf(getRouterParam(event, "_")).toEqualTypeOf<string | undefined>();
      });
      new H3().get("/files/**/:name", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{
          "0"?: string;
          _?: string;
          name: string;
        }>();
        expectTypeOf(getRouterParam(event, "name")).toEqualTypeOf<string>();
      });
    });

    it("infers a named catch-all as a required capture without numbered keys", () => {
      expectTypeOf<InferRouteParams<"/files/**:path">>().toEqualTypeOf<{ path: string }>();
      new H3().get("/files/**:path", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ path: string }>();
        expectTypeOf(getRouterParams(event)).toEqualTypeOf<{ path: string }>();
        expectTypeOf(getRouterParam(event, "path")).toEqualTypeOf<string>();
      });
      new H3().get("/files/**:path/:name", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ path: string; name: string }>();
      });
    });

    it("infers captures inside required brace groups", () => {
      expectTypeOf<InferRouteParams<"/users{/:id}">>().toEqualTypeOf<{ id: string }>();
      new H3().get("/users{/:id}", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ id: string }>();
        expectTypeOf(getRouterParam(event, "id")).toEqualTypeOf<string>();
      });
      new H3().get("/users{all}", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<undefined>();
      });
    });

    it("infers captures inside optional brace groups", () => {
      expectTypeOf<InferRouteParams<"/users{/:id}?">>().toEqualTypeOf<{
        id: string | undefined;
      }>();
      new H3().get("/users{/:id}?", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ id?: string } | undefined>();
        expectTypeOf(getRouterParams(event)).toEqualTypeOf<{ id?: string } | undefined>();
        expectTypeOf(getRouterParam(event, "id")).toEqualTypeOf<string | undefined>();
      });
      new H3().get("/files{/*}?", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ "0"?: string } | undefined>();
      });
      new H3().get("/users{all}?", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<undefined>();
      });
    });

    it("infers an optional inline group alongside a required constrained param", () => {
      expectTypeOf<InferRouteParams<"/blog/:id(\\d+){-:title}?">>().toEqualTypeOf<{
        id: string;
        title: string | undefined;
      }>();
      new H3().get("/blog/:id(\\d+){-:title}?", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{ id: string; title?: string }>();
        expectTypeOf(getRouterParams(event)).toEqualTypeOf<{ id: string; title?: string }>();
        expectTypeOf(getRouterParam(event, "id")).toEqualTypeOf<string>();
        expectTypeOf(getRouterParam(event, "title")).toEqualTypeOf<string | undefined>();
      });
    });

    describe("multiple dynamic segments", () => {
      it("should infer params from app.get()", () => {
        const app = new H3();

        app.get("/users/:userId/posts/:postId", (event) => {
          expectTypeOf(event.context.params).toEqualTypeOf<{
            userId: string;
            postId: string;
          }>();
          expectTypeOf(event.context.params.userId).toEqualTypeOf<string>();
          expectTypeOf(event.context.params.postId).toEqualTypeOf<string>();
        });
      });

      it("should infer params from app.post()", () => {
        const app = new H3();

        app.post("/users/:userId/posts/:postId", (event) => {
          expectTypeOf(event.context.params).toEqualTypeOf<{
            userId: string;
            postId: string;
          }>();
          expectTypeOf(event.context.params.userId).toEqualTypeOf<string>();
          expectTypeOf(event.context.params.postId).toEqualTypeOf<string>();
        });
      });
    });

    it("should infer params from app.on()", () => {
      const app = new H3();

      app.on("GET", "/products/:productId", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<{
          productId: string;
        }>();
        expectTypeOf(event.context.params.productId).toEqualTypeOf<string>();
      });
    });

    it("should infer static routes as undefined params", () => {
      const app = new H3();

      app.get("/users", (event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<undefined>();
      });

      app.post("/users/list", (event) => {
        const params = getRouterParams(event);
        expectTypeOf(params).toEqualTypeOf<undefined>();
      });
    });

    it("should use generic types for reusable handlers", () => {
      const app = new H3();

      const handler = defineHandler((event) => {
        expectTypeOf(event.context.params).toEqualTypeOf<Record<string, string> | undefined>();

        const params = getRouterParams(event);
        expectTypeOf(params).toEqualTypeOf<Record<string, string> | undefined>();

        const id = getRouterParam(event, "id");
        expectTypeOf(id).toEqualTypeOf<string | undefined>();
      });

      app.get("/users/:id", handler);
      app.get(
        "/posts/:id",
        defineHandler((event) => {
          expectTypeOf(event.context.params).toEqualTypeOf<{ id: string }>();

          const params = getRouterParams(event);
          expectTypeOf(params).toEqualTypeOf<{ id: string }>();

          const id = getRouterParam(event, "id");
          expectTypeOf(id).toEqualTypeOf<string>();
        }),
      );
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

describe("withCacheIsolation", () => {
  // The wrapper is async, so a synchronous handler's result comes back as a Promise.
  it("returns a Promise of the handler result", () => {
    const isolated = withCacheIsolation(() => new Response("ok"));
    expectTypeOf(isolated({} as H3Event)).toEqualTypeOf<Promise<Response>>();
    expectTypeOf(withCacheIsolation(async () => "hello")({} as H3Event)).toEqualTypeOf<
      Promise<string>
    >();
  });

  it("keeps the properties of the wrapped handler", () => {
    const handler = Object.assign(() => "hello", { invalidate: async () => {} });
    expectTypeOf(withCacheIsolation(handler).invalidate).toEqualTypeOf<() => Promise<void>>();
  });
});
