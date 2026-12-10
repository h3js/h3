import { Server } from "node:http";
import supertest, { SuperTest, Test } from "supertest";
import getPort from "get-port";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import {
  createApp,
  toNodeListener,
  App,
  eventHandler,
  sendStream,
} from "../src";
(globalThis.console.error as any) = vi.fn();

describe("server", () => {
  let app: App;
  let request: SuperTest<Test>;
  let server: Server;
  let url: string;

  beforeEach(async () => {
    app = createApp({ debug: false });
    server = new Server(toNodeListener(app));
    const port = await getPort();
    server.listen(port);
    url = `http://localhost:${port}`;
    request = supertest(url);
  });

  afterEach(() => {
    server.close();
  });

  it("can serve requests", async () => {
    app.use(eventHandler(() => "sample"));
    const result = await request.get("/");
    expect(result.text).toBe("sample");
  });

  it("can return 404s", async () => {
    const result = await request.get("/");
    expect(result.status).toBe(404);
  });

  it("can return 500s", async () => {
    app.use(
      eventHandler(() => {
        throw new Error("Unknown");
      }),
    );
    const result = await request.get("/");
    expect(result.status).toBe(500);
  });

  it("cancels web streams when the client disconnects", async () => {
    const onError = vi.fn();
    app.options.onError = onError;
    let cancelled = false;
    let interval: ReturnType<typeof setInterval> | undefined;
    let result: Promise<void> | undefined;
    app.use(
      eventHandler((event) => {
        const stream = new ReadableStream({
          start(controller) {
            interval = setInterval(() => {
              controller.enqueue(new TextEncoder().encode("data: ping\n\n"));
            }, 5);
          },
          cancel() {
            cancelled = true;
            clearInterval(interval);
          },
        });
        result = sendStream(event, stream);
        return result;
      }),
    );

    const controller = new AbortController();
    const res = await fetch(url, { signal: controller.signal });
    await res.body!.getReader().read();
    controller.abort();
    await vi.waitFor(() => expect(cancelled).toBe(true));
    clearInterval(interval);

    await expect(result).resolves.toBeUndefined();
    expect(onError).not.toHaveBeenCalled();
  });
});
