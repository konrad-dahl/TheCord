import init, { initSync, Mls } from "./wasm/pkg/mls.js";
import type { MlsClass } from "./engine";

/**
 * Loads the OpenMLS module (wasm/pkg, built by wasm/build.sh) once and gives its class. Without a source the module is
 * fetched from where the bundler put it next to the glue file; a test gives the bytes it read.
 */
let loaded: Promise<MlsClass> | null = null;

export function loadMls(source?: BufferSource | WebAssembly.Module): Promise<MlsClass> {
  if (!loaded) {
    loaded = (async () => {
      if (source) initSync({ module: source });
      else await init();
      return Mls;
    })();
    loaded.catch(() => {
      loaded = null;
    });
  }
  return loaded;
}
