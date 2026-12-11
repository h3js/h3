import { kEventRes, kEventResHeaders } from "../../event.ts";
import type { H3Event } from "../../event.ts";
import { privateCacheDirectives } from "./cache-control.ts";
import { varyNames } from "./vary.ts";

/**
 * Merge staged headers into a response's own headers, in place. `Set-Cookie`, `Server-Timing`
 * and `Vary` are lists: the staged entries are appended to the response's own. Other staged
 * headers replace the response's own, except that a staged `Cache-Control` never drops the
 * response's own `private` or `no-store`.
 */
export function mergeStagedHeaders(target: Headers, staged: Headers): Headers {
  for (const [name, value] of staged) {
    if (name === "set-cookie" || name === "server-timing" || name === "vary") {
      target.append(name, value);
    } else if (name === "cache-control") {
      target.set(name, mergeCacheControl(target.get(name), value));
    } else {
      target.set(name, value);
    }
  }
  return target;
}

/** Read a header staged on `event.res` without creating the response. */
export function getStagedHeader(event: H3Event, name: string): string | null {
  return event[kEventRes]?.[kEventResHeaders]?.get(name) ?? null;
}

/**
 * Take the headers earlier middleware staged on `event.res` out of the event,
 * so the `toResponse` of a cache miss cannot merge them into the shared entry
 * (h3js/h3#1605). They are per-request and go back onto every response, hit
 * or miss, through {@link withStagedHeaders}.
 *
 * `Cache-Control` and `Vary` names other than `origin` stay staged: they
 * decide whether the response may be stored at all, and the cache only sees
 * them in the entry. A middleware staging `private` for an authenticated
 * request must keep that response out of the shared cache, not just off the
 * wire.
 *
 * They stay out of the event rather than being restored onto it: an `swr`
 * revalidation keeps running the handler on this event after the stale
 * response is returned. Error headers are left alone, since an error status
 * is never stored.
 */
export function detachStagedHeaders(event: H3Event): Headers | undefined {
  const res = event[kEventRes];
  const staged = res?.[kEventResHeaders];
  if (!res || !staged) {
    return;
  }
  const kept = new Headers();
  const cacheControl = staged.get("cache-control");
  if (cacheControl !== null) {
    kept.set("cache-control", cacheControl);
    staged.delete("cache-control");
  }
  const vary = staged.get("vary");
  if (vary !== null) {
    // Only `origin` is detached: it declares the per-request CORS headers that
    // are detached with it. Any other name may select what the handler renders
    // (e.g. middleware reading `accept-language` into the context), so the
    // cache must see it and refuse to store an entry it isn't keyed on.
    const names = varyNames(vary);
    const rest = names.filter((name) => name.toLowerCase() !== "origin");
    if (rest.length > 0) {
      kept.set("vary", rest.join(", "));
    }
    if (rest.length === names.length) {
      staged.delete("vary");
    } else {
      staged.set("vary", "origin");
    }
  }
  res[kEventResHeaders] = kept.keys().next().done ? undefined : kept;
  return staged.keys().next().done ? undefined : staged;
}

/**
 * Apply detached staged headers to the response the cache returned. Headers
 * staged during the dispatch (`handleCacheHeaders`, ...) are still on
 * `event.res` and are merged over these by h3 as usual. Like h3, success
 * headers never reach an error response.
 */
export function withStagedHeaders(res: Response, staged: Headers): Response {
  if (res.status >= 400) {
    return res;
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers: mergeStagedHeaders(new Headers(res.headers), staged),
  });
}

/** Put detached headers back under whatever was staged since, for h3 to render. */
export function reattachStagedHeaders(event: H3Event, staged: Headers): void {
  const res = event.res;
  const after = res[kEventResHeaders];
  res[kEventResHeaders] = after ? mergeStagedHeaders(staged, after) : staged;
}

// The own value wins over a staged value, gaining the staged `private` or `no-store` in front of
// it. Only directive names are copied, so a value's unclosed quote never hides the other's.
function mergeCacheControl(own: string | null, staged: string): string {
  if (!own || own === staged || privateCacheDirectives(own).length === 0) {
    return staged;
  }
  const directives = privateCacheDirectives(staged);
  return directives.length > 0 ? `${directives.join(", ")}, ${own}` : own;
}
