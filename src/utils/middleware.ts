import { HTTPError } from "../error.ts";
import { kHandled, kNotFound, toResponse } from "../response.ts";
import type { MaybePromise } from "../types/_utils.ts";

import type { H3Event } from "../event.ts";
import type { Middleware } from "../types/handler.ts";
import { assertBodySize } from "./body.ts";
import {
  handleMethodNotAllowed,
  type MethodNotAllowedHandler,
} from "./internal/method-not-allowed.ts";

export type { MethodNotAllowedHandler } from "./internal/method-not-allowed.ts";

/**
 * Define a middleware that runs on each request.
 */
export function onRequest(hook: (event: H3Event) => MaybePromise<void>): Middleware {
  return async function _onRequestMiddleware(event) {
    await hook(event);
  };
}

/**
 * Define a middleware that runs after Response is generated.
 *
 * You can return a new Response from the handler to replace the original response.
 */
export function onResponse(hook: (response: Response, event: H3Event) => unknown): Middleware {
  return async function _onResponseMiddleware(event, next) {
    const rawBody = await next();
    const response = await toResponse(rawBody, event);
    const hookResponse = await hook(response, event);
    return hookResponse || response;
  };
}

/**
 * Define a middleware that runs when an error occurs.
 *
 * You can return a new Response from the handler to gracefully handle the error.
 */
export function onError(hook: (error: HTTPError, event: H3Event) => unknown): Middleware {
  return async (event, next) => {
    try {
      const res = await next();
      // No route matched in the app the event belongs to (see `createDispatcher`)
      if (res === kNotFound && event[kNotFound]) {
        throw new HTTPError({
          status: 404,
          message: `Cannot find any route matching [${event.req.method}] ${event.url}`,
        });
      }
      return res;
    } catch (rawError: any) {
      // The response is already handled (e.g. a failed Node.js stream, reported to the
      // app error hook): it is not an error to render
      if (rawError === kHandled) {
        throw rawError;
      }
      const isHTTPError = HTTPError.isError(rawError);
      const error = isHTTPError ? rawError : new HTTPError(rawError);
      if (!isHTTPError) {
        // @ts-expect-error unhandled is readonly for public interface
        error.unhandled = true;
        if (rawError?.stack) {
          error.stack = rawError.stack;
        }
      }
      const hookResponse = await hook(error, event);
      if (hookResponse !== undefined) {
        return hookResponse;
      }
      throw error;
    }
  };
}

/**
 * Define a middleware that limits the request body size to the specified limit.
 *
 * The limit is enforced as the body is read (see {@link assertBodySize}), so an
 * oversized body surfaces as a `413` Request Entity Too Large error when the
 * handler consumes it (an honest oversized `Content-Length` is still rejected
 * up-front). A body the handler never reads is not counted. If you need custom
 * handling, use `assertBodySize` directly.
 *
 * @param limit Body size limit in bytes
 * @see {assertBodySize}
 */
export function bodyLimit(limit: number): Middleware {
  return (event, next) => {
    assertBodySize(event, limit);
    return next();
  };
}

/**
 * Define a middleware that responds with `405 Method Not Allowed` (and an `Allow`
 * header) when the request path matches a route registered for another HTTP method.
 *
 * Absent paths, middleware responses, and handler-generated `404` responses are
 * left untouched. Register after {@link onError} if you want `onError()`
 * middleware to intercept the `405` {@link HTTPError}.
 *
 * @example
 * ```ts
 * import { H3, methodNotAllowed } from "h3";
 *
 * const app = new H3();
 * app.use(methodNotAllowed());
 * app.get("/users/:id", () => "user");
 * // POST /users/1 -> 405 Method Not Allowed (Allow: GET, HEAD)
 * ```
 *
 * @example
 * ```ts
 * app.use(
 *   "/api/**",
 *   methodNotAllowed((event, allowed) =>
 *     new Response("Method Not Allowed", {
 *       status: 405,
 *       headers: { Allow: allowed.join(", ") },
 *     }),
 *   ),
 * );
 * ```
 */
export function methodNotAllowed(handler?: MethodNotAllowedHandler): Middleware {
  return function _methodNotAllowedMiddleware(event, next) {
    const res = next();
    if (res === kNotFound && event[kNotFound]) {
      return handleMethodNotAllowed(event, handler);
    }
    if (typeof (res as PromiseLike<unknown>)?.then === "function") {
      return (res as PromiseLike<unknown>).then((resolved) =>
        resolved === kNotFound && event[kNotFound]
          ? handleMethodNotAllowed(event, handler)
          : resolved,
      );
    }
    return res;
  };
}
