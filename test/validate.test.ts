import type { ValidateFunction, ValidateIssues } from "../src/utils/internal/validate.ts";
import { beforeEach, vi } from "vitest";
import { z } from "zod/v4";
import { readValidatedBody, getValidatedQuery, getValidatedRouterParams } from "../src/index.ts";
import { describeMatrix } from "./_setup.ts";

describeMatrix("validate", (t, { it, describe, expect }) => {
  // Custom validator
  const customValidate: ValidateFunction<{
    invalidKey: never;
    default: string;
    field?: string;
  }> = (data: any) => {
    if (data.invalid) {
      throw new Error("Invalid key");
    }
    data.default = "default";
    return data;
  };
  const customValidateWithoutError: ValidateFunction<{
    invalidKey: never;
    default: string;
    field?: string;
  }> = (data: any) => {
    if (data.invalid) {
      return false;
    }
    data.default = "default";
    return data;
  };

  // Zod validator (example)
  const zodValidate = z.object({
    default: z.string().default("default"),
    field: z.string().optional(),
    invalid: z.never().optional(),
  });

  describe("readValidatedBody", () => {
    beforeEach(() => {
      t.app.post("/custom", async (event) => {
        const data = await readValidatedBody(event, customValidate);
        return data;
      });

      t.app.post("/zod", async (event) => {
        const data = await readValidatedBody(event, zodValidate);
        return data;
      });

      t.app.post("/custom-error", async (event) => {
        const data = await readValidatedBody(event, customValidateWithoutError, {
          onError() {
            return {
              status: 500,
              statusText: "Custom validation error",
            };
          },
        });

        return data;
      });

      t.app.post("/custom-error-zod", async (event) => {
        const data = await readValidatedBody(event, zodValidate, {
          onError: ({ issues }) => ({
            status: 500,
            statusText: "Custom Zod validation error",
            message: summarize(issues),
          }),
        });

        return data;
      });
    });

    describe("custom validator", () => {
      for (const [kind, validate] of [
        ["sync", () => null],
        ["async", async () => null],
      ] as const) {
        it(`preserves a null result from a ${kind} validator`, async () => {
          t.app.post("/clear-value", async (event) => ({
            value: await readValidatedBody(event, validate),
          }));

          const res = await t.fetch("/clear-value", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ field: "value" }),
          });

          expect(await res.json()).toEqual({ value: null });
        });
      }

      it("Valid JSON", async () => {
        const res = await t.fetch("/custom", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ field: "value" }),
        });
        expect(await res.json()).toEqual({
          field: "value",
          default: "default",
        });
        expect(res.status).toEqual(200);
      });

      it("Validate x-www-form-urlencoded", async () => {
        const res = await t.fetch("/custom", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: "field=value",
        });
        expect(await res.json()).toEqual({
          field: "value",
          default: "default",
        });
        expect(res.status).toEqual(200);
      });

      it("Invalid JSON", async () => {
        const res = await t.fetch("/custom", {
          method: "POST",
          body: JSON.stringify({ invalid: true }),
        });
        expect(await res.text()).include("Invalid key");
        expect(res.status).toEqual(400);
      });

      it("rejects multipart/form-data with 415 without invoking the validator", async () => {
        const validator = vi.fn((data: any) => data);
        t.app.post("/multipart", (event) => readValidatedBody(event, validator));

        const formData = new FormData();
        formData.set("field", "value");
        const res = await t.fetch("/multipart", {
          method: "POST",
          body: formData,
        });

        expect(res.status).toBe(415);
        expect(validator).not.toHaveBeenCalled();
      });
    });

    describe("zod validator", () => {
      it("Valid multipart form data", async () => {
        t.app.post("/form-data", (event) =>
          readValidatedBody(event, zodValidate, { type: "formData" }),
        );

        const formData = new FormData();
        formData.set("field", "value");
        const res = await t.fetch("/form-data", {
          method: "POST",
          body: formData,
        });

        expect(await res.json()).toEqual({
          field: "value",
          default: "default",
        });
      });

      it("Valid", async () => {
        const res = await t.fetch("/zod", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ field: "value" }),
        });
        expect(await res.json()).toEqual({
          field: "value",
          default: "default",
        });
        expect(res.status).toEqual(200);
      });

      it("Invalid", async () => {
        const res = await t.fetch("/zod", {
          method: "POST",
          body: JSON.stringify({ invalid: true }),
        });
        expect(res.status).toEqual(400);
        expect((await res.json()).data?.issues?.[0]?.code).toEqual("invalid_type");
      });

      it("Caught", async () => {
        const res = await t.fetch("/zod", {
          method: "POST",
          body: JSON.stringify({ invalid: true }),
        });
        expect(res.status).toEqual(400);
        expect(await res.json()).toMatchObject({
          data: {
            message: "Validation failed",
            issues: [
              {
                code: "invalid_type",
              },
            ],
          },
        });
      });
    });

    describe("custom error", () => {
      it("keeps data and body returned by onError", async () => {
        t.app.post("/custom-data", (event) =>
          readValidatedBody(event, zodValidate, {
            onError: ({ issues }) => ({
              status: 422,
              message: "Invalid input",
              data: { fields: issues.map((issue) => issue.path?.join(".")) },
              body: { code: "INVALID_INPUT" },
              headers: { "x-validation": "failed" },
            }),
          }),
        );

        const res = await t.fetch("/custom-data", {
          method: "POST",
          body: JSON.stringify({ invalid: true }),
        });

        expect(res.status).toBe(422);
        expect(res.headers.get("x-validation")).toBe("failed");
        const error = await res.json();
        expect(error).toMatchObject({ message: "Invalid input", code: "INVALID_INPUT" });
        expect(error.data).toEqual({ fields: ["invalid"] });
      });

      for (const data of [null, false, 0, ""]) {
        it(`keeps data: ${JSON.stringify(data)} when a validator returns false`, async () => {
          t.app.post("/custom-data", (event) =>
            readValidatedBody(event, () => false, {
              onError: ({ issues }) => ({ data, body: { reason: issues[0].message } }),
            }),
          );

          const res = await t.fetch("/custom-data", { method: "POST", body: "{}" });

          expect(res.status).toBe(400);
          expect(await res.json()).toMatchObject({ data, reason: "Validation failed" });
        });
      }

      it("honors deprecated statusCode and statusMessage returned by onError", async () => {
        t.app.post("/custom-status", (event) =>
          readValidatedBody(event, zodValidate, {
            onError: () => ({ statusCode: 422, statusMessage: "Unprocessable Content" }),
          }),
        );

        const res = await t.fetch("/custom-status", {
          method: "POST",
          body: JSON.stringify({ invalid: true }),
        });

        expect(res.status).toBe(422);
        expect(res.statusText).toBe("Unprocessable Content");
      });

      it("does not copy data or body from errors thrown by a validator", async () => {
        t.app.post("/thrown", (event) =>
          readValidatedBody(event, () => {
            throw Object.assign(new Error("Invalid"), {
              data: { internal: true },
              body: { trace: "internal" },
            });
          }),
        );

        const res = await t.fetch("/thrown", { method: "POST", body: "{}" });

        const error = await res.json();
        expect(error.data).toEqual({ message: "Validation failed" });
        expect(error).not.toHaveProperty("trace");
      });

      it("keeps status, statusText and headers of errors thrown by a validator", async () => {
        t.app.post("/thrown-status", (event) =>
          readValidatedBody(event, () => {
            throw Object.assign(new Error("Conflict"), {
              status: 409,
              statusText: "Conflict",
              headers: { "x-thrown": "1" },
            });
          }),
        );

        const res = await t.fetch("/thrown-status", { method: "POST", body: "{}" });

        expect(res.status).toBe(409);
        expect(res.statusText).toBe("Conflict");
        expect(res.headers.get("x-thrown")).toBe("1");
        expect(await res.json()).toMatchObject({
          message: "Conflict",
          data: { message: "Validation failed" },
        });
      });

      it("does not copy data, body or statusCode from an Error returned by onError", async () => {
        t.app.post("/returned-error", (event) =>
          readValidatedBody(event, () => false, {
            onError: () =>
              Object.assign(new Error("Upstream"), {
                statusCode: 409,
                data: { upstream: true },
                body: { trace: "internal" },
              }),
          }),
        );

        const res = await t.fetch("/returned-error", { method: "POST", body: "{}" });

        expect(res.status).toBe(400);
        const error = await res.json();
        expect(error.data).toEqual({ message: "Validation failed" });
        expect(error).not.toHaveProperty("trace");
      });

      it("Custom error message", async () => {
        const res = await t.fetch("/custom-error", {
          method: "POST",
          body: JSON.stringify({ invalid: true }),
        });

        expect(res.status).toEqual(500);
        expect(await res.json()).toMatchObject({
          statusText: "Custom validation error",
        });
      });

      it("Custom error with zod", async () => {
        const res = await t.fetch("/custom-error-zod", {
          method: "POST",
          body: JSON.stringify({ invalid: true, field: 2 }),
        });

        expect(res.status).toEqual(500);
        expect(await res.json()).toMatchObject({
          statusText: "Custom Zod validation error",
          message:
            "- Invalid input: expected string, received number\n- Invalid input: expected never, received boolean",
        });
      });
    });
  });

  describe("getQuery", () => {
    beforeEach(() => {
      t.app.get("/custom", async (event) => {
        const data = await getValidatedQuery(event, customValidate);
        return data;
      });

      t.app.get("/zod", async (event) => {
        const data = await getValidatedQuery(event, zodValidate);
        return data;
      });

      t.app.get("/custom-error", async (event) => {
        const data = await getValidatedQuery(event, customValidateWithoutError, {
          onError() {
            return {
              status: 500,
              statusText: "Custom validation error",
            };
          },
        });

        return data;
      });

      t.app.get("/custom-error-zod", async (event) => {
        const data = await getValidatedQuery(event, zodValidate, {
          onError: ({ issues }) => ({
            status: 500,
            statusText: "Custom Zod validation error",
            message: summarize(issues),
          }),
        });

        return data;
      });
    });

    describe("custom validator", () => {
      it("Valid", async () => {
        const res = await t.fetch("/custom?field=value");
        expect(await res.json()).toEqual({
          field: "value",
          default: "default",
        });
        expect(res.status).toEqual(200);
      });

      it("Invalid", async () => {
        const res = await t.fetch("/custom?invalid=true");
        expect(await res.text()).include("Invalid key");
        expect(res.status).toEqual(400);
      });
    });

    describe("zod validator", () => {
      it("Valid", async () => {
        const res = await t.fetch("/zod?field=value");
        expect(await res.json()).toEqual({
          field: "value",
          default: "default",
        });
        expect(res.status).toEqual(200);
      });

      it("Invalid", async () => {
        const res = await t.fetch("/zod?invalid=true");
        expect(res.status).toEqual(400);
      });
    });

    describe("custom error", () => {
      it("Custom error message", async () => {
        const res = await t.fetch("/custom-error?invalid=true");

        expect(res.status).toEqual(500);
        expect(await res.json()).toMatchObject({
          statusText: "Custom validation error",
        });
      });

      it("Custom error with zod", async () => {
        const res = await t.fetch("/custom-error-zod?invalid=true");

        expect(res.status).toEqual(500);
        expect(await res.json()).toMatchObject({
          statusText: "Custom Zod validation error",
          message: "- Invalid input: expected never, received string",
        });
      });
    });
  });

  describe("getRouterParams", () => {
    const REGEX_NUMBER_STRING = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;

    // Custom validator
    const customParamValidate: ValidateFunction<{
      id: number;
    }> = (data: any) => {
      if (!data.id || typeof data.id !== "string" || !REGEX_NUMBER_STRING.test(data.id)) {
        throw new Error("Invalid id");
      }
      return {
        id: Number(data.id),
      };
    };

    // Zod validator (example)
    const zodParamValidate = z.object({
      id: z
        .string()
        .regex(REGEX_NUMBER_STRING, "Invalid input: expected number, received string")
        .transform(Number),
    });

    beforeEach(() => {
      t.app.get("/custom/:id", async (event) => {
        const data = await getValidatedRouterParams(event, customParamValidate);
        return data;
      });

      t.app.get("/zod/:id", async (event) => {
        const data = await getValidatedRouterParams(event, zodParamValidate);
        return data;
      });

      t.app.get("/custom-error-zod/:id", async (event) => {
        const data = await getValidatedRouterParams(event, zodParamValidate, {
          onError: ({ issues }) => ({
            status: 500,
            statusText: "Custom Zod validation error",
            message: summarize(issues),
          }),
        });

        return data;
      });
    });

    describe("custom validator", () => {
      it("Valid", async () => {
        const res = await t.fetch("/custom/123");
        expect(await res.json()).toEqual({
          id: 123,
        });
        expect(res.status).toEqual(200);
      });

      it("Invalid", async () => {
        const res = await t.fetch("/custom/abc");
        expect(await res.text()).include("Invalid id");
        expect(res.status).toEqual(400);
      });
    });

    describe("zod validator", () => {
      it("Valid", async () => {
        const res = await t.fetch("/zod/123");
        expect(await res.json()).toEqual({
          id: 123,
        });
        expect(res.status).toEqual(200);
      });

      it("Invalid", async () => {
        const res = await t.fetch("/zod/abc");
        expect(res.status).toEqual(400);
      });
    });

    describe("custom error", () => {
      it("Custom error with zod", async () => {
        const res = await t.fetch("/custom-error-zod/abc");

        expect(res.status).toEqual(500);
        expect(await res.json()).toMatchObject({
          statusText: "Custom Zod validation error",
          message: "- Invalid input: expected number, received string",
        });
      });
    });
  });

  describe("validatedRequest body methods", () => {
    it("blocks blob() and bytes() and binds clone() on native Request", async () => {
      const schema = {
        "~standard": {
          version: 1 as const,
          vendor: "test",
          validate: (value: unknown) => ({ value }),
        },
      };
      const { defineValidatedHandler } = await import("../src/index.ts");
      t.app.post(
        "/methods",
        defineValidatedHandler({
          validate: { body: schema },
          handler: async (event) => {
            const results: Record<string, string> = {};
            for (const method of ["text", "blob", "bytes", "clone"] as const) {
              try {
                const value = event.req[method]();
                if (value instanceof Promise) {
                  await value;
                }
                results[method] = "ok";
              } catch (error) {
                results[method] = `${(error as Error).name}: ${(error as Error).message}`;
              }
            }
            return results;
          },
        }),
      );

      const res = await t.app.request("/methods", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"a":1}',
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        text: "TypeError: Cannot access .text on request with JSON validation enabled. Use .json() instead.",
        blob: "TypeError: Cannot access .blob on request with JSON validation enabled. Use .json() instead.",
        bytes: "TypeError: Cannot access .bytes on request with JSON validation enabled. Use .json() instead.",
        clone: "ok",
      });
    });

    it("preserves constructor identity and frozen own function properties", async () => {
      const { validatedRequest } = await import("../src/utils/internal/validate.ts");
      const req = new Request("http://localhost/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"a":1}',
      });
      const waitUntil = (_promise: Promise<unknown>) => {};
      Object.defineProperty(req, "waitUntil", {
        value: waitUntil,
        writable: false,
        configurable: false,
      });

      const proxied = validatedRequest(req as any, {
        body: {
          "~standard": {
            version: 1 as const,
            vendor: "test",
            validate: (value: unknown) => ({ value }),
          },
        },
      });

      expect(proxied.constructor).toBe(Request);
      expect(proxied.constructor.name).toBe("Request");
      expect((proxied as any).waitUntil).toBe(waitUntil);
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
