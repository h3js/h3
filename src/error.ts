import { sanitizeStatusMessage, sanitizeStatusCode } from "./utils/sanitize.ts";
import type { Issue } from "./utils/internal/standard-schema.ts";

/**
 * Validation failure details preserved on {@link HTTPError.validation} for server-side hooks.
 */
export interface ErrorValidation {
  source?: string;
  issues: ReadonlyArray<Issue>;
}

/**
 * Raw object describing HTTP error (passed to `HTTPError` constructor).
 */
export interface ErrorInput<TData = unknown> extends Partial<ErrorBody<TData>> {
  /**
   * Original error object that caused this error.
   */
  cause?: unknown;

  /**
   * Additional HTTP headers to be sent in error response.
   */
  headers?: HeadersInit;

  /**
   * @deprecated use `status`
   */
  statusCode?: number;

  /**
   * @deprecated use `statusText`
   */
  statusMessage?: string;
}

export type ErrorDetails = (Error & { cause?: unknown }) | HTTPError | ErrorInput;

export interface ErrorBody<TData = unknown> {
  /**
   * HTTP status code in range [200...599]
   */
  status: number;

  /**
   * HTTP status text
   *
   * **NOTE:** This should be short (max 512 to 1024 characters).
   * Allowed characters are tabs, spaces, visible ASCII characters, and extended characters (byte value 128–255).
   *
   * **TIP:** Use `message` for longer error descriptions in JSON body.
   */
  statusText?: string;

  /**
   * HTTP Error message.
   *
   * **NOTE:** This message will be in JSON body under `message` key.
   */
  message: string;

  /**
   * Flag to indicate that the error was not handled by the application.
   *
   * Unhandled error stack trace, `data`, `body` and `message` are hidden for security reasons.
   */
  unhandled?: boolean;

  /**
   * Additional data to attach in the error JSON body under `data` key.
   */
  data?: TData;

  /**
   * Additional top level JSON body properties to attach in the error JSON body.
   */
  body?: Record<string, unknown>;
}

/**
 * HTTPError
 */
export class HTTPError<TData = unknown> extends Error implements ErrorBody<TData> {
  override get name(): string {
    return "HTTPError";
  }

  /**
   * HTTP status code in range [200...599]
   */
  readonly status: number;

  /**
   * HTTP status text
   *
   * **NOTE:** This should be short (max 512 to 1024 characters).
   * Allowed characters are tabs, spaces, visible ASCII characters, and extended characters (byte value 128–255).
   *
   * **TIP:** Use `message` for longer error descriptions in JSON body.
   */
  readonly statusText: string | undefined;

  /**
   * Additional HTTP headers to be sent in error response.
   */
  readonly headers: Headers | undefined;

  /**
   * Original error object that caused this error.
   */
  override readonly cause: unknown | undefined;

  /**
   * Additional data attached in the error JSON body under `data` key.
   */
  readonly data: TData | undefined;

  /**
   * Additional top level JSON body properties to attach in the error JSON body.
   */
  readonly body: Record<string, unknown> | undefined;

  /**
   * Validation failure details preserved for server-side error hooks.
   * Excluded from the JSON response serialized to clients by {@link toJSON}.
   */
  readonly validation?: ErrorValidation | undefined;

  /**
   * Flag to indicate that the error was not handled by the application.
   *
   * Unhandled error stack trace, data and message are hidden in non debug mode for security reasons.
   */
  readonly unhandled: boolean | undefined;

  /**
   * Check if the input is an instance of HTTPError using its constructor name and status.
   *
   * It is safer than using `instanceof` because it works across different contexts (e.g., if the error was thrown in a different module).
   *
   * Requiring a `status` rejects unrelated errors named `HTTPError` (e.g. from fetch clients like `ky` or `got`), while
   * still accepting HTTPError-shaped errors from other packages (e.g. srvx `BodyTooLargeError`).
   */
  // No `override`: `Error.isError` only exists in the ESNext lib, and the emitted
  // declaration would fail to typecheck for consumers on older libs (#1657).
  // @ts-ignore TS4114 (noImplicitOverride) under lib ESNext
  static isError(input: any): input is HTTPError {
    return (
      input instanceof Error && input?.name === "HTTPError" && (input as HTTPError).status > 99
    );
  }

  /**
   * Create a new HTTPError with the given status code and optional status text and details.
   *
   * @example
   *
   * HTTPError.status(404)
   * HTTPError.status(418, "I'm a teapot")
   * HTTPError.status(403, "Forbidden", { message: "Not authenticated" })
   */
  static status(
    status: number,
    statusText?: string,
    details?: Exclude<ErrorDetails, "status" | "statusText" | "statusCode" | "statusMessage">,
  ): HTTPError {
    return new HTTPError({ ...details, statusText, status });
  }

  /**
   * Create a new HTTPError with the given message and optional details.
   *
   * @example
   *
   * new HTTPError("This is an error", { status: 400, cause: error })
   * new HTTPError({ message: "This is an error", status: 500, statusText: "Not Found", data: {} })
   */
  constructor(message: string, details?: ErrorDetails);
  constructor(details: ErrorDetails);
  constructor(arg1: string | ErrorDetails, arg2?: ErrorDetails) {
    let messageInput: string | undefined;
    let details: ErrorDetails | undefined;
    if (typeof arg1 === "string") {
      messageInput = arg1;
      details = arg2;
    } else {
      details = arg1;
    }

    const status = sanitizeStatusCode(
      (details as ErrorBody)?.status ||
        (details as ErrorInput)?.statusCode ||
        (details?.cause as ErrorBody)?.status ||
        (details?.cause as ErrorInput)?.statusCode,
      500,
    );

    const statusText = sanitizeStatusMessage(
      (details as ErrorBody)?.statusText ||
        (details as ErrorInput)?.statusMessage ||
        (details?.cause as ErrorBody)?.statusText ||
        (details?.cause as ErrorInput)?.statusMessage,
    );

    const message =
      messageInput ||
      details?.message ||
      (details?.cause as ErrorDetails)?.message ||
      (details as ErrorBody)?.statusText ||
      (details as ErrorInput)?.statusMessage ||
      ["HTTPError", status, statusText].filter(Boolean).join(" ");

    // @ts-ignore https://v8.dev/features/error-cause
    super(message, { cause: details });
    this.cause = details;

    this.status = status;
    this.statusText = statusText || undefined;

    const rawHeaders = (details as ErrorInput)?.headers || (details?.cause as ErrorInput)?.headers;
    this.headers = rawHeaders ? new Headers(rawHeaders) : undefined;

    this.unhandled =
      (details as ErrorBody)?.unhandled ?? (details?.cause as ErrorBody)?.unhandled ?? undefined;

    this.data = (details as ErrorBody)?.data as TData | undefined;
    this.body = (details as ErrorBody)?.body;
  }

  /**
   * @deprecated Use `status`
   */
  get statusCode(): number {
    return this.status;
  }

  /**
   * @deprecated Use `statusText`
   */
  get statusMessage(): string | undefined {
    return this.statusText;
  }

  toJSON(): Omit<ErrorBody, "body"> & ErrorBody["body"] {
    const unhandled = this.unhandled;
    return {
      status: this.status,
      statusText: this.statusText,
      unhandled: unhandled,
      message: unhandled ? "HTTPError" : this.message,
      data: unhandled ? undefined : this.data,
      ...(unhandled ? undefined : this.body),
    };
  }
}
