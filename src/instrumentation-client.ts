// Runs in the browser before any of the app's own code.
//
// Zod checks once whether it may compile its object parsers with Function(""). The page's Content-Security-Policy
// allows no eval, so the check is refused and the browser reports a violation, although Zod then parses the same way
// without it. Telling Zod up front that it runs without eval skips the check, so the console stays free of violations.
import { z } from "zod";

z.config({ jitless: true });
