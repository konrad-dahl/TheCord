import { beforeEach } from "vitest";
import { resetLimits } from "@/lib/limits";

// The limits count in the process, so one test's calls must not use up the next one's
beforeEach(() => resetLimits());
