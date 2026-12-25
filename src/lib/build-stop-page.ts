import { NextResponse } from "next/server";
import { codeCheckText } from "@/i18n/build-check";
import { pathTo } from "@/site/routes";
import type { BuildStopState } from "./build-stop";

/** What the stop page's own policy lets it do: nothing but show text and one style block. No script, no form, no frame, no outside address. */
export const STOP_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * The page the chat origin answers with while the server has stopped the chat client: 503, in Swedish and English on one page, what
 * was found, the way back to the explanation on the main origin, and a refresh every minute so the chat comes back by itself. The
 * header `X-Chat-Stopped` carries the reason (letters and underscores only): the browser's worker and the outside check read it.
 * It holds no script.
 */
export function stopResponse(state: Extract<BuildStopState, { status: "stopped" }>, mainOrigin: string | null): NextResponse {
  const section = (lang: "sv" | "en") => {
    const t = codeCheckText[lang].stopped;
    const reason = t.why[state.reason] ?? state.reason;
    const more = mainOrigin ? `<p><a href="${escape(mainOrigin + pathTo(lang, "codeCheck"))}">${escape(t.more)}</a></p>` : "";
    return (
      `<section lang="${lang}"><h1>${escape(t.title)}</h1>` +
      t.paragraphs.map((p) => `<p>${escape(p)}</p>`).join("") +
      `<p>${escape(t.found)}: ${escape(reason)} <code>${escape(state.reason)}</code></p>${more}</section>`
    );
  };
  const html =
    `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta http-equiv="refresh" content="60"><meta name="robots" content="noindex"><title>${escape(codeCheckText.sv.stopped.title)} / ${escape(codeCheckText.en.stopped.title)}</title>` +
    `<style>body{font:17px/1.55 system-ui,sans-serif;background:#1b1a19;color:#ede7dc;margin:0;padding:2rem 1.25rem}main{max-width:38rem;margin:0 auto}` +
    `section+section{margin-top:2.5rem;padding-top:2rem;border-top:1px solid #3a3733}h1{font-size:1.5rem;line-height:1.25;margin:0 0 1rem}` +
    `a{color:#e69f0c}code{background:#2e2c29;padding:.1rem .35rem;border-radius:4px;font-size:.9em}</style></head><body><main>` +
    `${section("sv")}${section("en")}</main></body></html>`;
  return new NextResponse(html, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Retry-After": "60",
      "Content-Security-Policy": STOP_CSP,
      "X-Content-Type-Options": "nosniff",
      "X-Chat-Stopped": state.reason,
    },
  });
}

/** The answer for a script, style or worker file while the chat client is stopped: no body worth reading, the same reason header. */
export function stopFileResponse(state: Extract<BuildStopState, { status: "stopped" }>): NextResponse {
  return new NextResponse("The chat client is stopped.\n", {
    status: 503,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "60", "X-Content-Type-Options": "nosniff", "X-Chat-Stopped": state.reason, "Content-Security-Policy": "default-src 'none'" },
  });
}
