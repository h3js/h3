/**
 * Root `H3` instance dispatching an app-less event
 * (`defineHandler(app.handler).fetch`, `mockEvent()`).
 */
export const kEventRoot: unique symbol = /* @__PURE__ */ Symbol.for("h3.internal.event.root");

/**
 * Count of active nested `H3` dispatches (`toMiddleware(app)`,
 * `app.use(subApp.handler)`, ...) on an event. While `> 0`, a route the nested
 * app does not match can still be served by the outer app, so `kNotFound` is
 * not a 404 yet.
 */
export const kEventNested: unique symbol = /* @__PURE__ */ Symbol.for("h3.internal.event.nested");
