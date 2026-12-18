import { describe, it, expect } from "vitest";
import { serializeIterableValue } from "../../src/utils/internal/iterable.ts";
import { iterable } from "../../src/utils/response.ts";

describe("iterable (unit)", () => {
  it("closes a generator when serializing a yielded value throws", async () => {
    let closed = false;
    function* values() {
      try {
        yield "value";
      } finally {
        closed = true;
      }
    }
    const error = new Error("serialization failed");
    const response = await iterable(values(), {
      serializer() {
        throw error;
      },
    });

    const reader = (response.body as ReadableStream).getReader();
    await expect(reader.read()).rejects.toBe(error);
    expect(closed).toBe(true);
  });

  describe("serializeIterableValue", () => {
    const exampleDate: Date = new Date(Date.UTC(2015, 6, 21, 3, 24, 54, 888));
    const encoder = new TextEncoder();
    it.each([
      { value: "Hello, world!", output: "Hello, world!" },
      { value: 123, output: "123" },
      { value: 1n, output: "1" },
      { value: true, output: "true" },
      { value: false, output: "false" },
      { value: undefined, output: "" },
      { value: null, output: "null" },
      { value: exampleDate, output: JSON.stringify(exampleDate) },
      { value: { field: 1 }, output: '{"field":1}' },
      { value: [1, 2, 3], output: "[1,2,3]" },
      { value: () => {}, output: "" },
      {
        value: encoder.encode("Hello, world!"),
        output: encoder.encode("Hello, world!"),
      },
      { value: Uint8Array.from([1, 2, 3]), output: Uint8Array.from([1, 2, 3]) },
    ])("$value => $output", ({ value, output }) => {
      const serialized = serializeIterableValue(value);
      expect(serialized).toStrictEqual(
        output instanceof Uint8Array ? output : encoder.encode(output),
      );
    });
  });
});
