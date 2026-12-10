import { defineBuildConfig } from "obuild/config";
import { parseSync } from "oxc-parser";
import MagicString from "magic-string";

const entries = ["deno", "bun", "cloudflare", "service-worker", "node", "generic"];

export default defineBuildConfig({
  entries: [
    {
      type: "bundle",
      input: [
        ...entries.map((entry) => `src/_entries/${entry}.ts`),
        "./src/tracing.ts",
        "./src/rules/index.ts",
        "./src/rules/cache.ts",
        "./src/rules/proxy.ts",
        "./src/rules/compiler.ts",
      ],
    },
  ],
  hooks: {
    rolldownOutput(config) {
      config.codeSplitting = {};
      config.chunkFileNames = (chunkInfo) => {
        if (chunkInfo.name === "src") {
          return "h3.mjs";
        }
        return "[name].mjs";
      };
    },
    rolldownConfig(config) {
      config.experimental ??= {};
      config.experimental.attachDebugInfo = "none";
      if (!Array.isArray(config.plugins)) {
        config.plugins = [];
      }
      config.plugins.push({
        name: "remove-comments",
        renderChunk(code) {
          const parsed = parseSync("index.js", code);
          if (parsed.comments.length === 0) {
            return;
          }
          const ms = new MagicString(code);
          for (const comment of parsed.comments) {
            if (/^\s*[#@]/.test(comment.value)) {
              continue;
            }
            ms.remove(comment.start, comment.end);
          }
          return ms.toString();
        },
      });
      config.plugins.push({
        name: "dts-optional-peers",
        renderChunk(code, chunk) {
          if (!chunk.fileName.endsWith(".d.mts")) {
            return;
          }
          return ignoreOptionalPeerImports(code);
        },
      });
    },
  },
});

// `crossws` is an optional peer dependency, but its WebSocket types are re-exported
// from the main entry. Consumers without it installed and with `skipLibCheck: false`
// would get TS2307 on the import (#1657), so the emitted declarations suppress it.
// When `crossws` is installed, the types resolve as usual.
function ignoreOptionalPeerImports(code: string): string | undefined {
  const lines = code.split("\n");
  let changed = false;
  // Bottom-up so inserted lines don't shift the ones still to check.
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/\bfrom\s+["']crossws["']/.test(lines[i]!) && !lines[i - 1]?.includes("@ts-ignore")) {
      lines.splice(i, 0, "// @ts-ignore -- optional peer dependency");
      changed = true;
    }
  }
  return changed ? lines.join("\n") : undefined;
}
