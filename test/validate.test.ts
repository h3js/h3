import type { ValidateFunction, ValidateIssues } from "../src/utils/internal/validate.ts";
import { beforeEach, vi } from "vitest";
import { z } from "zod/v4";
import {
  readValidatedBody,
  getValidatedQuery,
  getValidatedRouterParams,
  type ErrorValidation,
} from "../src/index.ts";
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

  describe("server-side error.validation", () => {
    it("preserves source and issues for onError hook without exposing them in the response", async () => {
      let captured: {
        validation?: ErrorValidation;
        data?: unknown;
      } = {};
      t.app.config.onError = (error) => {
        captured = { validation: error.validation, data: error.data };
      };
      const { defineValidatedHandler } = await import("../src/index.ts");
      t.app.post(
        "/validated-route",
        defineValidatedHandler({
          validate: {
            body: z.object({ count: z.number() }),
            onError: () => ({
              status: 422,
              message: "Invalid input",
            }),
          },
          handler: async (event) => {
            await event.req.json();
            return "ok";
          },
        }),
      );

      const res = await t.fetch("/validated-route", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ count: "bad" }),
      });

      expect(res.status).toBe(422);
      const body = await res.json();
      expect(body).toMatchObject({ status: 422, message: "Invalid input" });
      expect(body.data).not.toHaveProperty("issues");
      expect(body).not.toHaveProperty("validation");
      expect(captured.validation?.source).toBe("body");
      expect(captured.validation?.issues[0]?.message).toContain("expected number");
    });

    it("preserves validation source and issues when onError customizes data and body", async () => {
      let captured: {
        validation?: ErrorValidation;
        data?: unknown;
      } = {};
      t.app.config.onError = (error) => {
        captured = { validation: error.validation, data: error.data };
      };
      const { defineValidatedHandler } = await import("../src/index.ts");
      t.app.post(
        "/validated-custom-data",
        defineValidatedHandler({
          validate: {
            headers: z.object({ "x-api-key": z.string().min(5) }),
            onError: () => ({
              status: 422,
              message: "Unauthorized input",
              data: { errorCode: "BAD_HEADER" },
            }),
          },
          handler: () => "ok",
        }),
      );

      const res = await t.fetch("/validated-custom-data", {
        method: "POST",
        headers: { "x-api-key": "12" },
      });

      expect(res.status).toBe(422);
      const body = await res.json();
      expect(body).toMatchObject({
        status: 422,
        message: "Unauthorized input",
        data: { errorCode: "BAD_HEADER" },
      });
      expect(body).not.toHaveProperty("validation");
      expect(captured.data).toEqual({ errorCode: "BAD_HEADER" });
      expect(captured.validation?.source).toBe("headers");
      expect(captured.validation?.issues[0]?.path).toEqual(["x-api-key"]);
    });

    it("preserves validation source for query/headers and when validate.onError returns an HTTPError", async () => {
      const { HTTPError, defineRoute } = await import("../src/index.ts");
      const captured: Array<unknown> = [];
      t.app.config.onError = (error) => {
        captured.push(error.validation);
      };
      const sharedError = new HTTPError({ status: 422, message: "Localized error" });

      t.app.register(
        defineRoute({
          method: "GET",
          route: "/query-fail",
          validate: {
            query: z.object({ page: z.string().min(2) }),
            onError: () => sharedError,
          },
          handler: () => "ok",
        }),
      );

      const res = await t.fetch("/query-fail?page=1");
      expect(res.status).toBe(422);
      const body = await res.json();
      expect(body).toMatchObject({ status: 422, message: "Localized error" });
      expect(body).not.toHaveProperty("validation");
      expect(sharedError.validation).toBeUndefined();
      expect(captured[0]).toMatchObject({
        source: "query",
        issues: [{ path: ["page"] }],
      });
    });

    it("preserves issues for readValidatedBody when validator fails or returns false", async () => {
      const captured: Array<unknown> = [];
      t.app.config.onError = (error) => {
        captured.push(error.validation);
      };
      t.app.post("/bool-fail", (event) =>
        readValidatedBody(event, () => false, {
          onError: () => ({ status: 422, message: "Rejected" }),
        }),
      );

      const res = await t.fetch("/bool-fail", { method: "POST", body: "{}" });
      expect(res.status).toBe(422);
      expect(captured[0]).toEqual({ issues: [{ message: "Validation failed" }] });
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
