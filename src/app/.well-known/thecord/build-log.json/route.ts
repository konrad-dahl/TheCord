import { publishedFile } from "@/lib/build-manifest";

export const dynamic = "force-dynamic";

// The build's entry in Sigstore's public Rekor log, with its inclusion proof (docs/build-verification.md)
export const GET = () => publishedFile("build-log.json");
