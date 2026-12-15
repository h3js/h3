import { type ErrorDetails, type ErrorInput, HTTPError } from "../../error.ts";

import type { ServerRequest } from "srvx";
import type { StandardSchemaV1, FailureResult, InferOutput, Issue } from "./standard-schema.ts";
import { EmptyObject } from "./obj.ts";

export type ValidateResult<T> = T | true | false | void;

export type ValidateFunction<T, TSchema extends StandardSchemaV1 = StandardSchemaV1<any, T>> =
  | TSchema
  | ((data: unknown) => ValidateResult<T> | Promise<ValidateResult<T>>);

export type ValidateIssues = ReadonlyArray<Issue>;

/**
 * Customize the HTTPError when a schema reports issues or a validation function returns `false`.
 * `defineValidatedHandler` and `defineRoute` also pass the request part that failed as `source`.
 * Return an HTTPError to throw it unchanged, or supply details such as `status`, `data` and `body`.
 */
export type OnValidateError<TSource extends string = string> = (
  result: FailureResult & {
    source?: TSource;
    /** @deprecated Use `source`. */
    _source?: TSource;
  },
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
    const result = await fn["~standard"].validate(data);
    if (result.issues) {
      throw createValidationError(
        options?.onError?.(result) || {
          message: VALIDATION_FAILED,
          issues: result.issues,
        },
      );
    }
    return result.value;
  }

  try {
    const res = await fn(data);
    if (res === false) {
      throw createValidationError(
        options?.onError?.({
          issues: [{ message: VALIDATION_FAILED }],
        }) || { message: VALIDATION_FAILED },
      );
    }
    if (res === true) {
      return data as T;
    }
    return res ?? (data as T);
  } catch (error) {
    throw createValidationError(error as Error, { thrown: true });
  }
}

// prettier-ignore
const reqBodyKeys = /* @__PURE__ */ new Set(["body", "text", "formData", "arrayBuffer"]);

export async function validatedRequest<
  TRequestBody extends StandardSchemaV1,
  TRequestHeaders extends StandardSchemaV1,
>(
  req: ServerRequest,
  validate: {
    body?: TRequestBody;
    headers?: TRequestHeaders;
    onError?: OnValidateError;
  },
): Promise<ServerRequest> {
  // Validate Headers
  if (validate.headers) {
    const validatedheaders = await validateSource(
      "headers",
      Object.fromEntries(req.headers.entries()),
      validate.headers as StandardSchemaV1<Record<string, string>>,
      validate.onError,
    );
    for (const [key, value] of Object.entries(validatedheaders)) {
      req.headers.set(key, value);
    }
  }

  if (!validate.body) {
    return req;
  }

  // Create proxy for lazy body validation
  return new Proxy(req, {
    get(_target, prop: keyof ServerRequest) {
      // This proxy is only created when `validate.body` is set (the function
      // returns the unwrapped request above otherwise), so the body checks
      // always apply here — no inner `if (validate.body)` guard is needed.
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
                  validate.onError?.({ ...result, source: "body", _source: "body" }) || {
                    message: VALIDATION_FAILED,
                    issues: result.issues,
                  },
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

export async function validatedURL(
  url: URL,
  validate: {
    query?: StandardSchemaV1;
    onError?: OnValidateError;
  },
): Promise<URL> {
  if (!validate.query) {
    return url;
  }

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

  const validatedQuery = await validateSource(
    "query",
    query,
    validate.query as StandardSchemaV1<Record<string, string | string[]>>,
    validate.onError,
  );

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

  return url;
}

async function validateSource<TSource extends "headers" | "query", T = unknown>(
  source: TSource,
  data: unknown,
  fn: StandardSchemaV1<T>,
  onError?: OnValidateError,
): Promise<T> {
  const result = await fn["~standard"].validate(data);
  if (result.issues) {
    throw createValidationError(
      onError?.({ ...result, source, _source: source }) || {
        message: VALIDATION_FAILED,
        issues: result.issues,
      },
    );
  }
  return result.value;
}

function createValidationError(cause: ErrorDetails | FailureResult, options?: { thrown: boolean }) {
  if (HTTPError.isError(cause)) {
    return cause;
  }

  // Only onError can opt into sending custom data and body fields to the client.
  const input = cause as ErrorInput;
  const details = options?.thrown ? undefined : input;
  const message = input?.message || VALIDATION_FAILED;

  return new HTTPError({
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
}
