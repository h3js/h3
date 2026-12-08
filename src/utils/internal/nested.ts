/**
 * Set while an app other than the one that received the request handles it
 * (`toMiddleware(app)`, `app.use(subApp.handler)`, ...). A route the nested app
 * does not match can still be served by the outer one, so it is not a 404 yet.
 */
export const kEventNested: unique symbol = /* @__PURE__ */ Symbol.for("h3.internal.event.nested");
