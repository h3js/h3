import { describe, it, expect, vi } from "vitest";
import {
  toRequest,
  defineHandler,
  dynamicEventHandler,
  defineLazyEventHandler,
  defineValidatedHandler,
  H3Event,
} from "../src/index.ts";
import type { ValidateIssues } from "../src/utils/internal/validate.ts";

import { z } from "zod/v4";

describe("handler.ts", () => {
  describe("defineHandler", () => {
    it("should return the handler function when passed a function", () => {
      const handler = vi.fn();
      const eventHandler = defineHandler(handler);
      expect(eventHandler).toBe(handler);
    });

    it("object syntax (h3 handler)", () => {
      const handler = vi.fn();
      const middleware = [vi.fn()];
      const eventHandler = defineHandler({ handler, middleware });
      eventHandler({} as H3Event);
      expect(middleware[0]).toHaveBeenCalled();
      expect(handler).toHaveBeenCalled();
    });

    it("object syntax (fetchable)", () => {
      const fetchHandler = vi.fn();
      const middleware = [vi.fn()];
      const eventHandler = defineHandler({ fetch: fetchHandler, middleware });
      eventHandler({} as H3Event);
      expect(middleware[0]).toHaveBeenCalled();
      expect(fetchHandler).toHaveBeenCalled();
    });

    it("object syntax (fetchable) runs middleware via .fetch", async () => {
      const middleware = vi.fn();
      const fetchHandler = () => new Response("secret");
      const eventHandler = defineHandler({ fetch: fetchHandler, middleware: [middleware] });
      expect(eventHandler.fetch).not.toBe(fetchHandler);
      const res = await eventHandler.fetch(new Request("http://localhost/"));
      expect(middleware).toHaveBeenCalled();
      expect(await res.text()).toBe("secret");
    });
  });

  describe("dynamicEventHandler", () => {
    it("should call the initial handler if set", async () => {
      const initialHandler = vi.fn(async (_: H3Event) => "initial");
      const dynamicHandler = dynamicEventHandler(initialHandler);

      const mockEvent = {} as H3Event;
      const result = await dynamicHandler(mockEvent);

      expect(initialHandler).toHaveBeenCalledWith(mockEvent);
      expect(result).toBe("initial");
    });

    it("should call the initial handler if set (fetchable)", async () => {
      const initialHandler = vi.fn(() => new Response("initial"));
      const dynamicHandler = dynamicEventHandler(initialHandler);

      const mockEvent = {} as H3Event;
      const result = await dynamicHandler(mockEvent);

      expect(initialHandler).toHaveBeenCalledWith(mockEvent);
      expect(result).toBeInstanceOf(Response);
    });

    it("should allow setting a new handler", async () => {
      const initialHandler = vi.fn(async (_: H3Event) => "initial");
      const newHandler = vi.fn(async (_: H3Event) => "new");
      const dynamicHandler = dynamicEventHandler(initialHandler);

      dynamicHandler.set(newHandler);

      const mockEvent = {} as H3Event;
      const result = await dynamicHandler(mockEvent);

      expect(newHandler).toHaveBeenCalledWith(mockEvent);
      expect(result).toBe("new");
    });
  });

  describe("defineLazyEventHandler", () => {
    it("should resolve and call the lazy-loaded handler", async () => {
      const lazyHandler = vi.fn(async (_: H3Event) => "lazy");
      const load = vi.fn(() => Promise.resolve(lazyHandler));
      const lazyEventHandler = defineLazyEventHandler(load);

      const mockEvent = {} as H3Event;
      const result = await lazyEventHandler(mockEvent);

      expect(load).toHaveBeenCalled();
      expect(lazyHandler).toHaveBeenCalledWith(mockEvent);
      expect(result).toBe("lazy");
    });

    it("should resolve and call the lazy-loaded handler (fetchable)", async () => {
      const lazyHandler = vi.fn(async (_req: Request) => new Response("lazy"));
      const load = vi.fn(() => Promise.resolve({ fetch: lazyHandler }));
      const lazyEventHandler = defineLazyEventHandler(load);

      const mockEvent = {} as H3Event;
      const result = await lazyEventHandler(mockEvent);

      expect(load).toHaveBeenCalled();
      expect(lazyHandler).toHaveBeenCalled();
      expect(result).toBeInstanceOf(Response);
    });

    it("should throw an error if the lazy-loaded handler is invalid", async () => {
      const mod = { test: 123 };
      const load = vi.fn(() => Promise.resolve(mod));
      const lazyEventHandler = defineLazyEventHandler(load as any);
      const mockEvent = {} as H3Event;
      const promise = lazyEventHandler(mockEvent);
      await expect(promise).rejects.toThrowError("Invalid lazy handler");
      await expect(promise).rejects.toMatchObject({ cause: { resolved: mod } });
    });

    it("should share a pending load between concurrent calls", async () => {
      const lazyHandler = vi.fn(async (_: H3Event) => "lazy");
      const load = vi.fn(async () => lazyHandler);
      const lazyEventHandler = defineLazyEventHandler(load);

      const results = await Promise.all([
        lazyEventHandler({} as H3Event),
        lazyEventHandler({} as H3Event),
        lazyEventHandler({} as H3Event),
      ]);

      expect(results).toEqual(["lazy", "lazy", "lazy"]);
      expect(load).toHaveBeenCalledTimes(1);
      expect(lazyHandler).toHaveBeenCalledTimes(3);
    });

    it("should load again in calls that joined a failed shared load", async () => {
      // e.g. on Cloudflare Workers, a load started by a request that was cancelled
      // rejects in every other request awaiting it
      const lazyHandler = vi.fn(async (_: H3Event) => "lazy");
      const load = vi
        .fn<() => Promise<typeof lazyHandler>>()
        .mockRejectedValueOnce(new Error("load failed"))
        .mockResolvedValue(lazyHandler);
      const lazyEventHandler = defineLazyEventHandler(load);

      const first = lazyEventHandler({} as H3Event);
      const second = lazyEventHandler({} as H3Event);
      const third = lazyEventHandler({} as H3Event);

      await expect(first).rejects.toThrowError("load failed");
      expect(await second).toBe("lazy");
      expect(await third).toBe("lazy");
      // the joiners share a single retry
      expect(load).toHaveBeenCalledTimes(2);
    });

    it("should retry a failed shared load only once per call", async () => {
      const load = vi
        .fn<() => Promise<never>>()
        .mockRejectedValueOnce(new Error("first load failed"))
        .mockRejectedValue(new Error("retry failed"));
      const lazyEventHandler = defineLazyEventHandler(load);

      const first = lazyEventHandler({} as H3Event);
      const second = lazyEventHandler({} as H3Event);

      await expect(first).rejects.toThrowError("first load failed");
      await expect(second).rejects.toThrowError("retry failed");
      expect(load).toHaveBeenCalledTimes(2);
    });

    it("should load again after a failed load", async () => {
      const lazyHandler = vi.fn(async (_: H3Event) => "lazy");
      const load = vi
        .fn<() => Promise<typeof lazyHandler>>()
        .mockRejectedValueOnce(new Error("load failed"))
        .mockResolvedValue(lazyHandler);
      const lazyEventHandler = defineLazyEventHandler(load);

      await expect(lazyEventHandler({} as H3Event)).rejects.toThrowError("load failed");
      expect(await lazyEventHandler({} as H3Event)).toBe("lazy");
    });

    it("should not call the loader again once it resolved", async () => {
      const lazyHandler = vi.fn(async (_: H3Event) => "lazy");
      const load = vi.fn(() => Promise.resolve(lazyHandler));
      const lazyEventHandler = defineLazyEventHandler(load);

      await lazyEventHandler({} as H3Event);
      await lazyEventHandler({} as H3Event);

      expect(load).toHaveBeenCalledTimes(1);
      expect(lazyHandler).toHaveBeenCalledTimes(2);
    });

    it("should call the resolved handler directly", async () => {
      const lazyHandler = vi.fn((_: H3Event) => "lazy");
      const load = vi.fn(async () => lazyHandler);
      const lazyEventHandler = defineLazyEventHandler(load);

      expect(await lazyEventHandler({} as H3Event)).toBe("lazy");
      // no promise hop once loaded: a sync handler's value is returned as is
      expect(lazyEventHandler({} as H3Event)).toBe("lazy");
      expect(load).toHaveBeenCalledTimes(1);
    });
  });

  describe("defineValidatedHandler", () => {
    it("runs synchronous validation inline but still returns a promise", async () => {
      const handle = vi.fn(() => "ok");
      const handler = defineValidatedHandler({
        validate: { headers: z.object({}), query: z.object({}) },
        handler: handle,
      });

      const result = handler(new H3Event(toRequest("/")));
      expect(handle).toHaveBeenCalledOnce();
      expect(result).toBeInstanceOf(Promise);
      await expect(result).resolves.toBe("ok");
      const plain = defineValidatedHandler({ handler: () => "ok" });
      expect(plain(new H3Event(toRequest("/")))).toBe("ok");
    });

    it("keeps synchronous results with a non-callable then inline", async () => {
      const handle = vi.fn(() => "ok");
      const handler = defineValidatedHandler({
        validate: {
          query: {
            "~standard": {
              version: 1,
              vendor: "test",
              // oxlint-disable-next-line unicorn/no-thenable -- exercise a non-callable property
              validate: () => ({ value: {}, then: undefined }),
            },
          },
        },
        handler: handle,
      });

      const result = handler(new H3Event(toRequest("/")));
      expect(handle).toHaveBeenCalledOnce();
      await expect(result).resolves.toBe("ok");
    });

    it("waits for thenable validation results before calling the handler", async () => {
      const handle = vi.fn(() => "ok");
      const result = {
        // oxlint-disable-next-line unicorn/no-thenable -- test thenable assimilation
        then(resolve: (result: { value: {} }) => void) {
          resolve({ value: {} });
        },
      };
      const handler = defineValidatedHandler({
        validate: {
          query: {
            "~standard": {
              version: 1,
              vendor: "test",
              validate: () => result as Promise<{ value: {} }>,
            },
          },
        },
        handler: handle,
      });

      const pending = handler(new H3Event(toRequest("/")));
      expect(handle).not.toHaveBeenCalled();
      await expect(pending).resolves.toBe("ok");
      expect(handle).toHaveBeenCalledOnce();
    });

    it("applies promised schema output before calling the handler", async () => {
      const handler = defineValidatedHandler({
        validate: {
          query: {
            "~standard": {
              version: 1,
              vendor: "test",
              validate: () => ({ value: Promise.resolve({ id: "updated" }) }),
            },
          },
        },
        handler: (event) => event.url.searchParams.get("id"),
      });

      await expect(handler(new H3Event(toRequest("/?id=raw")))).resolves.toBe("updated");
    });

    it("reports synchronous issues inline and rejects direct calls", async () => {
      const onError = vi.fn(() => ({ status: 422 }));
      const handler = defineValidatedHandler({
        validate: { query: z.object({ id: z.string() }), onError },
        handler: () => "ok",
      });

      const pending = handler(new H3Event(toRequest("/")));
      const callsBeforeAwait = onError.mock.calls.length;
      await expect(pending).rejects.toMatchObject({ status: 422 });
      expect(callsBeforeAwait).toBe(1);
    });

    it("preserves repeated query values for validation", async () => {
      let validatorInput: unknown;
      const handler = defineValidatedHandler({
        validate: {
          query: z.preprocess(
            (input) => {
              validatorInput = input;
              return input;
            },
            z.object({ tag: z.array(z.string()) }),
          ),
        },
        handler: (event) => event.url.searchParams.getAll("tag"),
      });

      const response = await handler.fetch(toRequest("/?tag=a&tag=b"));

      expect(validatorInput).toEqual({ tag: ["a", "b"] });
      expect(await response.json()).toEqual(["a", "b"]);
    });

    const handler = defineValidatedHandler({
      validate: {
        body: z.object({
          name: z.string(),
          age: z.number().optional().default(20),
        }),
        headers: z.object({
          "x-token": z.string("Missing required header"),
        }),
        query: z.object({
          id: z.string().min(3),
        }),
      },
      handler: async (event) => {
        return {
          body: await event.req.json(),
          headers: event.req.headers,
        };
      },
    });
    const handlerCustomError = defineValidatedHandler({
      validate: {
        body: z.object({
          name: z.string(),
          age: z.number().optional().default(20),
        }),
        headers: z.object({
          "x-token": z.string("Missing required header"),
        }),
        query: z.object({
          id: z.string().min(3),
        }),
        onError: ({ _source, issues }) => {
          return {
            status: 500,
            statusText: `Custom Zod ${_source} validation error`,
            message: summarize(issues),
            data: { source: _source, fields: issues.map((issue) => issue.path?.join(".")) },
          };
        },
      },
      handler: async (event) => {
        return {
          body: await event.req.json(),
          headers: event.req.headers,
        };
      },
    });

    it("valid request", async () => {
      const res = await handler.fetch(
        toRequest("/?id=123", {
          method: "POST",
          headers: { "x-token": "abc" },
          body: JSON.stringify({ name: "tommy" }),
        }),
      );
      // expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        body: { name: "tommy", age: 20 },
        headers: {},
      });
    });

    it("invalid body", async () => {
      const res = await handler.fetch(
        toRequest("/?id=123", {
          method: "POST",
          headers: { "x-token": "abc" },
          body: JSON.stringify({ name: 123 }),
        }),
      );
      expect(await res.json()).toMatchObject({
        status: 400,
        statusText: "Validation failed",
        message: "Validation failed",
        data: { issues: [{ expected: "string" }] },
      });
      expect(res.status).toBe(400);
    });

    it("invalid headers", async () => {
      const res = await handler.fetch(
        toRequest("/?id=123", {
          method: "POST",
          body: JSON.stringify({ name: 123 }),
        }),
      );
      expect(await res.json()).toMatchObject({
        status: 400,
        statusText: "Validation failed",
        message: "Validation failed",
        data: {
          issues: [{ path: ["x-token"], expected: "string" }],
        },
      });
      expect(res.status).toBe(400);
    });

    it("malformed JSON body", async () => {
      const res = await handler.fetch(
        toRequest("/?id=123", {
          method: "POST",
          headers: { "x-token": "abc" },
          body: "{ not json ",
        }),
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        status: 400,
        message: "Invalid JSON body",
      });
    });

    it("blocks blob() and bytes() and binds other request methods to the request", async () => {
      const bodyHandler = defineValidatedHandler({
        validate: { body: z.object({ name: z.string() }) },
        handler: async (event) => {
          const blocked: Record<string, string> = {};
          for (const name of ["blob", "bytes"] as const) {
            try {
              await event.req[name]();
              blocked[name] = "ok";
            } catch (error) {
              blocked[name] = (error as Error).message;
            }
          }
          const clone = event.req.clone();
          return { blocked, clone: await clone.json(), body: await event.req.json() };
        },
      });
      const res = await bodyHandler.fetch(
        toRequest("/", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "tommy" }),
        }),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        blocked: {
          blob: "Cannot access .blob on request with JSON validation enabled. Use .json() instead.",
          bytes:
            "Cannot access .bytes on request with JSON validation enabled. Use .json() instead.",
        },
        clone: { name: "tommy" },
        body: { name: "tommy" },
      });
    });

    it("invalid query", async () => {
      const res = await handler.fetch(
        toRequest("/?id=", {
          method: "POST",
          headers: { "x-token": "abc" },
          body: JSON.stringify({ name: "tommy" }),
        }),
      );
      expect(await res.json()).toMatchObject({
        status: 400,
        statusText: "Validation failed",
        message: "Validation failed",
        data: {
          issues: [
            {
              path: ["id"],
              message: "Too small: expected string to have >=3 characters",
            },
          ],
        },
      });
      expect(res.status).toBe(400);
    });

    describe("custom error messages", () => {
      it("invalid body", async () => {
        const res = await handlerCustomError.fetch(
          toRequest("/?id=123", {
            method: "POST",
            headers: { "x-token": "abc" },
            body: JSON.stringify({ name: 123 }),
          }),
        );
        expect(await res.json()).toMatchObject({
          status: 500,
          statusText: "Custom Zod body validation error",
          message: "- Invalid input: expected string, received number",
          data: { source: "body", fields: ["name"] },
        });
        expect(res.status).toBe(500);
      });

      it("invalid headers", async () => {
        const res = await handlerCustomError.fetch(
          toRequest("/?id=123", {
            method: "POST",
            body: JSON.stringify({ name: 123 }),
          }),
        );
        expect(await res.json()).toMatchObject({
          status: 500,
          statusText: "Custom Zod headers validation error",
          message: "- Missing required header",
          data: { source: "headers", fields: ["x-token"] },
        });
        expect(res.status).toBe(500);
      });

      it("invalid query", async () => {
        const res = await handlerCustomError.fetch(
          toRequest("/?id=", {
            method: "POST",
            headers: { "x-token": "abc" },
            body: JSON.stringify({ name: "tommy" }),
          }),
        );
        expect(await res.json()).toMatchObject({
          status: 500,
          statusText: "Custom Zod query validation error",
          message: "- Too small: expected string to have >=3 characters",
          data: { source: "query", fields: ["id"] },
        });
        expect(res.status).toBe(500);
      });
    });

    it("keeps the request source when the schema reports its own source", async () => {
      const schema = {
        "~standard": {
          version: 1 as const,
          vendor: "test",
          validate: () => ({
            issues: [{ message: "Invalid" }],
            _source: "schema",
          }),
        },
      };
      const handler = defineValidatedHandler({
        validate: {
          query: schema,
          onError: ({ _source }) => ({ message: `${_source}` }),
        },
        handler: () => "ok",
      });

      const res = await handler.fetch("/");

      expect(await res.json()).toMatchObject({ message: "query" });
    });

    describe("async validation", () => {
      const asyncHandler = defineValidatedHandler({
        validate: {
          body: z.object({
            name: z.string().refine(async (name) => name !== "banned", "Name is banned"),
          }),
          headers: z.object({
            "x-token": z.string().refine(async (token) => token.length >= 3, "Token too short"),
          }),
          query: z.object({
            id: z.string().refine(async (id) => id.length >= 3, "Id too short"),
          }),
        },
        handler: async (event) => {
          return { body: await event.req.json() };
        },
      });

      it("valid request", async () => {
        const res = await asyncHandler.fetch(
          toRequest("/?id=123", {
            method: "POST",
            headers: { "x-token": "abc" },
            body: JSON.stringify({ name: "tommy" }),
          }),
        );
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ body: { name: "tommy" } });
      });

      it("invalid headers", async () => {
        const res = await asyncHandler.fetch(
          toRequest("/?id=123", {
            method: "POST",
            headers: { "x-token": "ab" },
            body: JSON.stringify({ name: "tommy" }),
          }),
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({
          data: { issues: [{ path: ["x-token"], message: "Token too short" }] },
        });
      });

      it("invalid query", async () => {
        const res = await asyncHandler.fetch(
          toRequest("/?id=1", {
            method: "POST",
            headers: { "x-token": "abc" },
            body: JSON.stringify({ name: "tommy" }),
          }),
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({
          data: { issues: [{ path: ["id"], message: "Id too short" }] },
        });
      });

      it("invalid body", async () => {
        const res = await asyncHandler.fetch(
          toRequest("/?id=123", {
            method: "POST",
            headers: { "x-token": "abc" },
            body: JSON.stringify({ name: "banned" }),
          }),
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({
          data: { issues: [{ path: ["name"], message: "Name is banned" }] },
        });
      });
    });

    // Regression: async header validation must short-circuit query validation.
    // A racing `Promise.all` would run the query schema even when headers
    // already failed, and let its error win nondeterministically.
    describe("async validation ordering", () => {
      const querySpy = vi.fn(async (id: string) => id.length >= 3);
      const orderingHandler = defineValidatedHandler({
        validate: {
          body: z.object({ name: z.string() }),
          headers: z.object({
            "x-token": z.string().refine(async (token) => token.length >= 3, "Token too short"),
          }),
          query: z.object({
            id: z.string().refine(querySpy, "Id too short"),
          }),
        },
        handler: async () => "ok",
      });

      it("runs query validation once headers pass", async () => {
        querySpy.mockClear();
        const res = await orderingHandler.fetch(
          toRequest("/?id=123", { headers: { "x-token": "abc" } }),
        );
        expect(res.status).toBe(200);
        expect(querySpy).toHaveBeenCalled();
      });

      it("skips query validation and reports the headers error when headers fail", async () => {
        querySpy.mockClear();
        const res = await orderingHandler.fetch(
          // query would also be invalid, yet the headers error must surface
          toRequest("/?id=1", { headers: { "x-token": "ab" } }),
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({
          data: { issues: [{ path: ["x-token"], message: "Token too short" }] },
        });
        expect(querySpy).not.toHaveBeenCalled();
      });
    });
  });
});

/**
 * Fork of valibot's `summarize` function.
 *
 * LICENSE: MIT
 * SOURCE: https://github.com/fabian-hiller/valibot/blob/44b2e6499562e19d0a66ade1e25e44087e0d2c16/library/src/methods/summarize/summarize.ts
 */
function summarize(issues: ValidateIssues): string {
  let summary = "";

  for (const issue of issues) {
    if (summary) {
      summary += "\n";
    }

    summary += `- ${issue.message}`;
  }

  return summary;
}
