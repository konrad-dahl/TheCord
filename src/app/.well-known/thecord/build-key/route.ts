import { publishedFile } from "@/lib/build-manifest";

export const dynamic = "force-dynamic";

// The owner's public key (docs/build-verification.md).
export const GET = () => publishedFile("build-key");
