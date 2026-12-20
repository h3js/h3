import { H3Event, type HTTPEvent } from "../event.ts";
import type { H3EventContext } from "../types/context.ts";
import type { ServerRequestContext } from "srvx";

/**
 * Checks if the input is an H3Event object.
 * @param input - The input to check.
 * @returns True if the input is an H3Event object, false otherwise.
 * @see H3Event
 */
export function isEvent(input: any): input is H3Event {
  return input instanceof H3Event || input?.constructor?.__is_event__;
}

/**
 * Checks if the input is an object with `{ req: Request }` signature.
 * @param input - The input to check.
 * @returns True if the input is `{ req: Request }`
 */
export function isHTTPEvent(input: any): input is HTTPEvent {
  return input?.req instanceof Request;
}

/**
 * Get the event context or initialize it on `req.context` if missing.
 */
export function getEventContext<T extends ServerRequestContext>(
  event: HTTPEvent & { readonly context: T },
): T;
export function getEventContext<T extends ServerRequestContext | H3EventContext>(
  event: HTTPEvent | H3Event,
): T;
export function getEventContext<T extends ServerRequestContext | H3EventContext>(
  event: HTTPEvent | H3Event,
): T {
  if ((event as H3Event).context) {
    return (event as H3Event).context as T;
  }
  event.req.context ??= {};
  return event.req.context as T;
}

export function mockEvent(
  _request: string | URL | Request,
  options?: RequestInit & { h3?: H3EventContext },
): H3Event {
  let request: Request;
  const init: (RequestInit & { duplex?: string }) | undefined = options;
  if (init?.body && !init.duplex) {
    init.duplex = "half";
  }
  if (typeof _request === "string") {
    let url = _request;
    if (url[0] === "/") {
      url = `http://localhost${url}`;
    }
    request = new Request(url, options);
  } else if (options || _request instanceof URL) {
    request = new Request(_request, options);
  } else {
    request = _request;
  }
  return new H3Event(request);
}
