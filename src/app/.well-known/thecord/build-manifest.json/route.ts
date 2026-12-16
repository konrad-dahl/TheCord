import { publishedFile } from "@/lib/build-manifest";

export const dynamic = "force-dynamic";

// The published build of the chat client (docs/build-verification.md)
export const GET = () => publishedFile("build-manifest.json");
