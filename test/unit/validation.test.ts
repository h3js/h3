import { describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import { getValidatedQuery, H3Event, toRequest } from "../../src/index.ts";

describe("validation scheduling", () => {
  const event = new H3Event(toRequest("/?id=42"));

  it("reports synchronous schema issues before returning a rejected promise", async () => {
    const onError = vi.fn(() => ({ status: 422 }));
    const pending = getValidatedQuery(event, z.object({ name: z.string() }), { onError });

    const callsBeforeAwait = onError.mock.calls.length;
    await expect(pending).rejects.toMatchObject({ status: 422 });
    expect(callsBeforeAwait).toBe(1);
  });

  it("waits for an asynchronous schema transform", async () => {
    const schema = z.object({ id: z.string().transform(async (id) => Number(id)) });

    await expect(getValidatedQuery(event, schema)).resolves.toEqual({ id: 42 });
  });

  it("reports a synchronous false result before returning a rejected promise", async () => {
    const onError = vi.fn(() => ({ status: 422 }));
    const pending = getValidatedQuery(event, () => false, { onError });

    const callsBeforeAwait = onError.mock.calls.length;
    await expect(pending).rejects.toMatchObject({ status: 422 });
    expect(callsBeforeAwait).toBe(1);
  });

  it("reads a thenable validator's then method only once", async () => {
    const then = vi.fn(() => (resolve: (valid: boolean) => void) => resolve(false));
    // oxlint-disable-next-line unicorn/no-thenable -- count reads of a thenable getter
    const result = Object.defineProperty({}, "then", { get: then });

    await expect(getValidatedQuery(event, () => result)).rejects.toMatchObject({ status: 400 });
    expect(then).toHaveBeenCalledOnce();
  });

  it("waits for an asynchronous validator before reporting failure", async () => {
    const onError = vi.fn(() => ({ status: 422 }));
    const pending = getValidatedQuery(event, async () => false, { onError });

    expect(onError).not.toHaveBeenCalled();
    await expect(pending).rejects.toMatchObject({ status: 422 });
    expect(onError).toHaveBeenCalledOnce();
  });
});
