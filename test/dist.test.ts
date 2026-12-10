import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Every other test in this suite runs against `src`, so whatever the bundler
// changes on the way to `dist` is invisible to it. That gap shipped a real bug:
// rolldown considers `decodeURI()` pure and deleted the side-effect-only call
// that detected malformed percent-encoding, so the published package answered
// `/foo%` and `/%c0%afadmin` with 200 while `src` answered 400.
//
// These assertions exercise the built output, and deliberately cover behaviour
// that depends on code a bundler could drop as dead.
//
// Requires a prior `pnpm build` — CI builds before running vitest, and so does
// `pnpm release`. Skipped when `dist/` is absent so a bare `vitest` still runs
// on a clean checkout.

const distDir = new URL("../dist/_entries/", import.meta.url);

describe.skipIf(!existsSync(distDir))("built output (dist/)", () => {
  for (const entry of ["generic", "node"]) {
    describe(entry, () => {
      let H3: typeof import("../src/index.ts").H3;
      let HTTPError: typeof import("../src/index.ts").HTTPError;

      beforeAll(async () => {
        ({ H3, HTTPError } = await import(new URL(`${entry}.mjs`, distDir).href));
      });

      // The B1 regression: guard tree-shaken out of the shipped bundle.
      for (const path of ["/foo%", "/bar%2", "/%ZZ", "/%", "/%80", "/%c0%afadmin"]) {
        it(`returns 400 for malformed ${path}`, async () => {
          const app = new H3().all("/**", (event) => event.url.pathname);
          const res = await app.request(path);
          expect(res.status).toBe(400);
        });
      }

      it("canonicalizes needless escapes", async () => {
        const app = new H3().all("/**", (event) => event.url.pathname);
        expect(await (await app.request("/api/%61dmin")).text()).toBe("/api/admin");
        expect(await (await app.request("/a%20b")).text()).toBe("/a%20b");
      });

      it("routes and serializes", async () => {
        const app = new H3().get("/users/:id", (event) => ({ id: event.context.params!.id }));
        const res = await app.request("/users/42");
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ id: "42" });
      });

      it("handles thrown errors", async () => {
        const app = new H3().get("/err", () => {
          throw new HTTPError({ status: 418, message: "teapot" });
        });
        const res = await app.request("/err");
        expect(res.status).toBe(418);
        expect((await res.json()).message).toBe("teapot");
      });
    });
  }

  // Consumers with `skipLibCheck: false` typecheck the emitted `.d.mts`, which
  // the repo's own `tsc` (lib ESNext, `src`) never sees (#1657).
  describe("declarations typecheck without skipLibCheck", () => {
    const repoDir = fileURLToPath(new URL("..", import.meta.url));
    const tsc = join(repoDir, "node_modules/typescript/bin/tsc");
    const projects: Record<string, string> = {};

    beforeAll(() => {
      // `h3` linked to the repo: its dependencies, including the optional
      // `crossws` peer, resolve from the repo's `node_modules`.
      projects.crossws = createProject(
        (dir) => {
          symlinkSync(repoDir, join(dir, "node_modules/h3"), "dir");
        },
        [
          // Fails with implicit `any` if the `crossws` types don't resolve.
          `export const ws = defineWebSocketHandler({ message(peer, message) { peer.send(message.text()); } });`,
        ],
      );
      // `h3` installed without the optional `crossws` peer.
      projects.noCrossws = createProject((dir) => {
        const pkgDir = join(dir, "node_modules/h3");
        mkdirSync(pkgDir);
        cpSync(join(repoDir, "package.json"), join(pkgDir, "package.json"));
        cpSync(join(repoDir, "dist"), join(pkgDir, "dist"), { recursive: true });
        for (const dep of ["srvx", "rou3"]) {
          symlinkSync(join(repoDir, "node_modules", dep), join(dir, "node_modules", dep), "dir");
        }
      });
    });

    afterAll(() => {
      for (const dir of Object.values(projects)) {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    for (const project of ["crossws", "noCrossws"]) {
      for (const lib of ["ES2022", "ESNext"]) {
        it(`${project === "crossws" ? "with" : "without"} crossws, lib ${lib}`, () => {
          const tsconfig = join(projects[project]!, `tsconfig.${lib}.json`);
          writeFileSync(
            tsconfig,
            JSON.stringify({
              compilerOptions: {
                target: lib,
                lib: [lib, "DOM", "DOM.Iterable"],
                module: "NodeNext",
                moduleResolution: "NodeNext",
                strict: true,
                noImplicitOverride: true,
                skipLibCheck: false,
                noEmit: true,
                types: ["node"],
              },
              files: ["index.ts"],
            }),
          );
          const result = spawnSync(process.execPath, [tsc, "-p", tsconfig], { encoding: "utf8" });
          expect(result.stdout + result.stderr).toBe("");
          expect(result.status).toBe(0);
        });
      }
    }

    function createProject(installH3: (dir: string) => void, extraLines: string[] = []): string {
      const dir = mkdtempSync(join(tmpdir(), "h3-dts-"));
      mkdirSync(join(dir, "node_modules/@types"), { recursive: true });
      installH3(dir);
      symlinkSync(
        join(repoDir, "node_modules/@types/node"),
        join(dir, "node_modules/@types/node"),
        "dir",
      );
      writeFileSync(
        join(dir, "index.ts"),
        [
          `import { H3, HTTPError, defineWebSocketHandler, type H3Event } from "h3";`,
          `export const app = new H3().get("/", (event: H3Event) => event.url.pathname);`,
          `export const isError = (value: unknown): boolean => HTTPError.isError(value);`,
          ...extraLines,
        ].join("\n"),
      );
      return dir;
    }
  });
});
