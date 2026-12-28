// Sigstore's Rekor behind a local address, as far as the scripts use it: the log itself is scripts/lib/rekor-test-log.mjs, in
// memory with a key of its own. Used by the tests of the signing scripts and of the release workflows.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
// @ts-expect-error a plain ES module with no types
import { TestRekorLog } from "../../scripts/lib/rekor-test-log.mjs";

/** Rekor's `/api/v1/log/entries` as far as the scripts use it: 201 with the entry, 409 with its address when it is there already. */
export function fakeRekor(log: InstanceType<typeof TestRekorLog>) {
  const held = new Map<string, unknown>();
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET" && req.url?.startsWith("/api/v1/log/entries/")) {
        const entry = held.get(req.url.split("/").pop()!);
        res.statusCode = entry ? 200 : 404;
        return res.end(JSON.stringify(entry ? { [(entry as { uuid: string }).uuid]: entry } : {}));
      }
      const proposed = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      const content = proposed?.spec?.proposedContent;
      if (req.method !== "POST" || proposed.kind !== "dsse" || !content) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ code: 400, message: `entry kind '${proposed.kind}' is not enabled for submission on this server` }));
      }
      const pem = Buffer.from(content.verifiers[0], "base64").toString();
      const body = TestRekorLog.dsseBody({ envelope: content.envelope, publicKeyBase64: pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "") });
      const id = body.spec.envelopeHash.value;
      const existing = [...held.values()].find((entry) => (entry as { id: string }).id === id) as { uuid: string } | undefined;
      if (existing) {
        res.statusCode = 409;
        res.setHeader("Location", `/api/v1/log/entries/${existing.uuid}`);
        return res.end(JSON.stringify({ code: 409, message: "an equivalent entry already exists" }));
      }
      const entry = { ...log.record(body), id };
      held.set(entry.uuid, entry);
      res.statusCode = 201;
      const { uuid, ...rest } = entry;
      res.end(JSON.stringify({ [uuid]: rest }));
    });
  });
  return {
    requests,
    start: () => new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))),
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}
