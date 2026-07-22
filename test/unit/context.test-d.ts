import { describe, expectTypeOf, it } from "vitest";
import { H3Event, getEventContext } from "../../src/index.ts";
import type { EventHandler, EventHandlerRequest, H3EventContext } from "../../src/index.ts";

declare module "../../src/index.ts" {
  interface H3EventContext {
    traceId?: string;
  }
}

describe("per-event context", () => {
  type Auth = { user: { id: number } };
  const req = new Request("https://example.com");

  it("keeps built-in and augmented fields alongside local context", () => {
    const event = new H3Event<EventHandlerRequest, Auth>(req, { user: { id: 1 } });
    expectTypeOf(event.context.user.id).toEqualTypeOf<number>();
    expectTypeOf(event.context.clientAddress).toEqualTypeOf<string | undefined>();
    expectTypeOf(event.context.traceId).toEqualTypeOf<string | undefined>();
    expectTypeOf(getEventContext(event).user.id).toEqualTypeOf<number>();
    expectTypeOf(getEventContext<Auth>(event).user.id).toEqualTypeOf<number>();
  });

  it("requires the context promised to a handler", () => {
    const handler: EventHandler<EventHandlerRequest, number, Auth> = (event) =>
      event.context.user.id;
    type Args = ConstructorParameters<typeof H3Event<EventHandlerRequest, Auth>>;
    const args: Args = [req, { user: { id: 1 } }];
    const event = new H3Event<EventHandlerRequest, Auth>(...args);
    expectTypeOf(handler(event)).toEqualTypeOf<number>();
    expectTypeOf(handler).not.toExtend<EventHandler>();
    // @ts-expect-error The context must provide the required user.
    new H3Event<EventHandlerRequest, Auth>(req);
    // @ts-expect-error An existing request may carry a different user, even for an optional field.
    new H3Event<EventHandlerRequest, Partial<Auth>>(req);
    // @ts-expect-error Both branches need context even though they have no shared key.
    new H3Event<EventHandlerRequest, Auth | { token: string }>(req);
    // @ts-expect-error The handler cannot be called with a plain event.
    handler(new H3Event(req));
  });

  it("keeps the existing default context and constructor", () => {
    const plain = new H3Event(req, { user: null });
    plain.context.user = { id: 1 };
    new H3Event(req, undefined, undefined);
    expectTypeOf(plain.context).toEqualTypeOf<H3EventContext>();
    expectTypeOf(plain.context.user).toBeUnknown();
    expectTypeOf(plain.context.traceId).toEqualTypeOf<string | undefined>();
    // @ts-expect-error Built-in context fields retain their types.
    new H3Event(req, { clientAddress: 123 });
  });
});
