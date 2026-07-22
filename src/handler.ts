import type { ServerRequest } from "srvx";
import { H3Event, type HTTPEvent } from "./event.ts";
import { composeHandler } from "./middleware.ts";
import { toError, toResponse } from "./response.ts";

import type {
  EventHandler,
  EventHandlerObject,
  EventHandlerRequest,
  EventHandlerResponse,
  DynamicEventHandler,
  EventHandlerWithFetch,
  FetchableObject,
  HTTPHandler,
  ResolvedRequest,
} from "./types/handler.ts";
import type { StandardSchemaV1, InferOutput } from "./utils/internal/standard-schema.ts";
import type { H3EventContext } from "./types/context.ts";
import { NoHandler, type H3Core } from "./h3.ts";
import { getRouterParams } from "./utils/request.ts";
import {
  validatedRequest,
  validatedURL,
  validateSource,
  type OnValidateError,
} from "./utils/internal/validate.ts";

// --- event handler ---

export function defineHandler<
  TRequest extends EventHandlerRequest = EventHandlerRequest,
  TResponse = EventHandlerResponse,
>(handler: EventHandler<TRequest, TResponse>): EventHandlerWithFetch<TRequest, TResponse>;

export function defineHandler<
  TRequest extends EventHandlerRequest = EventHandlerRequest,
  TResponse = EventHandlerResponse,
>(def: EventHandlerObject<TRequest, TResponse>): EventHandlerWithFetch<TRequest, TResponse>;

export function defineHandler(input: EventHandler | EventHandlerObject): EventHandlerWithFetch {
  if (typeof input === "function") {
    return handlerWithFetch(input);
  }
  const handler: EventHandler =
    input.handler ||
    (input.fetch
      ? function _fetchHandler(event) {
          return input.fetch!(event.req);
        }
      : NoHandler);

  const composed = input.middleware?.length && composeHandler(input.middleware, handler);
  const eventHandler = handlerWithFetch(composed || handler);

  // When middleware is composed, `.fetch` must stay the composed one: assigning `input` would
  // restore the raw `input.fetch` and requests made through it would bypass the middleware
  return Object.assign(eventHandler, input, composed && { fetch: eventHandler.fetch });
}

// Headers and URL search params store strings. Route params keep the schema's
// output in context, including coerced values such as numbers.
type StringHeaders<T> = {
  [K in keyof T]: Extract<T[K], string>;
};

type QueryValues<T> = {
  [K in keyof T]: Extract<T[K], string | string[]>;
};

export type ValidatedRequest<
  TRequestBody extends StandardSchemaV1,
  TRequestHeaders extends StandardSchemaV1,
  TRequestQuery extends StandardSchemaV1,
> = {
  body: InferOutput<TRequestBody>;
  headers: StringHeaders<InferOutput<TRequestHeaders>>;
  query: QueryValues<InferOutput<TRequestQuery>>;
};

export type ParamsSchema = StandardSchemaV1<unknown, Record<string, unknown>>;

// Only the inner handler receives validated params. The registered handler still accepts raw events.
export type ValidatedHandler<
  TRequest extends EventHandlerRequest,
  TResponse,
  TParams extends ParamsSchema | undefined,
> = [TParams] extends [undefined]
  ? EventHandler<TRequest, TResponse>
  : (
      event: Omit<H3Event<TRequest>, "context"> & {
        readonly context: {
          [K in keyof H3EventContext as K extends "params" ? never : K]: H3EventContext[K];
        } & (TParams extends ParamsSchema
          ? { params: InferOutput<TParams> }
          : Pick<H3EventContext, "params">);
      },
    ) => TResponse;

export type ValidateOptions<
  TRequestBody extends StandardSchemaV1,
  TRequestHeaders extends StandardSchemaV1,
  TRequestQuery extends StandardSchemaV1,
  TParams extends ParamsSchema | undefined = undefined,
> = {
  body?: TRequestBody;
  headers?: TRequestHeaders;
  query?: TRequestQuery;
  /** Decode string params once before validation. Encoded path separators stay encoded. */
  decodeParams?: boolean;
  onError?: OnValidateError;
} & (undefined extends TParams ? { params?: TParams } : { params: TParams });

type ValidatedHandlerDef<
  TRequestBody extends StandardSchemaV1,
  TRequestHeaders extends StandardSchemaV1,
  TRequestQuery extends StandardSchemaV1,
  TResponse extends EventHandlerResponse,
  TParams extends ParamsSchema | undefined = undefined,
> = Omit<EventHandlerObject, "handler"> & {
  handler: ValidatedHandler<
    ValidatedRequest<TRequestBody, TRequestHeaders, TRequestQuery>,
    TResponse,
    TParams
  >;
};

/**
 * Define an event handler with Standard Schema validation for route `params`,
 * `headers`, `query`, and the request `body`.
 *
 * H3 validates params, headers, and query in that order. If a step fails, H3
 * skips the remaining steps and the handler. Body validation stays lazy and
 * runs only when the handler calls `event.req.json()`.
 *
 * The schema output replaces `event.context.params`. Keys the schema strips
 * disappear, and coerced values keep their new types. Later middleware,
 * response hooks, and calls to {@link getRouterParams} see the same output.
 *
 * Set `validate.decodeParams: true` to decode string params before validation.
 * As with `getRouterParams(event, { decode: true })`, encoded path separators
 * stay encoded. Do not decode these values again.
 *
 * @experimental defineValidatedHandler is an experimental feature and API may change.
 */
export function defineValidatedHandler<
  TRequestBody extends StandardSchemaV1,
  TRequestHeaders extends StandardSchemaV1,
  TRequestQuery extends StandardSchemaV1,
  TResponse extends EventHandlerResponse = EventHandlerResponse,
  TParams extends ParamsSchema | undefined = undefined,
>(
  def: ValidatedHandlerDef<TRequestBody, TRequestHeaders, TRequestQuery, TResponse, TParams> & {
    validate: ValidateOptions<TRequestBody, TRequestHeaders, TRequestQuery, TParams>;
  },
): EventHandlerWithFetch<
  ValidatedRequest<TRequestBody, TRequestHeaders, TRequestQuery>,
  Promise<Awaited<TResponse>>
>;

/**
 * @experimental defineValidatedHandler is an experimental feature and API may change.
 */
export function defineValidatedHandler<
  TRequestBody extends StandardSchemaV1,
  TRequestHeaders extends StandardSchemaV1,
  TRequestQuery extends StandardSchemaV1,
  TResponse extends EventHandlerResponse = EventHandlerResponse,
>(
  def: ValidatedHandlerDef<TRequestBody, TRequestHeaders, TRequestQuery, TResponse> & {
    validate?: undefined;
  },
): EventHandlerWithFetch<ValidatedRequest<TRequestBody, TRequestHeaders, TRequestQuery>, TResponse>;

/**
 * @experimental defineValidatedHandler is an experimental feature and API may change.
 */
export function defineValidatedHandler<
  TRequestBody extends StandardSchemaV1,
  TRequestHeaders extends StandardSchemaV1,
  TRequestQuery extends StandardSchemaV1,
  TResponse extends EventHandlerResponse = EventHandlerResponse,
  TParams extends ParamsSchema | undefined = undefined,
>(
  def: ValidatedHandlerDef<
    TRequestBody,
    TRequestHeaders,
    TRequestQuery,
    TResponse,
    TParams | undefined
  > & {
    validate?: ValidateOptions<TRequestBody, TRequestHeaders, TRequestQuery, TParams>;
  },
): EventHandlerWithFetch<
  ValidatedRequest<TRequestBody, TRequestHeaders, TRequestQuery>,
  TResponse | Promise<Awaited<TResponse>>
>;

export function defineValidatedHandler(
  def: ValidatedHandlerDef<
    StandardSchemaV1,
    StandardSchemaV1,
    StandardSchemaV1,
    EventHandlerResponse
  > & {
    validate?: ValidateOptions<
      StandardSchemaV1,
      StandardSchemaV1,
      StandardSchemaV1,
      ParamsSchema | undefined
    >;
  },
): EventHandlerWithFetch<ValidatedRequest<StandardSchemaV1, StandardSchemaV1, StandardSchemaV1>> {
  if (!def.validate) {
    return defineHandler(def);
  }
  return defineHandler({
    ...def,
    handler: async function _validatedHandler(event) {
      const validate = def.validate!;
      if (validate.params) {
        const params = getRouterParams(event, { decode: validate.decodeParams });
        // Replace rather than merge so keys stripped by the schema stay stripped.
        const context: { params?: Record<string, unknown> } = event.context;
        context.params = await validateSource("params", params, validate.params, validate.onError);
      }

      // `H3Event.req` is readonly to users; the validated request replaces it here.
      (event as HTTPEvent).req = await validatedRequest(event.req, validate);
      event.url = await validatedURL(event.url, validate);

      return def.handler(event);
    },
  });
}

// --- handler .fetch ---

function handlerWithFetch<
  TRequest extends EventHandlerRequest = EventHandlerRequest,
  TResponse = EventHandlerResponse,
>(handler: EventHandler<TRequest, TResponse>): EventHandlerWithFetch<TRequest, TResponse> {
  if ("fetch" in handler) {
    return handler as EventHandlerWithFetch<TRequest, TResponse>;
  }
  return Object.assign(handler, {
    fetch: (req: ServerRequest | URL | string): Promise<Response> => {
      if (typeof req === "string") {
        req = new URL(req, "http://_");
      }
      if (req instanceof URL) {
        req = new Request(req);
      }
      const event = new H3Event(req) as H3Event<TRequest>;
      try {
        return Promise.resolve(toResponse(handler(event), event));
      } catch (error: any) {
        return Promise.resolve(toResponse(toError(error), event));
      }
    },
  });
}

//  --- dynamic event handler ---

export function dynamicEventHandler(initial?: EventHandler | FetchableObject): DynamicEventHandler {
  let current = toEventHandler(initial);
  return Object.assign(
    defineHandler(function _dynamicEventHandler(event: H3Event) {
      return current?.(event);
    }),
    {
      set: (handler: EventHandler | FetchableObject) => {
        current = toEventHandler(handler);
      },
    },
  );
}

// --- lazy event handler ---

type MaybePromise<T> = T | Promise<T>;

/* @__NO_SIDE_EFFECTS__ */
export function defineLazyEventHandler<TRequest extends EventHandlerRequest = EventHandlerRequest>(
  loader: () => MaybePromise<HTTPHandler<TRequest>>,
): EventHandlerWithFetch<ResolvedRequest<TRequest>> {
  let handler: EventHandler | undefined;
  let promise: Promise<EventHandler> | undefined;
  const load = () =>
    (promise = Promise.resolve(loader()).then(function resolveLazyHandler(r: any) {
      const resolved = toEventHandler(r) || toEventHandler(r.default);
      if (typeof resolved !== "function") {
        throw new TypeError("Invalid lazy handler", { cause: { resolved: r } });
      }
      return (handler = resolved);
    }));
  // A failed load is never cached. Calls that joined someone else's pending load
  // retry once with their own: on Cloudflare Workers, a load started by a
  // request that was cancelled rejects in every other request awaiting it.
  const run = (p: Promise<EventHandler>, event: H3Event, retry: boolean): Promise<unknown> =>
    p.then(
      (h) => h(event),
      (error) => {
        if (promise === p) {
          promise = undefined;
        }
        if (!retry) {
          throw error;
        }
        return run(promise || load(), event, false);
      },
    );
  return defineHandler(function lazyHandler(event) {
    return handler
      ? handler(event)
      : promise
        ? run(promise, event, true)
        : run(load(), event, false);
  });
}

// --- normalization utils ---

export function toEventHandler<TRequest extends EventHandlerRequest = EventHandlerRequest>(
  handler: HTTPHandler<TRequest> | undefined,
): EventHandler<ResolvedRequest<TRequest>> | undefined {
  if (typeof handler === "function") {
    return handler as EventHandler<ResolvedRequest<TRequest>>;
  }
  if (
    typeof (handler as H3Core)?.handler === "function" &&
    ((handler as H3Core).constructor as Partial<Pick<typeof H3Core, "~h3">> | undefined)?.["~h3"]
  ) {
    return (handler as H3Core).handler as EventHandler<ResolvedRequest<TRequest>>;
  }
  if (typeof handler?.fetch === "function") {
    return function _fetchHandler(event) {
      return handler.fetch(event.req);
    };
  }
}
