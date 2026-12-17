import type { Session } from "../utils/session.ts";
import type { H3Route } from "./h3.ts";
import type { ResolvedRouteRules } from "./route-rules.ts";
import type { ServerRequestContext } from "srvx";

export interface H3EventContext extends ServerRequestContext {
  /* Matched router parameters */
  params?: Record<string, string>;

  /* Matched middleware parameters */
  middlewareParams?: Record<string, string>;

  /**
   * Matched router Node
   *
   * @experimental The object structure may change in non-major version.
   */
  matchedRoute?: H3Route;

  /* Cached session data */
  sessions?: Record<string, Session>;

  /* Merged rule options for the current route, keyed by rule name */
  routeRules?: Readonly<ResolvedRouteRules>;

  /* Trusted IP Address of client */
  clientAddress?: string;

  /* Basic authentication data, set by `requireBasicAuth` once credentials are accepted */
  basicAuth?: {
    username: string;
    password?: string;
    realm: string;
  };

  /* Server-Timing entries collected via setServerTiming / withServerTiming */
  timing?: Array<{ name: string } & Record<string, unknown>>;
}

/**
 * Narrow the context for one event without changing the context of other handlers.
 * Built-in fields and `declare module` augmentations remain available.
 *
 * @example
 * type AuthContext = TypedH3EventContext<{ user: { id: string } }>;
 */
export type TypedH3EventContext<TContext extends object = {}> = H3EventContext & TContext;
