import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import baseConfig from "../../eslint.config.mjs";
import nextPlugin from "@next/eslint-plugin-next";

// The "rules of hooks" check comes with eslint-config-next, which is already installed, so no new package is needed.
// It catches a hook placed after an early `return` (React error #310 — it took Finance down on 2026-12-18).
// pnpm keeps a package's own dependencies next to its real folder, so start the lookup from there.
// If it cannot be found (a different install layout), the check is skipped rather than breaking the build.
let reactHooks = null;
try {
  const nextConfigDir = realpathSync(join(import.meta.dirname, "node_modules", "eslint-config-next"));
  reactHooks = createRequire(join(nextConfigDir, "noop.js"))("eslint-plugin-react-hooks");
} catch {
  console.warn("eslint: react-hooks plugin not found, the rules-of-hooks check is off");
}

export default [
  ...baseConfig,
  // Third-party code we ship as-is (the QR scanner): not ours to lint.
  { ignores: ["public/vendor/**"] },
  {
    files: ["**/*.{ts,tsx}"],
    plugins: {
      "@next/next": nextPlugin,
      ...(reactHooks ? { "react-hooks": reactHooks } : {})
    },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs["core-web-vitals"].rules,
      ...(reactHooks ? { "react-hooks/rules-of-hooks": "error" } : {})
    },
    settings: {
      next: {
        rootDir: "."
      }
    }
  }
];
