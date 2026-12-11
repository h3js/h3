import { describe, it, expect, vi } from "vitest";

vi.mock("rou3/compiler", () => {
  throw new Error("module blocked");
});

const { H3 } = await import("../../src/index.ts");

describe("compiledRouter import failure", () => {
  it("falls back to the tree matcher when rou3/compiler cannot load", async () => {
    const app = new H3({ compiledRouter: true });
    app.get("/users/:id", (event) => `id:${event.context.params!.id}`);

    for (let i = 0; i < 200 && !(app as any)["~compiledFailed"]; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect((app as any)["~compiledFailed"]).toBe(true);

    const res = await app.fetch(new Request("http://localhost/users/9"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("id:9");
  });
});
