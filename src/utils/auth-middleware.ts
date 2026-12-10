import { kNotFound } from "../response.ts";
import { randomJitter, unauthenticatedError } from "./internal/auth.ts";

import type { H3Event } from "../event.ts";
import type { Middleware } from "../types/handler.ts";

export interface AuthMiddlewareDefinition {
  /**
   * Decide whether the request is authenticated. Only `true` authenticates.
   *
   * An error thrown (or a rejected promise) propagates as is. It is never
   * treated as a failed authentication.
   */
  authenticate: (event: H3Event) => boolean | Promise<boolean>;
  /**
   * `WWW-Authenticate` challenge(s) sent with the 401, in order.
   */
  challenge?: string | string[];
  /**
   * Wait a random delay (0-99ms) once before rejecting, so response timing does
   * not reveal which check failed.
   *
   * Defaults to `false`.
   */
  jitter?: boolean;
  /**
   * Replace the 401 when the request is not authenticated.
   *
   * The returned value is sent as the response, and the hook may also throw.
   * Returning `undefined` (or nothing) still rejects with the 401, so the
   * request can never fall through to the next middleware or handler.
   */
  onUnauthenticated?: (event: H3Event) => unknown;
}

/**
 * A middleware created by {@link defineAuthMiddleware}.
 *
 * It is a plain `(event, next)` middleware that also carries its normalized
 * definition, which lets {@link anyAuth} compose it.
 */
export type AuthMiddleware = Middleware & {
  readonly "~auth": {
    readonly authenticate: (event: H3Event) => boolean | Promise<boolean>;
    readonly challenges: readonly string[];
    readonly jitter: boolean;
  };
};

/**
 * Create an authentication middleware.
 *
 * When `authenticate` returns `true` the request continues. Otherwise the
 * middleware waits once if `jitter` is enabled, then responds with the result
 * of `onUnauthenticated`, or throws a 401 carrying the `challenge`(s).
 *
 * An `onUnauthenticated` hook that returns `undefined` does not let the request
 * continue: the 401 is sent instead.
 *
 * @example
 * import { H3, defineAuthMiddleware } from "h3";
 * const apiKey = defineAuthMiddleware({
 *   authenticate: (event) => event.req.headers.get("x-api-key") === process.env.API_KEY,
 *   challenge: 'ApiKey realm="api"',
 * });
 * app.get("/api/data", () => ({ ok: true }), { middleware: [apiKey] });
 */
export function defineAuthMiddleware(def: AuthMiddlewareDefinition): AuthMiddleware {
  const { authenticate, onUnauthenticated } = def;
  if (typeof authenticate !== "function") {
    throw new TypeError("[h3] `authenticate` must be a function");
  }
  const challenges = def.challenge === undefined ? [] : [def.challenge].flat();
  const jitter = def.jitter === true;

  const reject = (event: H3Event): unknown => {
    if (!onUnauthenticated) {
      throw unauthenticatedError(challenges);
    }
    const res = onUnauthenticated(event);
    return isPromiseLike(res)
      ? res.then((resolved) => orUnauthenticated(resolved, challenges))
      : orUnauthenticated(res, challenges);
  };

  const middleware: Middleware = (event, next) => {
    const ok = authenticate(event);
    const decide = (result: boolean): unknown =>
      result === true ? next() : jitter ? randomJitter().then(() => reject(event)) : reject(event);
    return isPromiseLike(ok) ? ok.then(decide) : decide(ok);
  };

  return Object.defineProperty(middleware, "~auth", {
    value: Object.freeze({ authenticate, challenges: Object.freeze(challenges), jitter }),
  }) as AuthMiddleware;
}

/**
 * Combine auth middlewares so that passing any one of them authenticates the request.
 *
 * Members are tried in order and the first one that authenticates wins, later
 * ones are not run. When none does, the request is rejected once: it waits
 * once if any member enables `jitter`, then responds with `onUnauthenticated`
 * if given, or else throws a single 401 carrying every member's challenges in
 * order. The members' own `onUnauthenticated` hooks are not used.
 *
 * When a member is Basic auth, the 401 carries its `Basic` challenge, so
 * browsers show their native login prompt. Pass `onUnauthenticated` (a redirect
 * to a login page, for example) to replace the 401 entirely.
 *
 * To require every member instead, list them one after another in the middleware array.
 *
 * Throws at definition time when `members` is empty or contains a middleware
 * that was not created with {@link defineAuthMiddleware}.
 *
 * @example
 * import { anyAuth, basicAuth, redirect, sessionAuth } from "h3";
 * const auth = anyAuth(
 *   [
 *     basicAuth({ password: "test" }),
 *     sessionAuth({ password: SESSION_SECRET, validate: (session) => !!session.data.userId }),
 *   ],
 *   { onUnauthenticated: () => redirect("/login") },
 * );
 * app.get("/dashboard", () => "Welcome!", { middleware: [auth] });
 */
export function anyAuth(
  members: readonly AuthMiddleware[],
  opts: Pick<AuthMiddlewareDefinition, "onUnauthenticated"> = {},
): AuthMiddleware {
  if (!Array.isArray(members) || members.length === 0) {
    throw new TypeError("[h3] `anyAuth` needs at least one member");
  }
  const records = members.map((member, index) => {
    const record = (member as Partial<AuthMiddleware> | undefined)?.["~auth"];
    if (!record) {
      throw new TypeError(
        `[h3] \`anyAuth\` member at index ${index} is not an auth middleware. Create it with \`defineAuthMiddleware\`.`,
      );
    }
    return record;
  });

  const probe = (event: H3Event, from: number): boolean | Promise<boolean> => {
    for (let i = from; i < records.length; i++) {
      const ok = records[i].authenticate(event);
      if (isPromiseLike(ok)) {
        return ok.then((result) => result === true || probe(event, i + 1));
      }
      if (ok === true) {
        return true;
      }
    }
    return false;
  };

  return defineAuthMiddleware({
    authenticate: (event) => probe(event, 0),
    challenge: records.flatMap((record) => record.challenges),
    jitter: records.some((record) => record.jitter),
    onUnauthenticated: opts.onUnauthenticated,
  });
}

function orUnauthenticated(res: unknown, challenges: readonly string[]): unknown {
  // A middleware result of `undefined` or `kNotFound` means "continue", which
  // would let a rejected request reach the handler.
  if (res === undefined || res === kNotFound) {
    throw unauthenticatedError(challenges);
  }
  return res;
}

function isPromiseLike<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return typeof (value as PromiseLike<T> | undefined)?.then === "function";
}
