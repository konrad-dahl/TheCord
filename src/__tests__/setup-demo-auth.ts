// The suites that run the real routes with a faked session run on the demo login, which is the one exemption from the
// second factor (src/lib/second-factor/config.ts: a development or test process on the demo login). The tests of the
// factor itself, and the table that walks every route, switch the mode back with vi.stubEnv.
process.env.NEXT_PUBLIC_AUTH_MODE = "demo";
