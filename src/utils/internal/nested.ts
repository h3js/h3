/**
 * Dispatch depth when an event enters `H3.handler()` via a nested app or an
 * app-less event (`defineHandler(app.handler).fetch`, `mockEvent()`).
 * Depth `1` is the root `H3` dispatch for an app-less event; `> 1` means a
 * nested app (`toMiddleware(app)`, `app.use(subApp.handler)`, ...) is active,
 * so `kNotFound` can still fall through to the outer app and is not a 404 yet.
 */
export const kEventNested: unique symbol = /* @__PURE__ */ Symbol.for("h3.internal.event.nested");
