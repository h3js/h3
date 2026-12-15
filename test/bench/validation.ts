import { bench, run } from "mitata";
import { z } from "zod/v4";
import { defineValidatedHandler, getValidatedQuery, H3, H3Event } from "../../src/index.ts";

const path = "/?id=42";
const init = { headers: { "x-test": "ok" } };
const event = new H3Event(new Request(`https://localhost${path}`, init));
const query = z.object({ id: z.string() });
const headers = z.object({ "x-test": z.string() });
const asyncQuery = z.object({ id: z.string().refine(async (id) => id.length > 0) });
const asyncHeaders = z.object({ "x-test": z.string().refine(async (token) => token.length > 0) });
const custom = () => true;

bench("getValidatedQuery: schema", async () => await getValidatedQuery(event, query));
bench("getValidatedQuery: function", async () => await getValidatedQuery(event, custom));
bench("getValidatedQuery: async schema", async () => await getValidatedQuery(event, asyncQuery));

for (const [name, validate] of [
  ["empty", {}],
  ["sync", { headers, query }],
  ["mixed", { headers, query: asyncQuery }],
  ["async", { headers: asyncHeaders, query: asyncQuery }],
] as const) {
  const handler = defineValidatedHandler({ validate, handler: () => "ok" });
  const app = new H3().get("/", handler);
  bench(`app.request: ${name}`, async () => await app.request(path, init));
}

await run({ throw: true });
