import { getEventContext, HTTPError } from "../index.ts";

import type { H3Event, H3EventContext, HTTPEvent } from "../index.ts";
import { defineAuthMiddleware } from "./auth-middleware.ts";
import {
  quoteRealm,
  randomJitter,
  timingSafeEqual,
  unauthenticatedError,
} from "./internal/auth.ts";

import type { AuthMiddleware, AuthMiddlewareDefinition } from "./auth-middleware.ts";

type _BasicAuthOptions<E extends HTTPEvent> = {
  /**
   * Validate username for basic auth.
   */
  username: string;

  /***
   * Simple password for basic auth.
   */
  password: string;

  /**
   * Custom validation function for basic auth.
   *
   * When provided, the built-in non-empty check is skipped and this function
   * receives the decoded `username`/`password` as-is, including empty strings
   * (RFC 7617 permits an empty user-id and/or password). It must return `false`
   * to reject empty or otherwise invalid credentials.
   *
   * The third argument is the current event. Inside {@link basicAuth} it is an
   * `H3Event`, so `event.context` is available.
   */
  validate: (username: string, password: string, event: E) => boolean | Promise<boolean>;

  /**
   * Realm for the basic auth challenge.
   *
   * Defaults to "auth".
   */
  realm: string;

  /**
   * Wait a random delay (0-99ms) once before every rejection, so response
   * timing does not distinguish a missing or malformed header from a wrong
   * credential.
   *
   * Defaults to `true`.
   */
  jitter: boolean;
};

export type BasicAuthOptions<E extends HTTPEvent = HTTPEvent> = Partial<_BasicAuthOptions<E>> &
  ({ validate: _BasicAuthOptions<E>["validate"] } | { password: _BasicAuthOptions<E>["password"] });

/**
 * Apply basic authentication for current request.
 *
 * @example
 * import { defineHandler, requireBasicAuth } from "h3";
 * export default defineHandler(async (event) => {
 *   await requireBasicAuth(event, { password: "test" });
 *   return `Hello, ${event.context.basicAuth.username}!`;
 * });
 */
export async function requireBasicAuth<E extends HTTPEvent = HTTPEvent>(
  event: E,
  opts: BasicAuthOptions<NoInfer<E>>,
): Promise<true> {
  if (await checkBasicAuth(event, opts)) {
    return true;
  }
  if (opts.jitter ?? true) {
    await randomJitter();
  }
  throw unauthenticatedError([basicChallenge(opts.realm)]);
}

/**
 * Create a basic authentication middleware.
 *
 * Pass `onUnauthenticated` to respond with something other than the 401 (a
 * redirect, for example). Combine it with other auth middlewares using {@link anyAuth}.
 *
 * @example
 * import { H3, serve, basicAuth } from "h3";
 * const auth = basicAuth({ password: "test" });
 * app.get("/", (event) => `Hello ${event.context.basicAuth?.username}!`, { middleware: [auth] });
 * serve(app, { port: 3000 });
 */
export function basicAuth(
  opts: BasicAuthOptions<H3Event> & Pick<AuthMiddlewareDefinition, "onUnauthenticated">,
): AuthMiddleware {
  return defineAuthMiddleware({
    authenticate: (event) => checkBasicAuth(event, opts),
    challenge: basicChallenge(opts.realm),
    jitter: opts.jitter ?? true,
    onUnauthenticated: opts.onUnauthenticated,
  });
}

/**
 * Check the request's Basic credentials. Sets `context.basicAuth` on success only.
 *
 * Throws only when `opts` is misconfigured.
 */
async function checkBasicAuth<E extends HTTPEvent>(
  event: E,
  opts: BasicAuthOptions<E>,
): Promise<boolean> {
  if (!opts.validate && !opts.password) {
    throw new HTTPError({
      message: "Either 'password' or 'validate' option must be provided",
      status: 500,
    });
  }

  const authHeader = event.req.headers.get("authorization");
  if (!authHeader) {
    return false;
  }
  // RFC 9110: credentials = auth-scheme [ 1*SP token68 ]; allow one or more spaces.
  const b64auth = /^basic +(.+)$/i.exec(authHeader)?.[1];
  if (!b64auth) {
    return false;
  }
  let authDecoded: string;
  try {
    authDecoded = atob(b64auth);
  } catch {
    return false;
  }
  try {
    // RFC 7617: modern clients send credentials as UTF-8 (charset="UTF-8").
    authDecoded = new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(authDecoded, (c) => c.charCodeAt(0)),
    );
  } catch {
    // Not valid UTF-8: keep the Latin-1 interpretation for legacy clients.
  }
  const colonIndex = authDecoded.indexOf(":");
  if (colonIndex === -1) {
    // RFC 7617: credentials must be "user-id ":" password"; reject if missing.
    return false;
  }
  const username = authDecoded.slice(0, colonIndex);
  const password = authDecoded.slice(colonIndex + 1);
  // RFC 7617 allows empty user-id/password; only enforce non-empty when no
  // custom validate function is provided (i.e. plain username/password check).
  if (!opts.validate && (!username || !password)) {
    return false;
  }

  // Evaluate all comparisons unconditionally so failure timing does not
  // distinguish an unknown user from a wrong password.
  const usernameOk = !opts.username || timingSafeEqual(username, opts.username);
  const passwordOk = !opts.password || timingSafeEqual(password, opts.password);
  const validateOk = !opts.validate || (await opts.validate(username, password, event));
  if (!usernameOk || !passwordOk || !validateOk) {
    return false;
  }

  const context = getEventContext<H3EventContext>(event);
  context.basicAuth = { username, password, realm: opts.realm ?? "auth" };

  return true;
}

function basicChallenge(realm: string | undefined): string {
  return `Basic realm="${quoteRealm(realm ?? "auth")}", charset="UTF-8"`;
}
