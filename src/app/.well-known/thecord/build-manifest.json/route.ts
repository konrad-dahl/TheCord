import { publishedFile } from "@/lib/build-manifest";

export const dynamic = "force-dynamic";

// The manifest of every file of the chat client's build (docs/build-verification.md).
export const GET = () => publishedFile("build-manifest.json");
