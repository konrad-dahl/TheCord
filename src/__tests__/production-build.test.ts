// @vitest-environment node
// The demo login is for development: a real `next build` in production mode holds none of it. The build is run into a
// folder of its own (THECORD_BUILD_TEST_DIR, see next.config.ts), and everything it wrote is read for what only the demo login
// contains: the cookie it reads, the address its users get, the names of its users, its switcher and its sign-out. The
// /demo routes are there and answer 404 (src/site/demo.ts), and local demo mode still works in development, as the second
// half shows. The build takes about twenty seconds.
import { execFile } from "node:child_process";
import { readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const root = path.resolve(__dirname, "../..");
const dist = path.join(root, ".next-test-build");

/** What only the demo login contains, and the file of the source it comes from (so this list cannot go stale unnoticed). */
const needles: Record<string, string> = {
  demo_user: "src/lib/auth.ts", // the cookie the resolver reads and the /demo route sets
  "@localhost.local": "src/lib/auth.ts", // the address of a demo user
  dmitri: "src/components/auth/DemoUserSwitcher.tsx", // the switcher's list of the demo users
  "Dev User": "src/lib/auth.ts", // the name of the default demo user
};

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (name === "cache") return [];
    return statSync(file).isDirectory() ? filesUnder(file) : [file];
  });
}

// The build rewrites tsconfig.json and next-env.d.ts to name its folder; they are put back as they were
const touched = ["tsconfig.json", "next-env.d.ts"].map((file) => {
  const full = path.join(root, file);
  try {
    return { full, text: readFileSync(full, "utf8") };
  } catch {
    return { full, text: null };
  }
});

describe("a real build in production mode", () => {
  beforeAll(async () => {
    rmSync(dist, { recursive: true, force: true });
    const next = path.join(root, "node_modules/next/dist/bin/next");
    await promisify(execFile)(process.execPath, [next, "build"], {
      cwd: root,
      timeout: 280_000,
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        NODE_ENV: "production",
        THECORD_BUILD_TEST_DIR: ".next-test-build",
        NEXT_TELEMETRY_DISABLED: "1",
        // The demo login asked for in the environment of the build is what a careless deploy would do: it must still not be there
        NEXT_PUBLIC_AUTH_MODE: "demo",
        AUTH_MODE: "demo",
        AUTH_DEMO_IN_PRODUCTION: "yes",
        DATABASE_URL: "postgresql://build:build@localhost:5432/build",
        DIRECT_URL: "postgresql://build:build@localhost:5432/build",
      },
    });
  }, 300_000);

  afterAll(() => {
    rmSync(dist, { recursive: true, force: true });
    for (const { full, text } of touched) if (text !== null) writeFileSync(full, text);
  });

  it("holds none of the demo login: not the cookie resolver, the switcher, the demo sign-out or the demo users", () => {
    const built = filesUnder(dist).filter((file) => /\.(js|json|html|rsc|segment)$/.test(file) && !file.endsWith(".map"));
    expect(built.length).toBeGreaterThan(50); // it built the app
    for (const needle of Object.keys(needles)) {
      const holding = built.filter((file) => readFileSync(file, "utf8").includes(needle)).map((file) => path.relative(dist, file));
      expect(holding, `the production build holds "${needle}"`).toEqual([]);
    }
  });

  it("has the /demo routes only as an answer of 404", () => {
    for (const route of ["server/app/(site-sv)/demo/route.js", "server/app/(site)/en/demo/route.js"]) {
      const file = path.join(dist, route);
      expect(statSync(file).size, route).toBeLessThan(5000);
      expect(readFileSync(file, "utf8")).not.toContain("demo_user");
    }
  });
});

describe("the demo login in development", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is in the source that the build above is searched for", () => {
    for (const [needle, file] of Object.entries(needles)) expect(readFileSync(path.join(root, file), "utf8"), `${file} lacks "${needle}"`).toContain(needle);
  });

  it("still sets the demo cookie and leads to the home page from the /demo routes", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const { GET: en } = await import("@/app/(site)/en/demo/route");
    const { GET: sv } = await import("@/app/(site-sv)/demo/route");
    const res = en(new NextRequest("http://localhost/en/demo?as=alice"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost/en");
    expect(res.headers.get("set-cookie")).toContain("demo_user=alice");
    expect(sv(new NextRequest("http://localhost/demo")).headers.get("set-cookie")).toContain("demo_user=dev");
  });

  it("answers 404 and sets no cookie from the /demo routes in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { GET: en } = await import("@/app/(site)/en/demo/route");
    const { GET: sv } = await import("@/app/(site-sv)/demo/route");
    for (const get of [en, sv]) {
      const res = get(new NextRequest("http://localhost/demo?as=alice"));
      expect(res.status).toBe(404);
      expect(res.headers.get("set-cookie")).toBeNull();
    }
  });

  it("resolves the demo user from the cookie in development and in no production process", async () => {
    // The kit asks for demo users only when the app hands them over: src/lib/auth.ts hands over none in production
    const source = readFileSync(path.join(root, "src/lib/auth.ts"), "utf8");
    expect(source).toMatch(/const demo = process\.env\.NODE_ENV === "production" \? undefined : demoUsers;/);
    expect(source).toMatch(/createClerkAuth<User>\(\{ store, demo \}\)/);
    expect(source).toMatch(/createNodeAuth<User>\(\{ store, demo \}\)/);
  });
});
