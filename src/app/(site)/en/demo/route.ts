import type { NextRequest } from "next/server";
import { demoRedirect } from "@/site/demo";

export function GET(req: NextRequest) {
  return demoRedirect(req, "en");
}
