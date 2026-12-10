import { HTTPError } from "../error.ts";
import { defineAuthMiddleware } from "./auth-middleware.ts";
import { quoteRealm, unauthenticatedError } from "./internal/auth.ts";
import { DEFAULT_SESSION_NAME } from "./internal/session.ts";
import { getSession } from "./session.ts";

import type { H3Event, HTTPEvent } from "../event.ts";
import type { AuthMiddleware, AuthMiddlewareDefinition } from "./auth-middleware.ts";
import type { Session, SessionConfig, SessionData } from "./session.ts";

export interface SessionAuthConfig<
  T extends SessionData = SessionData,
  E extends HTTPEvent = HTTPEvent,
> extends SessionConfig {
  /**
   * Decide whether the session is authenticated. Only `true` authenticates.
   *
   * Every request has a session (an anonymous one gets a fresh, empty session),
   * so this check alone defines what "authenticated" means. Look for the data
   * your login stores, such as a user id.
   *
   * An error thrown here propagates as is. It is never treated as a rejection.
   */
  validate: (session: Session<T>, event: E) => boolean | Promise<boolean>;
  /**
   * `WWW-Authenticate` challenge sent with the 401.
   *
   * Defaults to `Session realm="<session name>"`.
   */
  challenge?: string;
}

/*
 * The first overload infers `validate`'s event from `event`. An explicit
 * `requireSession<T>(…)` cannot match it (`E` has no default), so the next two
 * keep the event typed instead of widening it to `HTTPEvent`.
 */
export function requireSession<T extends SessionData, E extends HTTPEvent>(
  event: E,
  config: SessionAuthConfig<T, NoInfer<E>>,
): Promise<Session<T>>;
export function requireSession<T extends SessionData = SessionData>(
  event: H3Event,
  config: SessionAuthConfig<T, H3Event>,
): Promise<Session<T>>;
export function requireSession<T extends SessionData = SessionData>(
  event: HTTPEvent,
  config: SessionAuthConfig<T, HTTPEvent>,
): Promise<Session<T>>;
/**
 * Require an authenticated session for the current request.
 *
 * Reads the session like {@link getSession}, without starting or persisting
 * one, and resolves with it when `validate` returns `true`. Otherwise throws a
 * 401 with a `WWW-Authenticate` challenge.
 *
 * Every request has a session (an anonymous one gets a fresh, empty session),
 * so `validate` alone defines what "authenticated" means.
 *
 * @example
 * import { defineHandler, requireSession } from "h3";
 * export default defineHandler(async (event) => {
 *   const session = await requireSession<{ userId?: string }>(event, {
 *     password: SESSION_SECRET,
 *     validate: (session) => typeof session.data.userId === "string",
 *   });
 *   return `Hello, ${session.data.userId}!`;
 * });
 */
export async function requireSession(
  event: HTTPEvent,
  config: SessionAuthConfig<SessionData, any>,
): Promise<Session> {
  const session = await checkSession(event, config);
  if (!session) {
    throw unauthenticatedError([sessionChallenge(config)]);
  }
  return session;
}

/**
 * Create a middleware that requires an authenticated session.
 *
 * Reads the session like {@link getSession}, without starting or persisting
 * one, and lets the request through when `validate` returns `true`. Otherwise
 * responds with the result of `onUnauthenticated` (a redirect to a login page,
 * for example), or throws a 401 with a `WWW-Authenticate` challenge.
 *
 * Every request has a session (an anonymous one gets a fresh, empty session),
 * so `validate` alone defines what "authenticated" means. Combine it with other
 * auth middlewares using {@link anyAuth}.
 *
 * @example
 * import { H3, redirect, sessionAuth } from "h3";
 * const auth = sessionAuth({
 *   password: SESSION_SECRET,
 *   validate: (session) => typeof session.data.userId === "string",
 *   onUnauthenticated: () => redirect("/login"),
 * });
 * app.get("/dashboard", () => "Welcome!", { middleware: [auth] });
 */
export function sessionAuth<T extends SessionData = SessionData>(
  config: SessionAuthConfig<T, H3Event> & Pick<AuthMiddlewareDefinition, "onUnauthenticated">,
): AuthMiddleware {
  return defineAuthMiddleware({
    authenticate: async (event) => (await checkSession(event, config)) !== undefined,
    challenge: sessionChallenge(config),
    onUnauthenticated: config.onUnauthenticated,
  });
}

/**
 * Resolve with the session when `validate` accepts it.
 *
 * Throws only when `config` is misconfigured or `validate` throws.
 */
async function checkSession<T extends SessionData, E extends HTTPEvent>(
  event: E,
  config: SessionAuthConfig<T, E>,
): Promise<Session<T> | undefined> {
  if (typeof config.validate !== "function") {
    throw new HTTPError({
      message: "The 'validate' option must be a function",
      status: 500,
    });
  }
  const session = await getSession<T>(event, config);
  return (await config.validate(session, event)) === true ? session : undefined;
}

function sessionChallenge(config: Pick<SessionAuthConfig, "challenge" | "name">): string {
  return config.challenge ?? `Session realm="${quoteRealm(config.name || DEFAULT_SESSION_NAME)}"`;
}
