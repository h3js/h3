import type {
  EventHandler,
  EventHandlerRequest,
  FetchableObject,
  HTTPHandler,
  ResolvedRequest,
} from "../types/handler.ts";
import type { H3Core } from "../h3.ts";
import { toEventHandler } from "../handler.ts";
import { HTTPError } from "../error.ts";
import { requestWithBaseURL } from "./request.ts";
import { hasEmptySegmentAfterBase, withoutBase, withoutTrailingSlash } from "./internal/path.ts";

/**
 * Returns a new event handler that removes the base url of the event before calling the original handler.
 *
 * @example
 * const api = new H3()
 *  .get("/", () => "Hello API!");
 * const app = new H3()
 *  .use("/api/**", withBase("/api", api.handler));
 *
 * @param base The base path to prefix.
 * @param handler The event handler to use with the adapted path.
 */
export function withBase<TRequest extends EventHandlerRequest = EventHandlerRequest>(
  base: string,
  input: HTTPHandler<TRequest>,
): EventHandler<ResolvedRequest<TRequest>> {
  base = withoutTrailingSlash(base);

  // Plain `{ fetch }` handlers only receive `req`, so `event.url` mutation alone won't strip `base`.
  const fetchable =
    typeof input === "object" &&
    input !== null &&
    !(
      typeof (input as H3Core).handler === "function" &&
      ((input as H3Core).constructor as Partial<Pick<typeof H3Core, "~h3">> | undefined)?.["~h3"]
    ) &&
    typeof (input as FetchableObject).fetch === "function"
      ? (input as FetchableObject)
      : undefined;

  const handler = fetchable ? undefined : toEventHandler(input);
  if (!fetchable && !handler) {
    throw new Error("Invalid handler", { cause: input });
  }

  return async function _handlerWithBase(event) {
    const _pathBefore = event.url.pathname || "/";
    if (base !== "/" && hasEmptySegmentAfterBase(_pathBefore, base)) {
      throw new HTTPError({ status: 404 });
    }
    if (fetchable) {
      return fetchable.fetch(
        base === "/" ? event.req : requestWithBaseURL(event.req, base, { url: event.url }),
      );
    }
    event.url.pathname = withoutBase(event.url.pathname || "/", base);
    try {
      return await handler!(event);
    } finally {
      event.url.pathname = _pathBefore;
    }
  };
}
