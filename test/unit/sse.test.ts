import { describe, it, expect, vi } from "vitest";
import { EventStream } from "../../src/utils/event-stream.ts";
import {
  formatEventStreamComment,
  formatEventStreamMessage,
  formatEventStreamMessages,
} from "../../src/utils/internal/event-stream.ts";
import { mockEvent } from "../../src/index.ts";

/** Drain a readable stream to a string. */
async function _readAll(readable: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(readable).text();
}

describe("sse (unit)", () => {
  it("preserves an empty event id so clients can reset their cursor", () => {
    expect(formatEventStreamMessage({ id: "", data: "reset" })).toBe("id: \ndata: reset\n\n");
  });

  it("preserves empty ids inside message batches", () => {
    expect(
      formatEventStreamMessages([
        { id: "first", data: "one" },
        { id: "", data: "two" },
      ]),
    ).toBe("id: first\ndata: one\n\nid: \ndata: two\n\n");
  });

  it("properly formats sse comments", () => {
    const result = formatEventStreamComment("hello world");
    expect(result).toEqual(`: hello world\n\n`);
  });

  it("omits negative and non-integer retry values while keeping zero", () => {
    expect(formatEventStreamMessage({ data: "hello", retry: -1 })).toBe("data: hello\n\n");
    expect(formatEventStreamMessage({ data: "hello", retry: -1000 })).toBe("data: hello\n\n");
    expect(formatEventStreamMessage({ data: "hello", retry: 1.5 })).toBe("data: hello\n\n");
    expect(formatEventStreamMessage({ data: "hello", retry: Number.NaN })).toBe("data: hello\n\n");
    expect(formatEventStreamMessage({ data: "hello", retry: 0 })).toBe("retry: 0\ndata: hello\n\n");
  });

  it("omits negative retry values pushed through EventStream", async () => {
    const stream = new EventStream(mockEvent("/"));
    const readable = (await stream.send()) as ReadableStream<Uint8Array>;
    const read = _readAll(readable);
    await stream.push({ data: "hello", retry: -500 });
    await stream.close();
    expect(await read).toBe("data: hello\n\n");
  });

  it("properly formats sse messages", () => {
    const result = formatEventStreamMessage({ data: "hello world" });
    expect(result).toEqual(`data: hello world\n\n`);
    const result2 = formatEventStreamMessage({
      id: "1",
      event: "custom-event",
      retry: 10,
      data: "hello world",
    });
    expect(result2).toEqual(`id: 1\nevent: custom-event\nretry: 10\ndata: hello world\n\n`);
  });

  it("properly formats multiple sse messages", () => {
    const result = formatEventStreamMessages([
      {
        data: "hello world",
      },

      { id: "1", data: "hello world 2" },
    ]);
    expect(result).toEqual(`data: hello world\n\nid: 1\ndata: hello world 2\n\n`);
  });

  it("sanitizes newlines in event field to prevent SSE injection", () => {
    const result = formatEventStreamMessage({
      event: "message\nevent: admin\ndata: INJECTED",
      data: "legit",
    });
    expect(result).toEqual(`event: messageevent: admindata: INJECTED\ndata: legit\n\n`);
    // Newlines stripped — no separate "event: admin" line that could be parsed as a new field
    expect(result.split("\n").filter((l) => l.startsWith("event:")).length).toBe(1);
  });

  it("sanitizes newlines in id field to prevent SSE injection", () => {
    const result = formatEventStreamMessage({
      id: "1\ndata: INJECTED",
      data: "legit",
    });
    expect(result).toEqual(`id: 1data: INJECTED\ndata: legit\n\n`);
  });

  it("splits multi-line data into separate data fields", () => {
    const result = formatEventStreamMessage({
      data: "line1\nline2\nline3",
    });
    expect(result).toEqual(`data: line1\ndata: line2\ndata: line3\n\n`);
  });

  it("prevents data field injection of new events", () => {
    const result = formatEventStreamMessage({
      data: "hi\n\nevent: system\ndata: INJECTED",
    });
    // Each line becomes a separate data: field, no event injection possible
    expect(result).toBe(`data: hi\ndata: \ndata: event: system\ndata: data: INJECTED\n\n`);
  });

  it("sanitizes newlines in comments", () => {
    const result = formatEventStreamComment("hello\ndata: INJECTED");
    expect(result).toEqual(`: hello\n: data: INJECTED\n\n`);
  });

  it("sanitizes carriage returns in data to prevent SSE injection", () => {
    const result = formatEventStreamMessage({
      data: "legit\revent: evil",
    });
    // \r must be treated as a line break, so "event: evil" becomes a data: line
    expect(result).toBe(`data: legit\ndata: event: evil\n\n`);
  });

  it("sanitizes \\r\\n in data field", () => {
    const result = formatEventStreamMessage({
      data: "line1\r\nline2\rline3\nline4",
    });
    expect(result).toBe(`data: line1\ndata: line2\ndata: line3\ndata: line4\n\n`);
  });

  it("prevents event splitting via \\r\\r in data", () => {
    const result = formatEventStreamMessage({
      data: "first\r\rdata: injected",
    });
    // \r\r should produce an empty line between, not a message boundary
    expect(result).toBe(`data: first\ndata: \ndata: data: injected\n\n`);
  });

  it("sanitizes carriage returns in comments to prevent injection", () => {
    const result = formatEventStreamComment("x\rdata: injected");
    expect(result).toBe(`: x\n: data: injected\n\n`);
  });

  describe("EventStream", () => {
    it("onClosed does not cause unhandled rejection when callback throws", async () => {
      const event = mockEvent("/");
      const stream = new EventStream(event);

      const unhandled = vi.fn();
      process.on("unhandledRejection", unhandled);

      stream.onClosed(() => {
        throw new Error("callback error");
      });

      await stream.close();
      // Give microtasks time to settle
      await new Promise((r) => setTimeout(r, 10));

      process.off("unhandledRejection", unhandled);
      expect(unhandled).not.toHaveBeenCalled();
    });

    it("does not emit unhandled rejection when readable side is canceled", async () => {
      const event = mockEvent("/");
      const stream = new EventStream(event);

      const unhandled = vi.fn();
      process.on("unhandledRejection", unhandled);

      const readable = (await stream.send()) as ReadableStream<Uint8Array>;
      const reader = readable.getReader();
      await reader.cancel(new Error("resource closed"));

      // Give microtasks time to settle
      await new Promise((r) => setTimeout(r, 10));

      process.off("unhandledRejection", unhandled);
      expect(unhandled).not.toHaveBeenCalled();
    });

    it("push stops retrying after write failure", async () => {
      const event = mockEvent("/");
      const stream = new EventStream(event);

      // Close the writer to force write failures
      await stream.close();

      // First push after close should not throw
      await stream.push("msg1");
      // Second push should also silently skip (not retry on broken stream)
      await stream.push("msg2");
    });

    it("pushComment stops retrying after write failure", async () => {
      const event = mockEvent("/");
      const stream = new EventStream(event);

      await stream.close();

      await stream.pushComment("comment1");
      await stream.pushComment("comment2");
    });

    it("marks writer as closed on push write failure", async () => {
      const event = mockEvent("/");
      const stream = new EventStream(event);

      const writeSpy = vi.fn().mockRejectedValue(new Error("write failed"));
      (stream as any)._writer.write = writeSpy;
      (stream as any)._writerIsClosed = false;

      await stream.push("test");
      expect((stream as any)._writerIsClosed).toBe(true);

      writeSpy.mockClear();
      await stream.push("test2");
      expect(writeSpy).not.toHaveBeenCalled();
    });

    it("marks writer as closed on pushComment write failure", async () => {
      const event = mockEvent("/");
      const stream = new EventStream(event);

      const writeSpy = vi.fn().mockRejectedValue(new Error("write failed"));
      (stream as any)._writer.write = writeSpy;
      (stream as any)._writerIsClosed = false;

      await stream.pushComment("test");
      expect((stream as any)._writerIsClosed).toBe(true);

      writeSpy.mockClear();
      await stream.pushComment("test2");
      expect(writeSpy).not.toHaveBeenCalled();
    });

    it("marks writer as closed on batch push write failure", async () => {
      const event = mockEvent("/");
      const stream = new EventStream(event);

      const writeSpy = vi.fn().mockRejectedValue(new Error("write failed"));
      (stream as any)._writer.write = writeSpy;
      (stream as any)._writerIsClosed = false;

      await stream.push([{ data: "msg1" }, { data: "msg2" }]);
      expect((stream as any)._writerIsClosed).toBe(true);

      writeSpy.mockClear();
      await stream.push([{ data: "msg3" }]);
      expect(writeSpy).not.toHaveBeenCalled();
    });

    it("flushes data buffered while paused on close", async () => {
      const event = mockEvent("/");
      const stream = new EventStream(event);
      const readable = (await stream.send()) as ReadableStream<Uint8Array>;
      // Drain concurrently: `close()` waits for the queue, so reading only
      // afterwards would deadlock on backpressure.
      const read = _readAll(readable);

      stream.pause();
      await stream.push("buffered");
      await stream.close();

      expect(await read).toBe("data: buffered\n\n");
    });

    it("does not duplicate buffered events when flushes overlap", async () => {
      const stream = new EventStream(mockEvent("/"));
      const readable = (await stream.send()) as ReadableStream<Uint8Array>;

      stream.pause();
      await stream.push("buffered");
      // Both flushes start before a reader can release backpressure.
      const first = stream.flush();
      const second = stream.flush();
      const read = _readAll(readable);

      await Promise.all([first, second]);
      await stream.close();

      expect(await read).toBe("data: buffered\n\n");
    });

    it("preserves data buffered while a paused flush waits for a reader", async () => {
      const stream = new EventStream(mockEvent("/"));
      const readable = (await stream.send()) as ReadableStream<Uint8Array>;

      stream.pause();
      await stream.push("first");
      const flushing = stream.flush();
      await stream.push({ id: "2", data: "second" });
      await stream.push(["third", "fourth"]);
      await stream.pushComment("keep-alive");

      const read = _readAll(readable);
      await flushing;
      expect(stream.isPaused).toBe(true);
      await stream.close();

      expect(await read).toBe(
        "data: first\n\nid: 2\ndata: second\n\ndata: third\n\ndata: fourth\n\n: keep-alive\n\n",
      );
    });

    it("delivers data buffered while close() is flushing", async () => {
      const stream = new EventStream(mockEvent("/"));
      const readable = (await stream.send()) as ReadableStream<Uint8Array>;

      stream.pause();
      await stream.push("first");
      // close() is now blocked on the first write until a reader attaches.
      const closing = stream.close();
      stream.pause();
      await stream.push("second");

      const read = _readAll(readable);
      await closing;

      expect(await read).toBe("data: first\n\ndata: second\n\n");
    });

    it("settles overlapping flushes when the reader cancels", async () => {
      const stream = new EventStream(mockEvent("/"));
      const readable = (await stream.send()) as ReadableStream<Uint8Array>;

      stream.pause();
      await stream.push("buffered");
      const first = stream.flush();
      const second = stream.flush();
      await readable.cancel(new Error("client disconnected"));

      await Promise.all([first, second]);
      await stream.close();
      await stream.push("after cancellation");
    });

    it("drains paused data when close calls overlap", async () => {
      const stream = new EventStream(mockEvent("/"));
      const readable = (await stream.send()) as ReadableStream<Uint8Array>;
      const onClosed = vi.fn();
      stream.onClosed(onClosed);

      stream.pause();
      await stream.push("first");
      const firstClose = stream.close();
      const secondClose = stream.close();
      // Let the second close finish its empty flush while the first is blocked.
      await Promise.resolve();
      stream.pause();
      await stream.push("second");

      const read = _readAll(readable);
      await Promise.all([firstClose, secondClose]);

      expect(await read).toBe("data: first\n\ndata: second\n\n");
      expect(onClosed).toHaveBeenCalledTimes(1);
    });

    it("settles overlapping close calls when the reader cancels", async () => {
      const stream = new EventStream(mockEvent("/"));
      const readable = (await stream.send()) as ReadableStream<Uint8Array>;
      const onClosed = vi.fn();
      stream.onClosed(onClosed);

      stream.pause();
      await stream.push("buffered");
      const firstClose = stream.close();
      const secondClose = stream.close();
      await readable.cancel(new Error("client disconnected"));
      await Promise.all([firstClose, secondClose]);
      await stream.close();

      expect(onClosed).toHaveBeenCalledTimes(1);
    });

    it("marks writer as closed on flush write failure", async () => {
      const event = mockEvent("/");
      const stream = new EventStream(event);

      // Pause and buffer data so flush has something to write
      stream.pause();
      await stream.push("buffered");

      const writeSpy = vi.fn().mockRejectedValue(new Error("write failed"));
      (stream as any)._writer.write = writeSpy;
      (stream as any)._writerIsClosed = false;

      await stream.flush();
      expect((stream as any)._writerIsClosed).toBe(true);

      // Subsequent writes should be skipped
      writeSpy.mockClear();
      await stream.push("after-flush");
      expect(writeSpy).not.toHaveBeenCalled();
    });
  });
});
