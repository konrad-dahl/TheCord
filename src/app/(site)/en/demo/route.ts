import type { NextRequest } from "next/server";
import { demoRedirect } from "@/site/demo";

/** Picks the demo user in a development process and goes to the English page; 404 in a production build. */
export function GET(req: NextRequest) {
  return demoRedirect(req, "en");
}
