import type {
  EventHandler,
  EventHandlerRequest,
  FetchableObject,
  HTTPHandler,
  ResolvedRequest,
} from "../types/handler.ts";
import { toEventHandler } from "../handler.ts";
import { HTTPError } from "../error.ts";
import { hasEmptySegmentAfterBase, withoutBase, withoutTrailingSlash } from "./internal/path.ts";
import { requestWithURL } from "./request.ts";
import type { H3Core } from "../h3.ts";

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

  const handler = toEventHandler(input);
  if (!handler) {
    throw new Error("Invalid handler", { cause: input });
  }

  // A `{ fetch }` input only sees the request, so it needs the base stripped from `req.url` too
  const fetchable =
    typeof input !== "function" && handler !== (input as H3Core).handler
      ? (input as FetchableObject)
      : undefined;

  return async function _handlerWithBase(event) {
    const _pathBefore = event.url.pathname || "/";
    if (base !== "/" && hasEmptySegmentAfterBase(_pathBefore, base)) {
      throw new HTTPError({ status: 404 });
    }
    event.url.pathname = withoutBase(event.url.pathname || "/", base);
    try {
      // On Node.js the request may already have the new URL, as it shares `event.url`
      return await (fetchable && base !== "/" && event.req.url !== event.url.href
        ? fetchable.fetch(requestWithURL(event.req, event.url.href))
        : handler(event));
    } finally {
      event.url.pathname = _pathBefore;
    }
  };
}
