import { publishedFile } from "@/lib/build-manifest";

export const dynamic = "force-dynamic";

// The owner's signature of the build manifest (docs/build-verification.md).
export const GET = () => publishedFile("build-manifest.sig");
