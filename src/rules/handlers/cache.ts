import { HTTPResponse } from "../../response.ts";
import type { H3Event } from "../../event.ts";
import type { EventHandler } from "../../types/handler.ts";
import type { CacheRuleOptions, RuleHandler } from "../types.ts";
import { lookupEvent } from "../internal/context.ts";

/** Wrap an event handler with an injected cache implementation. */
export type DefineCachedHandler = (handler: EventHandler, opts: CacheRuleOptions) => EventHandler;

/** Options for {@link createCacheRuleHandler}. */
export interface CacheRuleHandlerOptions {
  /** Creates the cached wrapper for a matched route handler. */
  defineCachedHandler: DefineCachedHandler;
  /**
   * Requests the implementation never reads or writes a cache entry for.
   * The rule continues the middleware chain for them instead of dispatching the
   * matched route itself, so an uncacheable request reaches the rest of the app
   * the way a CDN passes one through to its origin. Without it, *every* request
   * to a matched route terminates the chain, whether or not it is cached.
   */
  shouldBypass?: (event: H3Event) => boolean;
  /** Default options merged into every cache rule (rule options win). */
  defaults?: CacheRuleOptions;
  /**
   * Stable cache-key scope. By default, a process-unique scope isolates apps
   * but prevents persistent cache sharing across processes.
   */
  id?: string;
}

const CACHE_GROUP = "h3/route-rules";

/**
 * Route handlers a cache rule is already dispatching, per event.
 *
 * `routeRules()` as *route* middleware (or composed in via
 * `defineHandler({ middleware })`) lands inside the handler this rule
 * dispatches, so the dispatch re-enters the rule with the same event and
 * handler. Unguarded that hangs forever instead of overflowing the stack:
 * ocache dedupes in-flight keys, so the re-entry awaits the resolution it is
 * itself meant to produce. Keyed by handler and not by event alone because one
 * event can legitimately reach the rule for a *different* matched route (a
 * nested app), which must still be cached. Allocated on first dispatch.
 */
let dispatching: WeakMap<H3Event, Set<EventHandler>> | undefined;

// Per-route-handler cache-key scope counter. Only ever appended to a key, never
// parsed; uniqueness within the process is the whole contract.
let scopeCounter = 0;

/**
 * Create a `cache` rule handler from an injected cache wrapper.
 *
 * Cache keys are isolated by handler, method, and route unless `id` or an
 * explicit cache `name` opts into sharing.
 *
 * Registering `routeRules()` as *route* middleware puts this rule inside the
 * handler it dispatches; the re-entrant pass falls through (see {@link dispatching}).
 *
 * Register `routeRules()` after every global middleware that must run for a
 * cached route: this handler dispatches the matched route handler itself rather
 * than calling `next()`, so global middleware registered after `routeRules()` is
 * skipped on *every* cacheable request to a `cache`-matched route — misses
 * included, not only hits. Per-route middleware is unaffected (it is part of the
 * dispatched `~composed` pair).
 *
 * Requests the implementation reports as uncacheable through
 * {@link CacheRuleHandlerOptions.shouldBypass} continue down the chain instead
 * of being dispatched from inside the rule, so which global middleware runs for
 * a matched route can depend on the request.
 */
export function createCacheRuleHandler(opts: CacheRuleHandlerOptions): RuleHandler<"cache"> {
  const defineCached = opts.defineCachedHandler;
  const shouldBypass = opts.shouldBypass;
  const defaults = opts.defaults;
  const id = opts.id;
  const cachedHandlers = new WeakMap<
    EventHandler,
    { scope: string; byRoute: Map<string, EventHandler> }
  >();

  return {
    // order: 3, innermost — it dispatches the route handler itself, so anything
    // that decides whether the route should run at all (`redirect`, `proxy`, a
    // custom gate at the default `0`) must be outside it. See `redirect` for why
    // the terminating rules cannot share an order.
    order: 3,
    handler: (m) =>
      function cacheRouteRule(event, next) {
        // Nothing would be read from or written to the cache: continue the chain
        // so the rest of the app runs, instead of dispatching the route from
        // inside a cache that contributes nothing to this request.
        if (shouldBypass?.(event)) {
          return next();
        }
        const matchedRoute = event.context.matchedRoute;
        if (!matchedRoute) {
          return next();
        }
        // `~composed` is h3's cached `middleware` + `handler` pair for the route,
        // built before any middleware runs (`routeHandler`, `src/h3.ts`). It is
        // absent for routes without per-route middleware — fall back to `handler`.
        const handler = matchedRoute["~composed"] ?? matchedRoute.handler;
        // The method is part of the key because h3 serves `HEAD` from the `GET`
        // route (one handler identity, one route pattern) while a `HEAD`
        // response is body-less by definition: sharing the entry lets a single
        // anonymous `HEAD` store an empty body that every later `GET` is then
        // served for the whole TTL. Only the two cacheable methods are told
        // apart — an implementation without a `shouldBypass` may still be asked
        // to cache another method, and one shared bucket for the rest keeps an
        // `app.all()` route from growing a wrapper per arbitrary method token a
        // client invents.
        const method = event.req.method;
        const key = `${method === "GET" || method === "HEAD" ? method : "*"}:${m.route}:${matchedRoute.route}`;
        let entry = cachedHandlers.get(handler);
        if (!entry) {
          entry = { scope: id ?? `#${++scopeCounter}`, byRoute: new Map() };
          cachedHandlers.set(handler, entry);
        }
        let cachedHandler = entry.byRoute.get(key);
        if (!cachedHandler) {
          cachedHandler = defineCached(handler, {
            group: CACHE_GROUP,
            name: `${entry.scope}:${key}`,
            ...defaults,
            ...m.options,
          });
          entry.byRoute.set(key, cachedHandler);
        }
        // Looked up through views: an isolated handler (`allowContext`) gets
        // an `Object.create(event)` of the event this rule dispatched.
        let active = dispatching && lookupEvent(dispatching, event);
        if (active?.has(handler)) {
          // Inside this handler's own cached dispatch: it is the cache boundary,
          // so continue to the route handler instead of dispatching again.
          return next();
        }
        if (!active) {
          (dispatching ??= new WeakMap()).set(event, (active = new Set()));
        }
        // Never released: a second entry for the same event and handler is
        // re-entrancy whenever it happens, a detached `swr` revalidation included.
        active.add(handler);
        const res = cachedHandler(event);
        return typeof (res as Promise<unknown>)?.then === "function"
          ? (res as Promise<unknown>).then(normalizeResult)
          : normalizeResult(res);
      },
  };
}

/**
 * The route handler has already been dispatched by the cached wrapper, so an
 * empty (`undefined`) result must not reach h3's `callLayer`: it reads that as
 * "unhandled", calls `next()` and dispatches the whole route a second time.
 * Reachable through ocache's `headersOnly` path, which returns the handler's own
 * return value raw (no `toResponse`).
 *
 * An empty `HTTPResponse` is the handled equivalent of a bare `undefined`:
 * `prepareResponse` still merges the staged `event.res` status and headers into
 * it, so post-response rules (`headers`) are unaffected.
 */
function normalizeResult(res: unknown): unknown {
  return res === undefined ? new HTTPResponse(null) : res;
}
