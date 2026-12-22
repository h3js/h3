import { compareRoutes } from "rou3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRouteRulesMatcher } from "../../src/rules/match.ts";
import { normalizeRouteRules } from "../../src/rules/normalize.ts";
import type { RouteRuleConfig } from "../../src/rules/types.ts";

vi.mock("rou3", async (importOriginal) => {
  const rou3 = await importOriginal<typeof import("rou3")>();
  return { ...rou3, compareRoutes: vi.fn(rou3.compareRoutes) };
});

const header = (value: string): RouteRuleConfig => ({ headers: { "x-rule": value } });

describe.each([true, false])("literal route rules (preMerge: %s)", (preMerge) => {
  beforeEach(() => {
    vi.mocked(compareRoutes).mockClear();
  });

  const create = (config: Record<string, RouteRuleConfig>) =>
    createRouteRulesMatcher(normalizeRouteRules(config), { preMerge });

  it("compares each literal path with the patterns, not with every other literal path", () => {
    const config: Record<string, RouteRuleConfig> = {
      "/**": header("all"),
      "/docs/:id": header("doc"),
    };
    for (let i = 0; i < 50; i++) config[`/docs/page-${i}`] = header(`page-${i}`);

    const match = create(config);

    // 50 pages x 2 patterns, and the two patterns with each other.
    expect(compareRoutes).toHaveBeenCalledTimes(101);
    expect(match("GET", "/docs/page-7").routeRules.headers).toEqual({ "x-rule": "page-7" });
    expect(match("GET", "/docs/other").routeRules.headers).toEqual({ "x-rule": "doc" });
    expect(match("GET", "/elsewhere").routeRules.headers).toEqual({ "x-rule": "all" });
  });
});

it("still rejects two spellings of one path", () => {
  // rou3 matches a trailing slash either way, so only the comparison can tell these are equal.
  const rules = normalizeRouteRules({ "/a": header("a"), "/a/": header("b") });
  expect(() => createRouteRulesMatcher(rules, { preMerge: true })).toThrow("match the same paths");
});
