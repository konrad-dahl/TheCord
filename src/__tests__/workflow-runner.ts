// Runs a GitHub Actions workflow of this repository on this machine: the jobs in the order their `needs` give, the `run:` blocks
// exactly as the file holds them in a shell, and the checkout and artifact actions imitated with git and copies. A job whose
// needs did not all succeed does not run, as on GitHub. What a workflow asks of the outside world (ssh, the network, the image
// build) is what the test puts first on PATH. It reads only the part of YAML these workflows use and fails on anything else.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

export type Yaml = string | Yaml[] | { [key: string]: Yaml };

export interface Step {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
  run?: string;
  [key: string]: unknown;
}

export interface Job {
  name?: string;
  if?: string;
  needs?: string | string[];
  environment?: string;
  container?: { image: string };
  strategy?: { matrix: Record<string, string[]> };
  permissions?: Record<string, string>;
  concurrency?: Record<string, string>;
  env?: Record<string, string>;
  steps: Step[];
  [key: string]: unknown;
}

export interface Workflow {
  name: string;
  on: Record<string, unknown>;
  jobs: Record<string, Job>;
}

export function parseYaml(text: string): Yaml {
  const lines = text.split("\n");
  let at = 0;
  const indentOf = (line: string) => line.length - line.trimStart().length;
  const peek = (): string | null => {
    while (at < lines.length && (lines[at].trim() === "" || lines[at].trim().startsWith("#"))) at++;
    return at < lines.length ? lines[at] : null;
  };
  const scalar = (raw: string): Yaml => {
    const value = raw.trim();
    if (value.startsWith('"') || value.startsWith("'")) return value.slice(1, value.lastIndexOf(value[0]));
    const bare = value.replace(/\s+#.*$/, "");
    if (bare.startsWith("[") && bare.endsWith("]")) return bare.slice(1, -1).split(",").map((item) => item.trim());
    return bare;
  };
  const block = (parent: number): string => {
    const out: string[] = [];
    let indent: number | null = null;
    for (; at < lines.length; at++) {
      const line = lines[at];
      if (line.trim() === "") out.push("");
      else if (indentOf(line) <= parent) break;
      else out.push(line.slice((indent ??= indentOf(line))));
    }
    return out.join("\n").replace(/\n+$/, "") + "\n";
  };
  const node = (indent: number): Yaml => {
    let line: string | null;
    if (peek()!.trimStart().startsWith("- ")) {
      const list: Yaml[] = [];
      while ((line = peek()) !== null && indentOf(line) === indent && line.trimStart().startsWith("- ")) {
        const rest = line.trimStart().slice(2);
        if (/^[\w-]+:(\s|$)/.test(rest)) {
          lines[at] = " ".repeat(indent + 2) + rest;
          list.push(node(indent + 2));
        } else {
          at++;
          list.push(scalar(rest));
        }
      }
      return list;
    }
    const map: { [key: string]: Yaml } = {};
    while ((line = peek()) !== null && indentOf(line) === indent && !line.trimStart().startsWith("- ")) {
      const match = /^([\w.-]+):(?:\s+(.*))?$/.exec(line.trim());
      if (!match) throw new Error(`cannot read the workflow line: ${line}`);
      at++;
      const [, key, rest = ""] = match;
      if (rest === "|") map[key] = block(indent);
      else if (rest !== "" && !rest.startsWith("#")) map[key] = scalar(rest);
      else {
        const next = peek();
        map[key] = next !== null && indentOf(next) > indent ? node(indentOf(next)) : "";
      }
    }
    if (line !== null && indentOf(line) > indent) throw new Error(`cannot read the workflow line: ${line}`);
    return map;
  };
  return node(0);
}

export function readWorkflow(file: string): Workflow {
  return parseYaml(readFileSync(file, "utf8")) as unknown as Workflow;
}

export const needsOf = (job: Job): string[] => (job.needs === undefined ? [] : [job.needs].flat());

export interface RunOptions {
  /** A folder of this run's own, for the jobs' workspaces and the artifacts. */
  dir: string;
  /** The repository on "GitHub": a bare one. */
  remote: string;
  /** What each `${{ ... }}` of the workflow stands for in this run; matrix and step outputs are filled in here. */
  values: Record<string, string>;
  env: Record<string, string>;
}

export interface RunResult {
  /** "success", "failure" or "skipped", by job id. */
  jobs: Record<string, string>;
  /** Everything the steps wrote, in order, each under its job and step. */
  output: string;
}

const run = (command: string, args: string[], cwd: string, env: Record<string, string>) =>
  new Promise<{ code: number; output: string }>((resolve) => {
    const child = spawn(command, args, { cwd, env: env as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });

async function git(cwd: string, env: Record<string, string>, ...args: string[]) {
  const result = await run("git", args, cwd, env);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.output}`);
}

async function uses(step: Step, workspace: string, artifacts: string, options: RunOptions, fill: (text: string) => string) {
  const action = step.uses!.split("@")[0];
  const input = Object.fromEntries(Object.entries(step.with ?? {}).map(([key, value]) => [key, fill(value)]));
  if (action === "actions/checkout") {
    // Shallow unless the workflow asks for the whole history, as the action does it
    const depth = input["fetch-depth"] === "0" ? [] : ["--depth", "1"];
    await git(workspace, options.env, "clone", "--quiet", ...depth, `file://${options.remote}`, ".");
    if (input.ref) {
      await git(workspace, options.env, "fetch", "--quiet", ...depth, "origin", input.ref);
      await git(workspace, options.env, "checkout", "--quiet", "--detach", input.ref);
    }
  } else if (action === "actions/upload-artifact") {
    const target = path.join(artifacts, input.name);
    if (existsSync(target) && input.overwrite !== "true") throw new Error(`the artifact ${input.name} exists`);
    const source = path.join(workspace, input.path);
    mkdirSync(target, { recursive: true });
    cpSync(source, statSync(source).isDirectory() ? target : path.join(target, path.basename(source)), { recursive: true });
  } else if (action === "actions/download-artifact") {
    const pattern = input.pattern ? new RegExp(`^${input.pattern.replace("*", ".*")}$`) : null;
    const names = readdirSync(artifacts).filter((name) => (pattern ? pattern.test(name) : name === input.name));
    if (names.length === 0) throw new Error(`no artifact ${input.name ?? input.pattern}`);
    for (const name of names) cpSync(path.join(artifacts, name), path.join(workspace, input.path ?? "."), { recursive: true });
  } else if (action !== "actions/setup-node") {
    throw new Error(`the test does not know the action ${step.uses}`);
  }
}

export async function runWorkflow(workflow: Workflow, options: RunOptions): Promise<RunResult> {
  const artifacts = mkdtempSync(path.join(options.dir, "artifacts-"));
  const result: RunResult = { jobs: {}, output: "" };
  const waiting = Object.keys(workflow.jobs);
  while (waiting.length) {
    const id = waiting.find((name) => needsOf(workflow.jobs[name]).every((need) => need in result.jobs));
    if (!id) throw new Error("the jobs need each other in a circle");
    waiting.splice(waiting.indexOf(id), 1);
    const job = workflow.jobs[id];
    if (needsOf(job).some((need) => result.jobs[need] !== "success")) {
      result.jobs[id] = "skipped";
      continue;
    }
    const matrix = Object.entries(job.strategy?.matrix ?? {});
    if (matrix.length > 1) throw new Error("one matrix key is all the test knows");
    const runs = matrix.length ? matrix[0][1].map((value) => ({ [`matrix.${matrix[0][0]}`]: value })) : [{}];
    let jobFailed = false;
    for (const values of runs) {
      const workspace = mkdtempSync(path.join(options.dir, `${id}-`));
      const temp = mkdtempSync(path.join(options.dir, `temp-${id}-`));
      const known: Record<string, string> = { ...options.values, ...values };
      const fill = (text: string) =>
        text.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, expression: string) => {
          if (!(expression in known)) throw new Error(`the test gives no value for \${{ ${expression} }}`);
          return known[expression];
        });
      const filled = (env: Record<string, string> = {}) => Object.fromEntries(Object.entries(env).map(([key, value]) => [key, fill(value)]));
      let failed = false;
      for (const step of job.steps) {
        if (step.if !== undefined && step.if !== "failure()") throw new Error(`the test does not know the condition ${step.if}`);
        if (step.if === "failure()" ? !failed : failed) continue;
        result.output += `=== ${id} / ${step.name ?? step.uses}\n`;
        if (step.uses) {
          await uses(step, workspace, artifacts, options, fill);
          continue;
        }
        const outputs = path.join(temp, "outputs");
        writeFileSync(outputs, "");
        const env = { ...options.env, ...filled(job.env), ...filled(step.env), GITHUB_OUTPUT: outputs, GITHUB_WORKSPACE: workspace, RUNNER_TEMP: temp };
        // GitHub runs a step with `sh -e` in a container job and `bash -e` on the runner
        const done = await run(job.container ? "sh" : "bash", ["-e", "-c", fill(step.run!)], workspace, env);
        result.output += done.output;
        if (done.code !== 0) failed = true;
        if (step.id) for (const line of readFileSync(outputs, "utf8").split("\n").filter(Boolean)) known[`steps.${step.id}.outputs.${line.slice(0, line.indexOf("="))}`] = line.slice(line.indexOf("=") + 1);
      }
      jobFailed ||= failed;
    }
    result.jobs[id] = jobFailed ? "failure" : "success";
  }
  return result;
}
