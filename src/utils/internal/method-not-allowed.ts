import { findRoute } from "rou3";
import { HTTPError } from "../../error.ts";
import { kNotFound } from "../../response.ts";
import type { H3Event } from "../../event.ts";
import type { H3, H3Route, HTTPMethod } from "../../types/h3.ts";

/**
 * Custom handler invoked by {@link methodNotAllowed} when a request path matches
 * a route registered for another HTTP method.
 *
 * Return any H3 response value, throw an {@link HTTPError}, or return `undefined`
 * to fall back to the default `405 Method Not Allowed` error.
 */
export type MethodNotAllowedHandler = (event: H3Event, allowedMethods: HTTPMethod[]) => unknown;

export function handleMethodNotAllowed(event: H3Event, handler?: MethodNotAllowedHandler): unknown {
  const allowed = resolveAllowedMethods(
    event.app as H3 | undefined,
    event.url.pathname,
    event.req.method,
  );
  if (allowed.length === 0) {
    return kNotFound;
  }
  if (handler) {
    const custom = handler(event, allowed);
    if (typeof (custom as PromiseLike<unknown>)?.then === "function") {
      return (custom as PromiseLike<unknown>).then((val) => {
        if (val === undefined) {
          throw createMethodNotAllowedError(event, allowed);
        }
        return val;
      });
    }
    if (custom !== undefined) {
      return custom;
    }
  }
  throw createMethodNotAllowedError(event, allowed);
}

function createMethodNotAllowedError(event: H3Event, allowed: HTTPMethod[]): HTTPError {
  return new HTTPError({
    status: 405,
    statusText: "Method Not Allowed",
    message: `Method [${event.req.method}] is not allowed for ${event.url.pathname}`,
    headers: {
      Allow: allowed.join(", "),
    },
  });
}

interface RegisteredMethodsEntry {
  routes: H3Route[];
  length: number;
  methods: HTTPMethod[];
}

const registeredMethodsCache = new WeakMap<H3, RegisteredMethodsEntry>();

function getRegisteredMethods(app: H3): HTTPMethod[] {
  const routes = app["~routes"];
  const cached = registeredMethodsCache.get(app);
  if (cached && cached.routes === routes && cached.length === routes.length) {
    return cached.methods;
  }
  const seen = new Set<HTTPMethod>();
  for (const route of routes) {
    if (route.method) {
      seen.add(route.method);
    }
  }
  const methods = [...seen];
  registeredMethodsCache.set(app, { routes, length: routes.length, methods });
  return methods;
}

/**
 * Resolve all HTTP methods registered on `app` that match `pathname` on a
 * dispatch miss, using `rou3`'s own `findRoute` so matching semantics stay
 * identical to dispatch.
 */
function resolveAllowedMethods(
  app: H3 | undefined,
  pathname: string,
  skipMethod?: string,
): HTTPMethod[] {
  const rou3 = app?.["~rou3"];
  if (!rou3) {
    return [];
  }
  const path = pathname || "/";
  const methods = getRegisteredMethods(app);
  const allowed: HTTPMethod[] = [];
  let getIndex = -1;
  let hasHead = false;
  for (const method of methods) {
    if (method === skipMethod) {
      continue;
    }
    if (findRoute(rou3, method, path, { params: false })) {
      if (method === "GET") {
        getIndex = allowed.length;
      } else if (method === "HEAD") {
        hasHead = true;
      }
      allowed.push(method);
    }
  }
  // H3 serves HEAD requests via matching GET routes (RFC 9110), so GET implies HEAD.
  if (getIndex !== -1 && !hasHead) {
    allowed.splice(getIndex + 1, 0, "HEAD");
  }
  return allowed;
}
