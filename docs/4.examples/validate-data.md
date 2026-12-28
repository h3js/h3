---
icon: ph:arrow-right
---

# Validate Data

> Ensure that your data are valid and safe before processing them.

When you receive data on your server, you must validate them. By validate, we mean that the shape of the received data must match the expected shape. It's important because you can't trust the data coming from unknown sources, like a user or an external API.

> [!WARNING]
> Do not use type generics as a validation. Providing an interface to a utility like `readBody` is not a validation. You must validate the data before using it.

## Utilities for Validation

H3 provide some utilities to help you to handle data validation. You will be able to validate:

- query with `getValidatedQuery`
- params with `getValidatedRouterParams`.
- body with `readValidatedBody`

H3 doesn't provide any validation library but it does support schemas coming from a **Standard-Schema** compatible one, like: [Zod](https://zod.dev), [Valibot](https://valibot.dev), [ArkType](https://arktype.io/), etc... (for all compatible libraries please check [their official repository](https://github.com/standard-schema/standard-schema)). If you want to use a validation library that is not compatible with Standard-Schema, you can still use it, but you will have to use parsing functions provided by the library itself (refer to the [Safe Parsing](#safe-parsing) section below).

> [!WARNING]
> H3 is runtime agnostic. This means that you can use it in [any runtime](/guide). But some validation libraries are not compatible with all runtimes.

Let's see how to validate data with [Zod](https://zod.dev) and [Valibot](https://valibot.dev).

### Validate Params

You can use `getValidatedRouterParams` to validate params and get the result, as a replacement of `getRouterParams`:

```js
import { getValidatedRouterParams } from "h3";
import * as z from "zod";
import * as v from "valibot";

// Example with Zod
const contentSchema = z.object({
  topic: z.string().min(1),
  uuid: z.uuid(),
});
// Or with Valibot: pass valibotContentSchema instead
const valibotContentSchema = v.object({
  topic: v.pipe(v.string(), v.nonEmpty()),
  uuid: v.pipe(v.string(), v.uuid()),
});

app.all(
  // You must use a router to use params
  "/content/:topic/:uuid",
  async (event) => {
    const params = await getValidatedRouterParams(event, contentSchema);
    return `You are looking for content with topic "${params.topic}" and uuid "${params.uuid}".`;
  },
);
```

If you send a valid request like `/content/posts/123e4567-e89b-12d3-a456-426614174000` to this event handler, you will get a response like this:

```txt
You are looking for content with topic "posts" and uuid "123e4567-e89b-12d3-a456-426614174000".
```

If you send an invalid request and the validation fails, H3 will throw a `400 Validation failed` error. In the data of the error, you will find the validation errors you can use on your client to display a nice error message to your user.

### Validate Query

You can use `getValidatedQuery` to validate query and get the result, as a replacement of `getQuery`:

```js
import { getValidatedQuery } from "h3";
import * as z from "zod";
import * as v from "valibot";

// Example with Zod
const stringToNumber = z.string().regex(/^\d+$/, "Must be a number string").transform(Number);
const paginationSchema = z.object({
  page: stringToNumber.optional().default(1),
  size: stringToNumber.optional().default(10),
});

// Or with Valibot: pass valibotPaginationSchema instead
const valibotStringToNumber = v.pipe(
  v.string(),
  v.regex(/^\d+$/, "Must be a number string"),
  v.transform(Number),
);
const valibotPaginationSchema = v.object({
  page: v.optional(valibotStringToNumber, "1"),
  size: v.optional(valibotStringToNumber, "10"),
});

app.use(async (event) => {
  const query = await getValidatedQuery(event, paginationSchema);
  return `You are on page ${query.page} with ${query.size} items per page.`;
});
```

As you may have noticed, compared to the `getValidatedRouterParams` example, we can leverage validation libraries to transform the incoming data. In this case, we transform the string representation of a number into a real number, which is useful for things like content pagination.

If you send a valid request like `/?page=2&size=20` to this event handler, you will get a response like this:

```txt
You are on page 2 with 20 items per page.
```

If you send an invalid request and the validation fails, H3 will throw a `400 Validation failed` error. In the data of the error, you will find the validation errors you can use on your client to display a nice error message to your user.

### Validate Body

You can use `readValidatedBody` to validate body and get the result, as a replacement of `readBody`:

```js
import { readValidatedBody } from "h3";
import { z } from "zod";
import * as v from "valibot";

// Example with Zod
const userSchema = z.object({
  name: z.string().min(3).max(20),
  age: z.coerce.number().positive().int(),
});

// Or with Valibot: pass valibotUserSchema instead
const valibotUserSchema = v.object({
  name: v.pipe(v.string(), v.minLength(3), v.maxLength(20)),
  age: v.pipe(v.number(), v.integer(), v.minValue(0)),
});

app.use(async (event) => {
  const body = await readValidatedBody(event, userSchema);
  return `Hello ${body.name}! You are ${body.age} years old.`;
});
```

If you send a valid POST request with a JSON body like this:

```json
{
  "name": "John",
  "age": 42
}
```

You will get a response like this:

```txt
Hello John! You are 42 years old.
```

If you send an invalid request and the validation fails, H3 will throw a `400 Validation failed` error. In the data of the error, you will find the validation errors you can use on your client to display a nice error message to your user.

## Custom Validation Errors

Pass `onError` to a validation utility to customize the error response. H3 calls it with the `issues` a schema reports or with a single `Validation failed` issue when a validation function returns `false`. If a validation function throws, H3 skips `onError`: a thrown `HTTPError` is sent unchanged, and any other error becomes a validation error with the thrown error's message, keeping its `status`, `statusText` and `headers` (`400 Validation failed` by default).

For example, return `422` and tell the client which fields failed:

```ts
import { readValidatedBody } from "h3";
import * as v from "valibot";

const userSchema = v.object({
  name: v.pipe(v.string(), v.minLength(3), v.maxLength(20)),
  age: v.pipe(v.number(), v.integer(), v.minValue(0)),
});

app.post("/users", async (event) => {
  const body = await readValidatedBody(event, userSchema, {
    onError: ({ issues }) => ({
      status: 422,
      message: "Invalid user",
      data: {
        fields: issues.map((issue) =>
          issue.path
            ?.map((segment) => (typeof segment === "object" ? segment.key : segment))
            .join("."),
        ),
      },
    }),
  });
  return `Hello ${body.name}!`;
});
```

If you send `{ "name": "Jo", "age": 42 }`, the response includes `data: { fields: ["name"] }`.

You can return `status`, `statusText`, `message`, `headers`, `data` and `body` from `onError`. H3 puts `data` under the `data` key and adds the properties of `body` to the top level of the response. If you omit `data`, H3 builds it from the message and any `issues` you return. You can also return an `HTTPError` instance. H3 throws it unchanged.

With `defineValidatedHandler` and `defineRoute`, `validate.onError` also receives `_source` (`"body"`, `"headers"` or `"query"`). Standalone validation utilities don't add a source.

> [!WARNING]
> By default, H3 sends schema issues to the client. They can include input values. Use `onError` to return only the details you want to share. Whatever `onError` returns in `data` and `body` is sent as-is, so pick the fields you need instead of returning `issues` directly.

## Safe Parsing

When you pass a schema directly to a validation utility, H3 throws a `400 Validation failed` error by default if the schema reports issues. To handle the result yourself, pass your library's safe parsing function instead.

Going back to the first example with `getValidatedRouterParams`, for Zod it would look like this:

```ts
import { getValidatedRouterParams } from "h3";
import { z } from "zod/v4";

const contentSchema = z.object({
  topic: z.string().min(1),
  uuid: z.uuid(),
});

app.all("/content/:topic/:uuid", async (event) => {
  const params = await getValidatedRouterParams(event, contentSchema.safeParse);
  if (!params.success) {
    // Handle validation errors
    return `Validation failed:\n${z.prettifyError(params.error)}`;
  }
  return `You are looking for content with topic "${params.data.topic}" and uuid "${params.data.uuid}".`;
});
```

And for Valibot, it would look like this:

```ts
import { getValidatedRouterParams } from "h3";
import * as v from "valibot";

const contentSchema = v.object({
  topic: v.pipe(v.string(), v.nonEmpty()),
  uuid: v.pipe(v.string(), v.uuid()),
});

app.all("/content/:topic/:uuid", async (event) => {
  const params = await getValidatedRouterParams(event, v.safeParser(contentSchema));
  if (!params.success) {
    // Handle validation errors
    return `Validation failed:\n${v.summarize(params.issues)}`;
  }
  return `You are looking for content with topic "${params.output.topic}" and uuid "${params.output.uuid}".`;
});
```
