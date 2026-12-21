import { HTTPError } from "../../error.ts";
import { kEventDispose, kEventRes } from "../../event.ts";
import type { H3Event } from "../../event.ts";
import { kNotFound } from "../../response.ts";
import type { H3EventContext } from "../../types/context.ts";
import { EmptyObject } from "../../utils/internal/obj.ts";
import type { ServerRequest } from "srvx";

/**
 * Context keys h3 sets from the route match. The path they come from is part
 * of every cache key, so they always reach an isolated handler, unkeyed.
 */
const ROUTE_CONTEXT_KEYS = ["params", "middlewareParams", "matchedRoute", "routeRules"] as const;

/** Whether `key` is one of the route-match keys that are always kept. */
export function isRouteContextKey(key: string): boolean {
  return (ROUTE_CONTEXT_KEYS as readonly string[]).includes(key);
}

/** Event state that must stay on the real event when the handler writes through a view. */
const FORWARDED_KEYS = [kEventRes, kEventDispose, kNotFound] as const;

/**
 * Read per-event state for an event or a view of it: a view made with
 * `Object.create(event)` (the isolated event below, or a cache layer's own
 * narrowed view) is not the key the state was stored under.
 */
export function lookupEvent<V>(map: WeakMap<H3Event, V>, event: H3Event): V | undefined {
  for (let target: H3Event | null = event; target; target = Object.getPrototypeOf(target)) {
    const value = map.get(target);
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

/**
 * Serialize the kept context values to canonical JSON (object keys sorted,
 * `undefined` values left out). The handler gets this string parsed back, so
 * it sees exactly what the cache key covers, as a copy no caller can change.
 *
 * Only plain data has a faithful copy: `null`, booleans, finite numbers,
 * strings, arrays and plain objects of these. Anything else (a class instance,
 * `Date`, `Map`, function, `bigint`, a cycle) throws a `500` rather than being
 * keyed by a lossy form.
 */
export function snapshotContext(context: H3EventContext, keys: readonly string[]): string {
  const kept: Record<string, unknown> = {};
  for (const key of keys) {
    kept[key] = context[key];
  }
  return serialize(kept, "", []);
}

function serialize(value: unknown, path: string, parents: object[]): string {
  switch (typeof value) {
    case "string":
    case "boolean": {
      return JSON.stringify(value);
    }
    case "number": {
      if (Number.isFinite(value)) {
        return JSON.stringify(value);
      }
      break;
    }
    case "object": {
      if (value === null) {
        return "null";
      }
      if (parents.includes(value)) {
        break;
      }
      parents.push(value);
      let json: string | undefined;
      if (Array.isArray(value)) {
        const items: string[] = [];
        for (let i = 0; i < value.length; i++) {
          if (value[i] === undefined) {
            throw unkeyable(`${path}[${i}]`);
          }
          items.push(serialize(value[i], `${path}[${i}]`, parents));
        }
        json = `[${items.join(",")}]`;
      } else {
        const proto = Object.getPrototypeOf(value);
        if (proto === Object.prototype || proto === null) {
          const entries: string[] = [];
          for (const key of Object.keys(value).sort()) {
            const item = (value as Record<string, unknown>)[key];
            if (item !== undefined) {
              const itemPath = path ? `${path}.${key}` : key;
              entries.push(`${JSON.stringify(key)}:${serialize(item, itemPath, parents)}`);
            }
          }
          json = `{${entries.join(",")}}`;
        }
      }
      parents.pop();
      if (json !== undefined) {
        return json;
      }
      break;
    }
  }
  throw unkeyable(path);
}

function unkeyable(path: string): HTTPError {
  return new HTTPError({
    status: 500,
    message: `Cache rule cannot key the context value \`${path}\` kept by \`allowContext\`: only plain JSON data (null, booleans, finite numbers, strings, arrays and plain objects) can be kept.`,
  });
}

/**
 * A view of `event` for a cached handler: its own context, holding only the
 * route-match keys and the kept values from `snapshot`, seen through both
 * `event.context` and `event.req.context`, and a request without the
 * platform's `runtime` (so `event.runtime` and `event.node` are `undefined`).
 *
 * Nothing is written to `event` itself, so its context is intact for later
 * middleware, and the view stays isolated however long the handler runs (an
 * `swr` refresh or a streamed body outlives the caller's response). The
 * prepared response (`event.res`), dispose state and not-found marker are
 * forwarded to `event`: headers and cookies the handler sets still reach the
 * client.
 */
export function createIsolatedEvent(event: H3Event, snapshot: string): H3Event {
  const source = event.context;
  const context: H3EventContext = new EmptyObject();
  for (const key of ROUTE_CONTEXT_KEYS) {
    const value = source[key];
    if (value !== undefined) {
      // Shallow-copy the per-request param maps so the handler cannot edit the caller's.
      (context as Record<string, unknown>)[key] =
        key === "params" || key === "middlewareParams" ? { ...value } : value;
    }
  }
  Object.assign(context, JSON.parse(snapshot));

  const original = event.req;
  const req = new Request(original.url, {
    method: original.method,
    headers: original.headers,
    signal: original.signal,
  }) as ServerRequest;
  req.context = context;
  // Extending the request's lifetime exposes no visitor data; an `swr` refresh relies on it.
  if (typeof original.waitUntil === "function") {
    req.waitUntil = original.waitUntil.bind(original);
  }

  const descriptors: PropertyDescriptorMap = {
    req: { value: req, writable: true, enumerable: true, configurable: true },
    context: { value: context, enumerable: true, configurable: true },
  };
  for (const key of FORWARDED_KEYS) {
    descriptors[key] = {
      get: () => event[key],
      set: (value) => {
        (event as unknown as Record<PropertyKey, unknown>)[key] = value;
      },
      configurable: true,
    };
  }
  return Object.create(event, descriptors);
}
