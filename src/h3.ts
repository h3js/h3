import { createRouter, addRoute, findRoute } from "rou3";
import { H3Event, kMalformedURL } from "./event.ts";
import { HTTPError } from "./error.ts";
import { toResponse, kNotFound } from "./response.ts";
import {
  callMiddleware,
  composeHandler,
  composeMiddleware,
  normalizeMiddleware,
} from "./middleware.ts";

import type { ComposedMiddleware } from "./middleware.ts";
import { requestWithBaseURL } from "./utils/request.ts";
import { hasEmptySegmentAfterBase, normalizeRoute, stripBase } from "./utils/internal/path.ts";

import type { ServerRequest } from "srvx";
import type { CompiledMatch } from "rou3/compiler";
import type { H3Config, H3CoreConfig, MatchedRoute, RouterContext } from "./types/h3.ts";
import type { H3Plugin } from "./plugin.ts";
import type { H3EventContext } from "./types/context.ts";
import type {
  EventHandler,
  FetchableObject,
  FetchHandler,
  HTTPHandler,
  Middleware,
} from "./types/handler.ts";
import type {
  H3Route,
  HTTPMethod,
  H3 as H3Type,
  H3Core as H3CoreType,
  RouteOptions,
  MiddlewareOptions,
} from "./types/h3.ts";

import { toRequest } from "./utils/request.ts";
import { toEventHandler } from "./handler.ts";

export const NoHandler: EventHandler = () => kNotFound;

export class H3Core implements H3CoreType {
  static "~h3" = true;

  readonly config: H3CoreConfig;

  "~middleware": Middleware[];
  "~routes": H3Route[] = [];

  // Cached dispatch and `~middleware` composition (invalidated by `use()` and `mount()`)
  "~dispatch"?: (event: H3Event, route: MatchedRoute<H3Route> | void) => unknown | Promise<unknown>;
  "~composed"?: ComposedMiddleware;

  constructor(config: H3CoreConfig = {}) {
    this["~middleware"] = [];
    this.config = config;
    this.fetch = this.fetch.bind(this);
    this.handler = this.handler.bind(this);
  }

  fetch(request: ServerRequest): Response | Promise<Response> {
    return this["~request"](request);
  }

  handler(event: H3Event): unknown | Promise<unknown> {
    const route = this["~findRoute"](event);
    if (route) {
      event.context.params = route.params;
      event.context.matchedRoute = route.data;
    }
    return (this["~dispatch"] ??= createDispatcher(this))(event, route);
  }

  "~request"(request: ServerRequest, context?: H3EventContext): Response | Promise<Response> {
    // Create a new event instance
    const event = new H3Event(request, context, this as unknown as H3Type);

    // Execute the handler
    let handlerRes: unknown | Promise<unknown>;
    try {
      if ((event as any)[kMalformedURL] && !this.config.allowMalformedURL) {
        // Reject malformed request URLs before any routing or app logic runs.
        // Opt out with `allowMalformedURL` to receive the raw pathname instead.
        throw new HTTPError({ status: 400, message: "Bad Request" });
      }
      if (this.config.onRequest) {
        const hookRes = this.config.onRequest(event);
        handlerRes =
          typeof hookRes?.then === "function"
            ? hookRes.then(() => this.handler(event))
            : this.handler(event);
      } else {
        handlerRes = this.handler(event);
      }
    } catch (error: any) {
      handlerRes = Promise.reject(error);
    }

    // Prepare response
    return toResponse(handlerRes, event, this.config);
  }

  "~findRoute"(_event: H3Event): MatchedRoute<H3Route> | void {}

  "~addRoute"(_route: H3Route): void {
    this["~routes"].push(_route);
  }

  // Overriding `~getMiddleware` opts out of the precomposed fast path (see `createDispatcher`)
  "~getMiddleware"(_event: H3Event, _route?: MatchedRoute<H3Route>): Middleware[] {
    return this["~middleware"];
  }
}

/**
 * Builds the cached per-app dispatch function. The custom `~getMiddleware` check runs
 * only here — once per composition (first request, or after `use()`/`mount()`
 * invalidation) — never per request.
 */
function createDispatcher(app: H3Core): NonNullable<H3Core["~dispatch"]> {
  // No route matched. When this is the app the event belongs to, mark the miss as final so
  // `onError()` middleware can render it as a 404. Nested in another app, it stays unmarked
  // and the outer app keeps falling through to its own routes.
  const notFound: EventHandler = (event) => {
    if (event.app === app) {
      (event as any)[kNotFound] = true;
    }
    return kNotFound;
  };
  if (app["~getMiddleware"] !== H3Core.prototype["~getMiddleware"]) {
    // Compat: a custom `~getMiddleware` (subclass or instance override)
    // can return per-event middleware, which cannot be precomposed.
    return (event, route) =>
      callMiddleware(
        event,
        app["~getMiddleware"](event, route || undefined),
        routeHandler(route, notFound),
      );
  }
  const middleware = app["~middleware"];
  if (middleware.length === 0) {
    return (event, route) => routeHandler(route, notFound)(event);
  }
  const composed = (app["~composed"] ??= composeMiddleware(middleware));
  return (event, route) => composed(event, routeHandler(route, notFound));
}

function routeHandler(route: MatchedRoute<H3Route> | void, notFound: EventHandler): EventHandler {
  const data = route?.data;
  if (!data) {
    return notFound;
  }
  // Route middleware and handler are fixed at registration: compose them once.
  // The composed pair travels with the route object when copied (mount).
  return data.middleware?.length
    ? (data["~composed"] ??= composeHandler(data.middleware, data.handler))
    : data.handler;
}

export const H3 = /* @__PURE__ */ (() => {
  class H3 extends H3Core {
    "~rou3": RouterContext;
    "~compileRouter": typeof import("rou3/compiler").compileRouter | undefined;
    "~compiledRoute": CompiledMatch<H3Route> | undefined;
    "~compiledStale" = true;
    "~compiledFailed" = false;
    "~compiledRouteCount" = -1;

    constructor(config: H3Config = {}) {
      super(config);
      this["~rou3"] = createRouter();
      this.request = this.request.bind(this);
      if (config.compiledRouter) {
        import("rou3/compiler")
          .then((m) => {
            this["~compileRouter"] = m.compileRouter;
            this["~compiledStale"] = true;
          })
          .catch(() => {
            this["~compiledFailed"] = true;
          });
      }
      config.plugins?.forEach((plugin) => plugin(this as unknown as H3Type));
    }

    register(plugin: H3Plugin) {
      plugin(this as unknown as H3Type);
      return this;
    }

    request(
      _req: ServerRequest | URL | string,
      _init?: RequestInit,
      context?: H3EventContext,
    ): Response | Promise<Response> {
      return this["~request"](toRequest(_req, _init), context);
    }

    mount(base: string, input: FetchHandler | FetchableObject | H3Type) {
      // Same normalization the mounted routes get from `on()`, minus the
      // trailing slash: a base is a prefix, not a route.
      base = !base || base === "/" ? "" : normalizeRoute(base).replace(/\/$/, "");
      if ("handler" in input) {
        if (input["~middleware"].length > 0) {
          this["~middleware"].push((event, next) => {
            const originalPathname = event.url.pathname;
            if (
              !originalPathname.startsWith(base) ||
              (originalPathname.length > base.length && originalPathname[base.length] !== "/")
            ) {
              return next();
            }
            // Not `next()`: skipping the mounted middleware would still let the
            // mounted `/**` routes serve the request without it.
            if (hasEmptySegmentAfterBase(originalPathname, base)) {
              throw new HTTPError({ status: 404 });
            }
            event.url.pathname = stripBase(originalPathname, base);
            const restore = () => {
              event.url.pathname = originalPathname;
            };
            try {
              // Shares the mounted app's own cache (invalidated by its `use()`)
              const composed = (input["~composed"] ??= composeMiddleware(input["~middleware"]));
              const result = composed(event, () => {
                restore();
                return next();
              });
              if (typeof (result as PromiseLike<unknown>)?.then === "function") {
                // Promise.resolve normalizes bare thenables that lack .finally
                return Promise.resolve(result).finally(restore);
              }
              restore();
              return result;
            } catch (err) {
              restore();
              throw err;
            }
          });
          this["~dispatch"] = this["~composed"] = undefined;
        }
        for (const r of input["~routes"]) {
          this["~addRoute"]({
            ...r,
            route: base + r.route,
          });
        }
      } else {
        const fetchHandler = "fetch" in input ? input.fetch : input;
        this.all(`${base}/**`, function _mountedMiddleware(event) {
          if (hasEmptySegmentAfterBase(event.url.pathname, base)) {
            throw new HTTPError({ status: 404 });
          }
          return fetchHandler(requestWithBaseURL(event.req, base, { url: event.url }));
        });
      }
      return this;
    }

    on(
      method: HTTPMethod | Lowercase<HTTPMethod> | "",
      route: string,
      handler: HTTPHandler,
      opts?: RouteOptions,
    ): this {
      const _method = (method || "").toUpperCase();
      route = normalizeRoute(route);
      this["~addRoute"]({
        method: _method as HTTPMethod,
        route,
        handler: toEventHandler(handler)!,
        middleware: opts?.middleware,
        meta: { ...(handler as EventHandler).meta, ...opts?.meta },
      });
      return this;
    }

    all(route: string, handler: HTTPHandler, opts?: RouteOptions) {
      return this.on("", route, handler, opts);
    }

    override "~findRoute"(_event: H3Event): MatchedRoute<H3Route> | void {
      const method = _event.req.method;
      const path = _event.url.pathname;
      if (
        !this["~compiledFailed"] &&
        this["~compileRouter"] &&
        (this["~compiledStale"] || this["~compiledRouteCount"] !== this["~routes"].length)
      ) {
        try {
          this["~compiledRoute"] = this["~compileRouter"]<H3Route>(this["~rou3"]);
          this["~compiledRouteCount"] = this["~routes"].length;
          this["~compiledStale"] = false;
        } catch {
          this["~compiledFailed"] = true;
          this["~compiledRoute"] = undefined;
        }
      }
      const compiled = this["~compiledRoute"];
      let match = compiled
        ? compiled(method, path)
        : findRoute<H3Route>(this["~rou3"], method, path);
      if (match === undefined && method === "HEAD") {
        match = compiled ? compiled("GET", path) : findRoute(this["~rou3"], "GET", path);
      }
      if (compiled && match?.params) {
        match.params = Object.assign(Object.create(null), match.params);
      }
      return match;
    }

    override "~addRoute"(_route: H3Route): void {
      addRoute(this["~rou3"], _route.method, _route.route!, _route);
      super["~addRoute"](_route);
      this["~compiledStale"] = true;
    }

    use(arg1: unknown, arg2?: unknown, arg3?: unknown): this {
      let route: string | undefined;
      let fn: Middleware | H3Type;
      let opts: MiddlewareOptions | undefined;
      if (typeof arg1 === "string") {
        route = arg1;
        fn = arg2 as Middleware | H3Type;
        opts = arg3 as MiddlewareOptions;
      } else {
        fn = arg1 as Middleware | H3Type;
        opts = arg2 as MiddlewareOptions;
      }
      if (typeof fn !== "function" && "handler" in (fn as object)) {
        return this.mount(route || "", fn as unknown as H3Type);
      }
      this["~middleware"].push(normalizeMiddleware(fn as Middleware, { ...opts, route }));
      this["~dispatch"] = this["~composed"] = undefined;
      return this;
    }
  }

  // prettier-ignore
  for (const method of ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS", "CONNECT", "TRACE", "QUERY"] as const) {
    (H3Core as any).prototype[method.toLowerCase()] = function (
      this: H3Type,
      route: string,
      handler: HTTPHandler,
      opts?: RouteOptions,
    ) {
      return this.on(method, route, handler, opts);
    };
  }

  return H3;
})() as unknown as { new (config?: H3Config): H3Type };

export type H3 = H3Type;
