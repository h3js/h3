import { iterable, noContent, redirect } from "./utils/response.ts";
import { defineNodeHandler, fromNodeHandler } from "./adapters.ts";
import { defineHandler, defineLazyEventHandler } from "./handler.ts";
import { proxy } from "./utils/proxy.ts";
import { H3 } from "./h3.ts";
import { withBase } from "./utils/base.ts";
import { sanitizeStatusCode, sanitizeStatusMessage } from "./utils/sanitize.ts";

import type { ProxyOptions } from "./utils/proxy.ts";
import type { NodeHandler, NodeMiddleware } from "./adapters.ts";
import type { H3Event } from "./event.ts";
import type { EventHandler } from "./types/handler.ts";
import type { H3Config } from "./types/h3.ts";
import type { IterationSource, IteratorSerializer } from "./utils/internal/iterable.ts";
import { HTTPError, type ErrorDetails } from "./error.ts";
import type { HTTPResponse } from "./response.ts";
import { EventStream, type EventStreamOptions } from "./utils/event-stream.ts";

// --- Error ---

/** @deprecated Use `HTTPError` */
export type H3Error = HTTPError;

/** @deprecated Use `HTTPError` */
export const H3Error: typeof HTTPError = HTTPError;

/** @deprecated Use new HTTPError() */
export function createError(message: number, details?: ErrorDetails): HTTPError;
/** @deprecated Use new HTTPError() */
export function createError(details: ErrorDetails): HTTPError;
/** @deprecated Use new HTTPError() */
export function createError(arg1: any, arg2?: any): HTTPError {
  return new HTTPError(arg1, arg2);
}

/**
 * @deprecated Use `HTTPError.isError`
 */
export function isError(input: any): input is HTTPError {
  return HTTPError.isError(input);
}

// --- Request ---

/** @deprecated Please use `event.url` */
export const getRequestPath = (event: H3Event): string => event.path;

/** @deprecated Please use `event.req.headers.get(name)` */
export function getRequestHeader(event: H3Event, name: string): string | undefined {
  return event.req.headers.get(name) || undefined;
}

/** @deprecated Please use `event.req.headers.get(name)` */
export const getHeader: (event: H3Event, name: string) => string | undefined = getRequestHeader;

/** @deprecated Please use `Object.fromEntries(event.req.headers.entries())` */
export function getRequestHeaders(event: H3Event): Record<string, string> {
  return Object.fromEntries(event.req.headers.entries());
}

/** @deprecated Please use `Object.fromEntries(event.req.headers.entries())` */
export const getHeaders: (event: H3Event) => Record<string, string> = getRequestHeaders;

/** @deprecated Please use `event.req.method` */
export function getMethod(event: H3Event, defaultMethod = "GET"): string {
  return (event.req.method || defaultMethod).toUpperCase();
}

// --- Request Body ---

/** @deprecated Please use `event.req.text()` or `event.req.arrayBuffer()` */
export function readRawBody(event: H3Event, encoding?: "utf8"): Promise<string | undefined>;
/** @deprecated Please use `event.req.text()` or `event.req.arrayBuffer()` */
export function readRawBody(event: H3Event, encoding: false): Promise<Uint8Array | undefined>;
/** @deprecated Please use `event.req.text()` or `event.req.arrayBuffer()` */
export function readRawBody(
  event: H3Event,
  encoding?: "utf8" | false,
): Promise<string | Uint8Array | undefined>;
export function readRawBody(
  event: H3Event,
  encoding: "utf8" | false = "utf8",
): Promise<string | Uint8Array | undefined> {
  return encoding ? event.req.text() : event.req.arrayBuffer().then((r) => new Uint8Array(r));
}

/** @deprecated Please use `event.req.formData()` */
export async function readFormDataBody(event: H3Event): Promise<FormData> {
  return event.req.formData();
}

/** @deprecated Please use `event.req.formData()` */
export const readFormData: (event: H3Event) => Promise<FormData> = readFormDataBody;

/** @deprecated Please use `event.req.formData()` */
export async function readMultipartFormData(event: H3Event): Promise<
  Array<{
    data: Uint8Array;
    name?: string;
    filename?: string;
    type?: string;
  }>
> {
  const formData = await event.req.formData();

  return Promise.all(
    [...formData.entries()].map(async ([key, value]) => {
      return typeof value === "object"
        ? {
            name: key,
            type: (value as Blob).type,
            filename: (value as File).name,
            data: await (value as Blob).bytes(),
          }
        : { name: key, data: new TextEncoder().encode(value) };
    }),
  );
}

/** @deprecated Please use `event.req.body` */
export function getBodyStream(event: H3Event): ReadableStream<Uint8Array> | undefined {
  return event.req.body || undefined;
}

/** @deprecated Please use `event.req.body` */
export const getRequestWebStream: (event: H3Event) => ReadableStream | undefined = getBodyStream;

// --- Response ---

/** @deprecated Please directly return stream */
export function sendStream(_event: H3Event, value: ReadableStream): ReadableStream {
  return value;
}

/** @deprecated Please use `return noContent(event)` */
export const sendNoContent: (event: H3Event, code?: number) => HTTPResponse = (_, code) =>
  noContent(code);

/** @deprecated Please use `return redirect(event, code)` */
export const sendRedirect: (event: H3Event, location: string, code?: number) => HTTPResponse = (
  _,
  loc,
  code,
) => redirect(loc, code);

/** @deprecated Please directly return response */
export const sendWebResponse: (response: Response) => Response = (response: Response) => response;

/** @deprecated Please use `return proxy(event)` */
export const sendProxy: (
  event: H3Event,
  target: string,
  opts?: ProxyOptions,
) => Promise<HTTPResponse> = proxy;

/** @deprecated Please use `new EventStream(event)` */
export function createEventStream(event: H3Event, opts?: EventStreamOptions): EventStream {
  return new EventStream(event, opts);
}

/** @deprecated Please use `return iterable(event, value)` */
export const sendIterable: <TValue = unknown, TReturn = unknown>(
  _event: H3Event,
  val: IterationSource<TValue, TReturn>,
  options?: {
    serializer: IteratorSerializer<TValue | TReturn>;
  },
) => Promise<HTTPResponse> = (_event, val, options) => {
  return iterable(val, options);
};

/** @deprecated Please use `event.res.statusText` */
export function getResponseStatusText(event: H3Event): string {
  return event.res.statusText || "";
}

/** @deprecated Please use `event.res.headers.append(name, value)` */
export function appendResponseHeader(event: H3Event, name: string, value: string | string[]): void {
  if (Array.isArray(value)) {
    for (const valueItem of value) {
      event.res.headers.append(name, valueItem!);
    }
  } else {
    event.res.headers.append(name, value!);
  }
}

/** @deprecated Please use `event.res.headers.append(name, value)` */
export const appendHeader: (event: H3Event, name: string, value: string | string[]) => void =
  appendResponseHeader;

/** @deprecated Please use `event.res.headers.set(name, value)` */
export function setResponseHeader(event: H3Event, name: string, value: string | string[]): void {
  if (Array.isArray(value)) {
    event.res.headers.delete(name);
    for (const valueItem of value) {
      event.res.headers.append(name, valueItem!);
    }
  } else {
    event.res.headers.set(name, value!);
  }
}

/** @deprecated Please use `event.res.headers.set(name, value)` */
export const setHeader: (event: H3Event, name: string, value: string | string[]) => void =
  setResponseHeader;

/** @deprecated Please use `event.res.headers.set(name, value)` */
export function setResponseHeaders(event: H3Event, headers: Record<string, string>): void {
  for (const [name, value] of Object.entries(headers)) {
    event.res.headers.set(name, value!);
  }
}

/** @deprecated Please use `event.res.headers.set(name, value)` */
export const setHeaders: (event: H3Event, headers: Record<string, string>) => void =
  setResponseHeaders;

/** @deprecated Please use `event.res.status` */
export function getResponseStatus(event: H3Event): number {
  return event.res.status || 200;
}

/** @deprecated Please directly set `event.res.status` and `event.res.statusText` */
export function setResponseStatus(event: H3Event, code?: number, text?: string): void {
  if (code) {
    event.res.status = sanitizeStatusCode(code, event.res.status);
  }
  if (text) {
    event.res.statusText = sanitizeStatusMessage(text);
  }
}

/** @deprecated Please use `event.res.headers.set("content-type", type)` */
export function defaultContentType(event: H3Event, type?: string): void {
  if (type && event.res.status !== 304 /* #603 */ && !event.res.headers.has("content-type")) {
    event.res.headers.set("content-type", type);
  }
}

/** @deprecated Please use `Object.fromEntries(event.res.headers.entries())` */
export function getResponseHeaders(event: H3Event): Record<string, string> {
  return Object.fromEntries(event.res.headers.entries());
}

/** @deprecated Please use `event.res.headers.get(name)` */
export function getResponseHeader(event: H3Event, name: string): string | undefined {
  return event.res.headers.get(name) || undefined;
}

/** @deprecated Please use `event.res.headers.delete(name)` instead. */
export function removeResponseHeader(event: H3Event, name: string): void {
  return event.res.headers.delete(name);
}

/** @deprecated Please use `event.res.headers.append(name, value)` */
export function appendResponseHeaders(event: H3Event, headers: Record<string, string>): void {
  for (const [name, value] of Object.entries(headers)) {
    appendResponseHeader(event, name, value!);
  }
}

/** @deprecated Please use `event.res.headers.append(name, value)` */
export const appendHeaders: (event: H3Event, headers: Record<string, string>) => void =
  appendResponseHeaders;

/** @deprecated Please use `event.res.headers.delete` */
export function clearResponseHeaders(event: H3Event, headerNames?: string[]): void {
  if (headerNames && headerNames.length > 0) {
    for (const name of headerNames) {
      event.res.headers.delete(name);
    }
  } else {
    for (const name of event.res.headers.keys()) {
      event.res.headers.delete(name);
    }
  }
}

// -- Event handler --

export const defineEventHandler: typeof defineHandler = defineHandler;
export const eventHandler: typeof defineHandler = defineHandler;
export const lazyEventHandler: typeof defineLazyEventHandler = defineLazyEventHandler;

/** @deprecated Please use `defineNodeHandler` */
export const defineNodeListener: typeof defineNodeHandler = defineNodeHandler;

/** @deprecated Please use `defineNodeHandler` */
export const fromNodeMiddleware: (handler: NodeHandler | NodeMiddleware) => EventHandler =
  fromNodeHandler;

type SrvxToNodeHandler = (fetch: H3["fetch"]) => NodeHandler;

let _toNodeHandlerWarned = false;
let _srvxToNodeHandler: SrvxToNodeHandler | undefined;

/**
 * @deprecated please use `toNodeHandler` from `h3/node`.
 */
export function toNodeHandler(app: H3): NodeHandler {
  if (!_toNodeHandlerWarned) {
    console.warn(
      `[h3] "toNodeHandler" export from h3 is deprecated. Please import "toNodeHandler" from "h3/node".`,
    );
    _toNodeHandlerWarned = true;
  }
  const srvxToNodeHandler: SrvxToNodeHandler = (_srvxToNodeHandler ??= globalThis.process
    .getBuiltinModule("node:module")
    .createRequire(import.meta.url)("srvx/node").toNodeHandler);
  return srvxToNodeHandler(app.fetch);
}

/** @deprecated Please use `toNodeHandler` */
export const toNodeListener: (app: H3) => NodeHandler = toNodeHandler;

// -- App/Router --

/** @deprecated Please use `new H3()` */
export const createApp = (config?: H3Config): H3 => new H3(config);

/** @deprecated Please use `new H3()` */
export const createRouter = (config?: H3Config): H3 => new H3(config);

/** @deprecated Please use `withBase()` */
export const useBase: (base: string, input: EventHandler | H3) => EventHandler = withBase;
