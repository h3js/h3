import {
  type ErrorDetails,
  type ErrorInput,
  type ErrorValidation,
  HTTPError,
} from "../../error.ts";

import type { ServerRequest } from "srvx";
import type {
  StandardSchemaV1,
  FailureResult,
  InferOutput,
  Issue,
  Result,
} from "./standard-schema.ts";
import { EmptyObject } from "./obj.ts";

export type ValidateResult<T> = T | true | false | void;

export type ValidateFunction<T, TSchema extends StandardSchemaV1 = StandardSchemaV1<any, T>> =
  | TSchema
  | ((data: unknown) => ValidateResult<T> | Promise<ValidateResult<T>>);

export type ValidateIssues = ReadonlyArray<Issue>;

/**
 * Customize the HTTPError when a schema reports issues or a validation function returns `false`.
 * `defineValidatedHandler` and `defineRoute` also pass the request part that failed as `_source`.
 * Return an HTTPError to throw it unchanged, or supply details such as `status`, `data` and `body`.
 * `data` and `body` are sent to the client as returned.
 */
export type OnValidateError<TSource extends string = string> = (
  result: FailureResult & { _source?: TSource },
) => ErrorDetails;

const VALIDATION_FAILED = "Validation failed";

/**
 * Validates the given data using the provided validation function.
 * @template T The expected type of the validated data.
 * @param data The data to validate.
 * @param fn The validation schema or function to use - can be async.
 * @param error Optional error details or a function that returns error details if validation fails.
 * @returns A Promise that resolves with the validated data if it passes validation, meaning the validation function does not throw and returns a value other than false.
 * @throws {ValidationError} If the validation function returns false or throws an error.
 */
export async function validateData<TSchema extends StandardSchemaV1>(
  data: unknown,
  fn: TSchema,
  options?: { onError?: OnValidateError },
): Promise<InferOutput<TSchema>>;
export async function validateData<T>(
  data: unknown,
  fn: (data: unknown) => ValidateResult<T> | Promise<ValidateResult<T>>,
  options?: { onError?: OnValidateError },
): Promise<T>;
export async function validateData<T>(
  data: unknown,
  fn: ValidateFunction<T>,
  options?: { onError?: OnValidateError },
): Promise<T> {
  if ("~standard" in fn) {
    const output = normalizeResult(fn["~standard"].validate(data));
    const result = output instanceof Promise ? await output : output;
    if (result.issues) {
      throw createValidationError(
        options?.onError?.(result) || {
          message: VALIDATION_FAILED,
          issues: result.issues,
        },
        { validation: { issues: result.issues } },
      );
    }
    return result.value;
  }

  try {
    const output = normalizeResult(fn(data));
    const res = output instanceof Promise ? await output : output;
    if (res === false) {
      const failure: FailureResult = { issues: [{ message: VALIDATION_FAILED }] };
      throw createValidationError(options?.onError?.(failure) || { message: VALIDATION_FAILED }, {
        validation: { issues: failure.issues },
      });
    }
    if (res === true || res === undefined) {
      return data as T;
    }
    return res;
  } catch (error) {
    throw createValidationError(error as Error, { thrown: true });
  }
}

export function validateHeaders(
  req: ServerRequest,
  schema: StandardSchemaV1,
  onError?: OnValidateError,
): void | Promise<void> {
  return validateSource("headers", Object.fromEntries(req.headers), schema, onError, (headers) => {
    for (const [key, value] of Object.entries(headers)) {
      req.headers.set(key, value);
    }
  });
}

// prettier-ignore
const reqBodyKeys = /* @__PURE__ */ new Set(["body", "text", "formData", "arrayBuffer"]);

export function validatedRequest(
  req: ServerRequest,
  validate: { body?: StandardSchemaV1; onError?: OnValidateError },
): ServerRequest {
  return new Proxy(req, {
    get(_target, prop: keyof ServerRequest) {
      if (prop === "json") {
        return function _validatedJson() {
          return req
            .json()
            .catch((error: unknown) => {
              // Keep a real `HTTPError` (e.g. the `413` from an aborted
              // body-limit stream) instead of masking it as `400`.
              if (HTTPError.isError(error)) {
                throw error;
              }
              throw new HTTPError({
                status: 400,
                statusText: "Bad Request",
                message: "Invalid JSON body",
              });
            })
            .then((data) => validate.body!["~standard"].validate(data))
            .then((result) => {
              if (result.issues) {
                throw createValidationError(
                  validate.onError?.({ ...result, _source: "body" }) || {
                    message: VALIDATION_FAILED,
                    issues: result.issues,
                  },
                  { validation: { source: "body", issues: result.issues } },
                );
              }

              return result.value;
            });
        };
      } else if (reqBodyKeys.has(prop)) {
        throw new TypeError(
          `Cannot access .${prop} on request with JSON validation enabled. Use .json() instead.`,
        );
      }
      return Reflect.get(req, prop);
    },
  });
}

export function validateQuery(
  url: URL,
  schema: StandardSchemaV1,
  onError?: OnValidateError,
): void | Promise<void> {
  // `Object.fromEntries(url.searchParams)` keeps only the last value for repeated keys.
  // Collect them as arrays (same shape as `getQuery`) to feed validators the full query.
  const query: Record<string, string | string[]> = new EmptyObject();
  for (const [key, value] of url.searchParams) {
    const prev = query[key];
    if (prev === undefined) {
      query[key] = value;
    } else if (Array.isArray(prev)) {
      prev.push(value);
    } else {
      query[key] = [prev, value];
    }
  }

  return validateSource("query", query, schema, onError, (validatedQuery) => {
    for (const [key, value] of Object.entries(validatedQuery)) {
      if (Array.isArray(value)) {
        url.searchParams.delete(key);
        for (const item of value) {
          url.searchParams.append(key, String(item));
        }
      } else {
        url.searchParams.set(key, String(value));
      }
    }
  });
}

function validateSource<T>(
  source: "headers" | "query",
  data: T,
  schema: StandardSchemaV1,
  onError: OnValidateError | undefined,
  apply: (value: T) => void,
): void | Promise<void> {
  const finish = (result: Result<unknown>) => {
    if (result.issues) {
      throw createValidationError(
        onError?.({ ...result, _source: source }) || {
          message: VALIDATION_FAILED,
          issues: result.issues,
        },
        { validation: { source, issues: result.issues } },
      );
    }
    const value = normalizeResult(result.value as T | Promise<T>);
    return value instanceof Promise ? value.then(apply) : apply(value);
  };

  const result = normalizeResult(schema["~standard"].validate(data));
  return result instanceof Promise ? result.then(finish) : finish(result);
}

// Normalize foreign promises and thenables without reading a `then` getter twice.
function normalizeResult<T>(value: T | Promise<T>): T | Promise<T> {
  if (value instanceof Promise) return value;
  const then = (value as PromiseLike<T>)?.then;
  if (typeof then !== "function") return value;
  // oxlint-disable-next-line unicorn/no-thenable -- let Promise.resolve schedule the captured method
  return Promise.resolve({ then: then.bind(value) });
}

function createValidationError(
  cause: ErrorDetails | FailureResult,
  options?: { thrown?: boolean; validation?: ErrorValidation },
) {
  if (HTTPError.isError(cause)) {
    if (options?.validation && !cause.validation) {
      return Object.create(cause, {
        validation: {
          value: options.validation,
          enumerable: false,
          configurable: true,
        },
      }) as HTTPError;
    }
    return cause;
  }

  // Only plain details returned by onError can opt into sending custom data and body fields to
  // the client: thrown values and Error instances (e.g. an upstream fetch error) keep the defaults.
  const input = cause as ErrorInput;
  const details = options?.thrown || cause instanceof Error ? undefined : input;
  const message = input?.message || VALIDATION_FAILED;

  const error = new HTTPError({
    cause,
    status: input?.status || details?.statusCode || 400,
    statusText: input?.statusText || details?.statusMessage || VALIDATION_FAILED,
    message,
    data:
      details?.data === undefined
        ? {
            issues: (cause as FailureResult)?.issues,
            message: cause instanceof Error ? VALIDATION_FAILED : message,
          }
        : details.data,
    body: details?.body,
  });
  if (options?.validation) {
    (error as { validation?: ErrorValidation }).validation = options.validation;
  }
  return error;
}
