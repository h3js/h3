import { HTTPError } from "../error.ts";
import { kHandled, kNotFound, toError, toResponse } from "../response.ts";
import { kEventNested } from "./internal/nested.ts";
import type { MaybePromise } from "../types/_utils.ts";

import type { H3Event } from "../event.ts";
import type { Middleware } from "../types/handler.ts";
import { assertBodySize } from "./body.ts";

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
      // Inside a nested app (`toMiddleware(app)`, `app.use(subApp.handler)`, ...),
      // `kNotFound` signals fall-through to the outer app rather than a final 404.
      if ((res === kNotFound && ((event as any)[kEventNested] ?? 0) <= 1) || res instanceof Error) {
        throw res;
      }
      return res;
    } catch (rawError: any) {
      // The response is already handled (e.g. a failed Node.js stream, reported to the
      // app error hook): it is not an error to render
      if (rawError === kHandled) {
        throw rawError;
      }
      const normalized =
        rawError === kNotFound
          ? new HTTPError({
              status: 404,
              message: `Cannot find any route matching [${event.req.method}] ${event.url}`,
            })
          : toError(rawError);
      const isHTTPError = HTTPError.isError(normalized);
      const error = isHTTPError ? (normalized as HTTPError) : new HTTPError(normalized as Error);
      if (!isHTTPError) {
        // @ts-expect-error unhandled is readonly for public interface
        error.unhandled = true;
        if ((normalized as Error)?.stack) {
          error.stack = (normalized as Error).stack;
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
