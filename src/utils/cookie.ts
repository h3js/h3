import type { CookieSerializeOptions } from "cookie-es";
import type { H3Event, HTTPEvent } from "../event.ts";
import { parseCookie, serializeCookie, parseSetCookie } from "cookie-es";
import { validateData } from "./internal/validate.ts";
import type { StandardSchemaV1, FailureResult, InferOutput } from "./internal/standard-schema.ts";
import type { ValidateResult, OnValidateError } from "./internal/validate.ts";
import type { ErrorDetails } from "../error.ts";
import { HTTPError } from "../error.ts";

const CHUNKED_COOKIE = "__chunked__";

// The limit is approximately 4KB, but may vary by browser and server. We leave some room to be safe.
const CHUNKS_MAX_LENGTH = 4000;

const kParsedCookies = /* @__PURE__ */ Symbol("h3.parsedCookies");

type CookieCache = [raw: string, cookies: Record<string, string | undefined>];
type EventWithCookieCache = HTTPEvent & { [kParsedCookies]?: CookieCache };

function _parseCookies(event: HTTPEvent): Record<string, string | undefined> {
  const raw = event.req.headers.get("cookie") || "";
  const hasOwnCache = Object.hasOwn(event, kParsedCookies);
  const cached = hasOwnCache ? (event as EventWithCookieCache)[kParsedCookies] : undefined;
  if (cached && cached[0] === raw) {
    return cached[1];
  }
  const cookies = parseCookie(raw);
  if (hasOwnCache) {
    Reflect.set(event, kParsedCookies, [raw, cookies]);
  } else if (Object.isExtensible(event)) {
    Reflect.defineProperty(event, kParsedCookies, {
      value: [raw, cookies],
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }
  return cookies;
}

/**
 * Parse the request to get HTTP Cookie header string and returning an object of all cookie name-value pairs.
 * @param event {HTTPEvent} H3 event or req passed by h3 handler
 * @returns Object of cookie name-value pairs
 * ```ts
 * const cookies = parseCookies(event)
 * ```
 */
export function parseCookies(event: HTTPEvent): Record<string, string | undefined> {
  return Object.assign(
    Object.create(null) as Record<string, string | undefined>,
    _parseCookies(event),
  );
}

/**
 * Get and validate all cookies using a Standard Schema or custom validator.
 *
 * @example
 * app.get("/", async (event) => {
 *   const cookies = await getValidatedCookies(event, z.object({
 *     session: z.string(),
 *     theme: z.enum(["light", "dark"]).optional(),
 *   }));
 * });
 */
export function getValidatedCookies<TEvent extends HTTPEvent, S extends StandardSchemaV1<any, any>>(
  event: TEvent,
  validate: S,
  options?: { onError?: (result: FailureResult) => ErrorDetails },
): Promise<InferOutput<S>>;
export function getValidatedCookies<TEvent extends HTTPEvent, TOutput>(
  event: TEvent,
  validate: (
    data: Record<string, string | undefined>,
  ) => ValidateResult<TOutput> | Promise<ValidateResult<TOutput>>,
  options?: { onError?: () => ErrorDetails },
): Promise<TOutput>;
export function getValidatedCookies(
  event: HTTPEvent,
  validate: any,
  options?: { onError?: OnValidateError },
): Promise<any> {
  const cookies = parseCookies(event);
  return validateData(cookies, validate, options);
}

/**
 * Get a cookie value by name.
 * @param event {HTTPEvent} H3 event or req passed by h3 handler
 * @param name Name of the cookie to get
 * @returns {*} Value of the cookie (String or undefined)
 * ```ts
 * const authorization = getCookie(request, 'Authorization')
 * ```
 */
export function getCookie(event: HTTPEvent, name: string): string | undefined {
  return _parseCookies(event)[name];
}

/**
 * Set a cookie value by name.
 * @param event {H3Event} H3 event or res passed by h3 handler
 * @param name Name of the cookie to set
 * @param value Value of the cookie to set
 * @param options {CookieSerializeOptions} Options for serializing the cookie
 * ```ts
 * setCookie(res, 'Authorization', '1234567')
 * ```
 */
export function setCookie(
  event: H3Event,
  name: string,
  value: string,
  options?: CookieSerializeOptions,
): void {
  // Serialize cookie
  const { encode, stringify, ...attrs } = options ?? {};
  const newCookie = serializeCookie({ name, value, path: "/", ...attrs }, { encode, stringify });

  // Check and add only not any other set-cookie headers already set
  const currentCookies = event.res.headers.getSetCookie();
  if (currentCookies.length === 0) {
    event.res.headers.set("set-cookie", newCookie);
    return;
  }

  // Fast path: no existing cookie shares the same name, simply append
  const namePrefix = `${name}=`;
  if (!currentCookies.some((cookie) => cookie.startsWith(namePrefix))) {
    event.res.headers.append("set-cookie", newCookie);
    return;
  }

  // Merge and deduplicate unique set-cookie headers
  const newCookieKey = _getDistinctCookieKey(name, options || {});
  event.res.headers.delete("set-cookie");
  for (const cookie of currentCookies) {
    const parsed = parseSetCookie(cookie);
    // `parseSetCookie` returns `undefined` for cookies it cannot understand (oversized
    // name+value, prototype-conflicting names). Fall back to the same name-only check
    // used by the fast path above, so unrelated cookies are kept instead of dropped.
    const isReplaced = parsed
      ? _getDistinctCookieKey(cookie.split("=")?.[0], parsed) === newCookieKey
      : cookie.startsWith(namePrefix);
    if (isReplaced) {
      continue;
    }
    event.res.headers.append("set-cookie", cookie);
  }
  event.res.headers.append("set-cookie", newCookie);
}

/**
 * Remove a cookie by name.
 * @param event {H3Event} H3 event or res passed by h3 handler
 * @param name Name of the cookie to delete
 * @param serializeOptions {CookieSerializeOptions} Cookie options
 * ```ts
 * deleteCookie(res, 'SessionId')
 * ```
 */
export function deleteCookie(
  event: H3Event,
  name: string,
  serializeOptions?: CookieSerializeOptions,
): void {
  setCookie(event, name, "", {
    ...serializeOptions,
    maxAge: 0,
  });
}

/**
 * Get a chunked cookie value by name. Will join chunks together.
 * @param event {HTTPEvent} { req: Request }
 * @param name Name of the cookie to get
 * @returns {*} Value of the cookie (String or undefined)
 * ```ts
 * const session = getChunkedCookie(event, 'Session')
 * ```
 */
export function getChunkedCookie(event: HTTPEvent, name: string): string | undefined {
  const cookies = _parseCookies(event);
  const mainCookie = cookies[name];
  if (!mainCookie || !mainCookie.startsWith(CHUNKED_COOKIE)) {
    return mainCookie;
  }

  const chunksCount = getChunkedCookieCount(mainCookie);
  if (chunksCount === 0) {
    return undefined;
  }

  const chunks = [];
  for (let i = 1; i <= chunksCount; i++) {
    const chunk = cookies[chunkCookieName(name, i)];
    if (!chunk) {
      return undefined;
    }
    chunks.push(chunk);
  }

  return chunks.join("");
}

/**
 * Set a cookie value by name. Chunked cookies will be created as needed.
 * @param event {H3Event} H3 event or res passed by h3 handler
 * @param name Name of the cookie to set
 * @param value Value of the cookie to set
 * @param options {CookieSerializeOptions} Options for serializing the cookie
 * ```ts
 * setCookie(res, 'Session', '<session data>')
 * ```
 */
export function setChunkedCookie(
  event: H3Event,
  name: string,
  value: string,
  options?: CookieSerializeOptions & { chunkMaxLength?: number },
): void {
  const chunkMaxLength = options?.chunkMaxLength || CHUNKS_MAX_LENGTH;
  const chunks = splitCookieValue(value, chunkMaxLength, options?.encode || encodeURIComponent);
  if (!chunks) {
    throw new HTTPError({
      status: 500,
      message: `Cannot set chunked cookie "${name}": a single character does not fit in chunkMaxLength (${chunkMaxLength}) once encoded.`,
    });
  }
  const chunkCount = chunks.length;

  // Reject values that would need more chunks than the reader (`getChunkedCookie`)
  // supports. Beyond this the reader returns `undefined`, so the write would be
  // silently unreadable (data loss) and would emit more Set-Cookie headers than
  // browsers accept.
  if (chunkCount > MAX_CHUNKED_COOKIE_COUNT) {
    throw new HTTPError({
      status: 500,
      message: `Cannot set chunked cookie "${name}": value needs more than ${MAX_CHUNKED_COOKIE_COUNT} chunks.`,
    });
  }

  // delete any prior left over chunks if the cookie is updated
  const previousChunkCount = getPreviousChunkCount(event, name);
  // Number of chunk cookies (`name.N`) written for the new value. Values that
  // fit in a single cookie are stored unchunked, so no chunks are written.
  const newChunkCount = chunkCount <= 1 ? 0 : chunkCount;
  for (let i = newChunkCount + 1; i <= previousChunkCount; i++) {
    deleteCookie(event, chunkCookieName(name, i), options);
  }

  if (chunkCount <= 1) {
    // If the value is small enough, just set it as a normal cookie
    setCookie(event, name, value, options);
    return;
  }

  // If the value is too large, we need to chunk it
  const mainCookieValue = `${CHUNKED_COOKIE}${chunkCount}`;
  setCookie(event, name, mainCookieValue, options);

  for (let i = 1; i <= chunkCount; i++) {
    setCookie(event, chunkCookieName(name, i), chunks[i - 1]!, options);
  }
}

/**
 * Remove a set of chunked cookies by name.
 * @param event {H3Event} H3 event or res passed by h3 handler
 * @param name Name of the cookie to delete
 * @param serializeOptions {CookieSerializeOptions} Cookie options
 * ```ts
 * deleteCookie(res, 'Session')
 * ```
 */
export function deleteChunkedCookie(
  event: H3Event,
  name: string,
  serializeOptions?: CookieSerializeOptions,
): void {
  const chunksCount = getPreviousChunkCount(event, name);
  deleteCookie(event, name, serializeOptions);

  for (let i = 1; i <= chunksCount; i++) {
    deleteCookie(event, chunkCookieName(name, i), serializeOptions);
  }
}

/**
 * Cookies are unique by "cookie-name, domain-value, and path-value".
 * Partitioned (CHIPS) cookies live in a separate jar, so `partitioned` is part of the identity too.
 *
 * @see https://httpwg.org/specs/rfc6265.html#rfc.section.4.1.2
 * @see https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/Privacy_sandbox/Partitioned_cookies
 */
function _getDistinctCookieKey(
  name: string,
  options: { domain?: string; path?: string; partitioned?: boolean },
) {
  // Domain is case-insensitive and a leading "." is ignored (RFC 6265).
  const domain = (options.domain || "").replace(/^\./, "").toLowerCase();
  return [name, domain, options.path || "/", options.partitioned ? "1" : "0"].join(";");
}

// Maximum number of chunks allowed for chunked cookies.
// 100 chunks × ~4KB = ~400KB, far beyond any practical cookie size.
const MAX_CHUNKED_COOKIE_COUNT = 100;

function getChunkedCookieCount(cookie: string | undefined): number {
  if (!cookie?.startsWith(CHUNKED_COOKIE)) {
    return Number.NaN;
  }
  const count = Number.parseInt(cookie.slice(CHUNKED_COOKIE.length));
  if (Number.isNaN(count) || count < 0 || count > MAX_CHUNKED_COOKIE_COUNT) {
    return Number.NaN;
  }
  return count;
}

/**
 * Number of `name.N` chunks that may exist for `name`: those the client sent
 * and those already staged on the response earlier in the same request.
 */
function getPreviousChunkCount(event: H3Event, name: string): number {
  let count = getChunkedCookieCount(getCookie(event, name)) || 0;
  const prefix = `${name}.`;
  for (const cookie of event.res.headers.getSetCookie()) {
    if (cookie.startsWith(prefix)) {
      const index = cookie.slice(prefix.length, cookie.indexOf("="));
      const chunk = /^\d+$/.test(index) ? Number(index) : 0;
      if (chunk > count && chunk <= MAX_CHUNKED_COOKIE_COUNT) {
        count = chunk;
      }
    }
  }
  return count;
}

/**
 * Split `value` so that each chunk *as serialized* (after `encode`) fits in
 * `maxLength`: percent-encoding can triple (or, for non-ASCII, multiply by
 * up to nine) the stored size. Splits on code point boundaries, since a lone
 * surrogate cannot be encoded, and measures whole candidate chunks so custom
 * encoders whose output length is not per-character additive (e.g. base64)
 * are sized correctly. Returns `undefined` when a single code point cannot fit.
 * Stops once the chunk cap is exceeded.
 */
function splitCookieValue(
  value: string,
  maxLength: number,
  encode: (value: string) => string,
): string[] | undefined {
  const chars = Array.from(value);
  const slice = (start: number, end: number) => chars.slice(start, end).join("");
  const fits = (start: number, end: number) => encode(slice(start, end)).length <= maxLength;
  const chunks: string[] = [];
  let start = 0;
  while (start < chars.length) {
    if (!fits(start, start + 1)) {
      return undefined;
    }
    // Largest `end` whose chunk still fits: `lo` fits, `hi` does not (or is
    // past the end). Gallop from `maxLength` code points, then bisect.
    let lo = start + 1;
    let hi = chars.length + 1;
    let probe = Math.min(start + maxLength, chars.length);
    while (probe > lo) {
      if (!fits(start, probe)) {
        hi = probe;
        break;
      }
      lo = probe;
      probe = Math.min(start + (probe - start) * 2, chars.length);
    }
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1;
      if (fits(start, mid)) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    chunks.push(slice(start, lo));
    if (chunks.length > MAX_CHUNKED_COOKIE_COUNT) {
      return chunks;
    }
    start = lo;
  }
  return chunks;
}

function chunkCookieName(name: string, chunkNumber: number): string {
  return `${name}.${chunkNumber}`;
}
