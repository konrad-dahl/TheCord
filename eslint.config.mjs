import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Built by src/lib/e2ee/wasm/build.sh; not written by hand.
    "src/lib/e2ee/wasm/pkg/**",
    "src/lib/e2ee/wasm/vectors-pkg/**",
  ]),
]);

export default eslintConfig;
