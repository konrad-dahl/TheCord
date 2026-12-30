import type { E2eeEngine } from "./engine";
import { requireE2ee } from "./flag";
import { BUILDS_METHODS, CHANNEL_METHODS, DM_METHODS, METHODS, NAMES_METHODS, PEOPLE_METHODS, type BuildsMethod, type ChannelMethod, type DmMethod, type NamesMethod, type PeopleMethod, type Method, type Reply, type Request, type StartOptions } from "./rpc";

/**
 * What the worker does with a request, apart from the worker itself, so it can be run and tested anywhere. `start` makes the
 * engine and is the first thing the switch is checked on; nothing it builds (the wasm module, the database, the locks) is
 * touched before that.
 */
export function createHandler(start: (options: StartOptions) => Promise<E2eeEngine>) {
  let engine: E2eeEngine | null = null;

  async function run(request: Request): Promise<unknown> {
    if (request.method === "start") {
      const [options] = request.args;
      requireE2ee(options.enabled);
      engine = await start(options);
      return null;
    }
    if (!engine) throw new Error("The worker has not been started");
    // The direct messages are the engine's `dm`: the method "dm.send" is `engine.dm.send`
    if (request.method.startsWith("dm.")) {
      const name = request.method.slice(3);
      if (!DM_METHODS.includes(name as DmMethod)) throw new Error(`Unknown method ${request.method}`);
      const dm = engine.dm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
      return dm[name].apply(engine.dm, request.args);
    }
    // The messages of a server's channels are the engine's `channels`: "channels.send" is `engine.channels.send`
    if (request.method.startsWith("channels.")) {
      const name = request.method.slice(9);
      if (!CHANNEL_METHODS.includes(name as ChannelMethod)) throw new Error(`Unknown method ${request.method}`);
      const channels = engine.channels as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
      return channels[name].apply(engine.channels, request.args);
    }
    // The names of a server are the engine's `names`: "names.seal" is `engine.names.seal`
    if (request.method.startsWith("names.")) {
      const name = request.method.slice(6);
      if (!NAMES_METHODS.includes(name as NamesMethod)) throw new Error(`Unknown method ${request.method}`);
      const names = engine.names as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
      return names[name].apply(engine.names, request.args);
    }
    // The builds members run are the engine's `builds`: "builds.publish" is `engine.builds.publish`
    if (request.method.startsWith("builds.")) {
      const name = request.method.slice(7);
      if (!BUILDS_METHODS.includes(name as BuildsMethod)) throw new Error(`Unknown method ${request.method}`);
      const builds = engine.builds as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
      return builds[name].apply(engine.builds, request.args);
    }
    // Who is in a server's group is the engine's `people`: "people.approve" is `engine.people.approve`
    if (request.method.startsWith("people.")) {
      const name = request.method.slice(7);
      if (!PEOPLE_METHODS.includes(name as PeopleMethod)) throw new Error(`Unknown method ${request.method}`);
      const people = engine.people as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
      return people[name].apply(engine.people, request.args);
    }
    if (!METHODS.includes(request.method as Method)) throw new Error(`Unknown method ${request.method}`);
    const call = engine[request.method as Method] as (...args: unknown[]) => Promise<unknown>;
    return call.apply(engine, request.args);
  }

  return async function handle(request: Request): Promise<Reply> {
    try {
      return { id: request.id, ok: true, value: await run(request) };
    } catch (error) {
      const e = error as { name?: string; message?: string; status?: number };
      return { id: request.id, ok: false, error: { name: e?.name ?? "Error", message: e?.message ?? String(error), ...(typeof e?.status === "number" ? { status: e.status } : {}) } };
    }
  };
}
