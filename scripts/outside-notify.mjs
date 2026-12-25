#!/usr/bin/env node
// Sends what scripts/outside-check.mjs decided to say, over the phone path of docs/outside-watch.md: a push to a long, secret
// topic on ntfy.sh, which SFG's phone subscribes to, and which does not touch the VPS. The topic is the repository secret
// OUTSIDE_NTFY_TOPIC (the same topic the outside node's outside-watch-notify uses); it is never printed.
//   node scripts/outside-notify.mjs result.json
// NTFY_URL replaces https://ntfy.sh (a test's stand-in listener). Exit 0 when everything that had to be said was sent or nothing had
// to be; 1 when something had to be said and could not be (no topic, or the push failed twice).
import { readFileSync } from "node:fs";

const result = JSON.parse(readFileSync(process.argv[2], "utf8"));
const messages = result.notify ?? [];
if (messages.length === 0) {
  console.log("nothing to tell");
  process.exit(0);
}
const topic = process.env.OUTSIDE_NTFY_TOPIC?.trim();
if (!topic || !/^[A-Za-z0-9_-]{16,}$/.test(topic)) {
  console.error("OUTSIDE_NTFY_TOPIC is not set (or is not a topic name): nothing was sent to the phone");
  process.exit(1);
}
const base = (process.env.NTFY_URL || "https://ntfy.sh").replace(/\/+$/, "");
let failed = false;
for (const message of messages) {
  const body = `${message.body}\n\nRun: ${process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : "by hand"}`;
  let sent = false;
  for (let attempt = 1; attempt <= 2 && !sent; attempt++) {
    try {
      const response = await fetch(`${base}/${topic}`, {
        method: "POST",
        headers: { Title: message.title, Priority: String(message.priority), Tags: message.kind === "incident" ? "rotating_light" : message.kind === "recovered" ? "white_check_mark" : "eyes" },
        body,
        signal: AbortSignal.timeout(20_000),
      });
      sent = response.ok;
    } catch {
      sent = false;
    }
    if (!sent && attempt === 1) await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  console.log(`${message.kind}: ${sent ? "sent" : "NOT sent"}`);
  if (!sent) failed = true;
}
process.exit(failed ? 1 : 0);
