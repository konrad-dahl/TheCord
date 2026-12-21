// A real `next build` rewrites tsconfig.json to add the type globs of its own build folder. The two build tests run side by side,
// so a copy of the file taken before the build can already hold the other test's globs: putting that copy back would keep them.
// This takes out what a test build added, whatever else is in the file, and leaves the rest byte for byte. The same goes for
// next-env.d.ts (not in git), whose imports are pointed back at the folder `next dev` and `next build` use.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const TEST_BUILD_GLOB = /^\.next-[a-z-]*test[a-z-]*\//;
const TEST_BUILD_IMPORT = /(from |import ")\.\/\.next-[a-z-]*test[a-z-]*\//g;

export function removeTestBuildGlobs(root: string): void {
  const envFile = path.join(root, "next-env.d.ts");
  if (existsSync(envFile)) {
    const types = readFileSync(envFile, "utf8");
    const restored = types.replace(TEST_BUILD_IMPORT, "$1./.next/");
    if (restored !== types) writeFileSync(envFile, restored);
  }
  const file = path.join(root, "tsconfig.json");
  const text = readFileSync(file, "utf8");
  const config = JSON.parse(text) as { include?: string[] };
  if (!config.include?.some((glob) => TEST_BUILD_GLOB.test(glob))) return;
  config.include = config.include.filter((glob) => !TEST_BUILD_GLOB.test(glob));
  writeFileSync(file, JSON.stringify(config, null, 2) + (text.endsWith("\n") ? "\n" : ""));
}
