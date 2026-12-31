# The end-to-end encryption library in the browser

Status: built and live in production, where `E2EE_ENABLED=true`; with the switch unset the package stays shut. Card #1122 (the browser half of #1070, which the server half of the same work, the `/api/e2ee` routes, preceded).

*Note, 31 December 2026:* the readable messages from before the encryption are gone from the code. With the switch unset the package still stays shut, and an instance then has no messages at all, where this page says that nothing a person can see changes ([what was deleted](../security/legacy-purge.md)).

## Decision

| | |
|---|---|
| Library | **OpenMLS 0.9.2** (`openmls` on crates.io, Rust), with `openmls_rust_crypto` 0.6 as the crypto provider, compiled to WebAssembly with `wasm-bindgen` 0.2.130 |
| Protocol | MLS, RFC 9420 |
| Ciphersuite | **0x0001**, `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`. The only one the module is built to use: key packages of another suite are refused (`inspect_key_package`) and groups are made in this one |
| Fallback | **ts-mls** (a pure TypeScript implementation of RFC 9420 on the npm registry, 2.0.0 when this was written, with the ciphersuite 0x0001 among its suites), used only if the wasm build cannot be made or loaded. It is **not** in use and not added to `package.json`: OpenMLS built with the toolchain at hand, so the fallback stays a name and a reason, not code. Switching means replacing `src/lib/e2ee/wasm` and the thin `Mls` class `engine.ts` talks to (about twenty methods, listed in `wasm/src/lib.rs`); the engine, the store and the routes do not change |
| Where it runs | A dedicated worker started by the page (`src/lib/e2ee/worker.ts`). Nothing runs on the page's thread but the RPC |
| State | One sealed record per profile in IndexedDB, written under a Web Lock; see below |

The card names OpenMLS 0.9.x and the 0x0001 suite as the plan's recommendation and asks for this note if it could not be built. It could: a Rust 1.9x toolchain with the `wasm32-unknown-unknown` target, the `wasm-bindgen` 0.2.130 command line program and nothing else (the crypto provider is pure Rust, so no C compiler is needed for the wasm). Two things in the build are not obvious, and both are in the crate so they cannot be lost: OpenMLS pulls two versions of `getrandom` (0.4 and 0.2), which on `wasm32-unknown-unknown` need the `wasm_js`/`js` features and `--cfg getrandom_backend="wasm_js"` (`wasm/.cargo/config.toml`), and the clock is read through `web-time`, which is the `js` feature of `openmls`.

Why OpenMLS over the fallback: it is a maintained Rust implementation of the whole of RFC 9420 that runs the RFC's test vectors in its own suite, and it does the tree, the key schedule and the framing in one memory-safe module with the cryptography in pure Rust, which is what let it build for the browser with no C toolchain. The cost is the 1.2 MB module, below.

## What was built

`src/lib/e2ee` is the package. Nothing outside it imports it (a test fails if something does), so the pages and the app's bundle are untouched.

- `wasm/` the Rust crate (`src/lib.rs`), its build script (`build.sh`), the built module (`pkg/`) and a second build with the test-vector runner (`vectors-pkg/`, feature `vectors`, never loaded by the app). The built files are committed so that nobody needs Rust to run the app or the tests. The module's API is bytes in, bytes out: `init_identity`, `key_packages`, `create_group`, `add_members`, `remove_members`, `commit` (a self update), `merge_pending` / `discard_pending`, `join` (a welcome), `encrypt`, `process` (a commit or an application message), `members`, `leaves` (each with the key it signs with), `epoch`, `export_state`. Groups are always sent as `PrivateMessage` (the server sees no sender and no kind), carry the ratchet tree in the welcome, and keep eight past epochs so a message from just before a commit still opens.
- `engine.ts` the operations: `open` (identity, registration, key packages, welcomes), `createGroup`, `addDevices`, `removeDevices`, `commit`, `send`, `receive` / `ack`, `requestJoin` / `admitPending`. Each runs under the profile's lock, reads the state as stored and writes it back sealed before it lets go.
- `worker.ts`, `handler.ts`, `rpc.ts`, `client.ts` the worker and the page's handle on it (`E2eeClient`).
- `vault.ts`, `store.ts`, `idb.ts`, `locks.ts` the sealed state, where it is kept, and the Web Locks.
- `api.ts` the client of the `/api/e2ee` routes; `mock-service.ts` an in-memory service of the same contract, for the tests and the two-browser check.

### Commit flow

A commit is staged in the module, written to the sealed state together with the request it will make (so a page that dies mid-way can find out what happened), sent to `POST .../commits` with the epoch it was made in, and then either merged (201) or thrown away (409: another commit took the epoch; the engine catches up and makes its commit again, four tries). When the answer was lost, the next `pull` reads the group's commit for that epoch and merges ours if the bytes are ours, and discards it if they are not. A message works the same way through an outbox with a `clientId` the server stores once. Key packages claimed for a device are checked against the device's certificate (the credential must name that device and carry the signing key in the certificate) before anyone is added: the routes say the certificate is the client's to check.

A device removed from a group gets 404 from its routes (it has no device in the group any more) and cannot fetch the commit that removed it; the engine takes that 404 as the removal.

There is no timer anywhere: every operation is something the caller asked for, and `receive` / `sync` is what a caller does when it has a reason (a stream event, a person opening a group). The routes push nothing yet (architecture page); when they do, the user stream calls `receive`.

## The state, encrypted on the device

The wasm module holds its keys and the groups in memory; `export_state` gives them as one blob, which the engine puts next to its own bookkeeping (cursors, the inbox, the outbox) and seals with AES-256-GCM before it is written to IndexedDB (database `thecord-e2ee`, stores `state` and `keys`). The key is a non-extractable `CryptoKey` kept in the `keys` store (generated by the browser, never readable as bytes), and the associated data is the profile name and the record's version, so a record copied to another profile, or put back at an older version, does not open. The write is checked against the version it replaces inside the IndexedDB transaction.

What this protects: the stored bytes (a copied profile folder, a database export, a backup of the browser's data). What it does not: a page whose own scripts are taken over can ask the worker for anything the worker can do, and anyone with the unlocked browser profile can use the key. A key that needs the person (a passphrase, a passkey with PRF; the second factor already records `prfEnabled`) goes behind the `KeyStore` interface in `vault.ts` and changes nothing else.

## One tab writes at a time

Every operation runs inside `navigator.locks.request("thecord-e2ee:<profile>")`, exclusive for a write, shared for a read, and the lock is held for the whole operation, including the requests it makes, so a staged commit is never seen by another tab half done. A tab that opens the same profile gets its own worker and reads the record the first one left; the store refuses a write whose version is not the one it read, so a writer that somehow skipped the lock fails instead of overwriting. A browser without Web Locks makes the worker refuse to start (`LocksUnavailableError`), rather than run unlocked.

## The switch

`E2EE_ENABLED` is read by the server (`src/lib/e2ee-server/flag.ts`); a browser cannot read it, so the page is handed the answer (a server component passes `e2eeEnabled()` down) and gives it to the package as `enabled`. Every entry point asks first and before it does anything:

| Entry point | Off |
|---|---|
| `E2eeClient.open({ enabled })` | throws `E2eeDisabledError` before it makes a worker |
| the worker's `start` message (`handler.ts`) | answers the same error; the wasm module, the database and the locks are opened only after it |
| `E2eeEngine.create({ enabled })` (the engine's constructor is private) | throws before it touches the store, vault, locks or api |
| the routes (already) | 404 |

`src/__tests__/e2ee-flag.test.ts` covers both states of each, and reads the sources to check that nothing builds an engine, a worker or a database except through them. In production the switch is on and the chat client uses the package; on an instance with the switch unset nothing a person can see changes.

## Tests and checks

- `e2ee-vectors.test.ts` RFC 9420 test vectors for ciphersuite 1 from `mlswg/mls-implementations` (`test-vectors/`, commit `df3aa1d` of `passive-client-welcome.json`): the three passive client files (`passive-client-welcome`, `-handling-commit`, `-random`; 22 vectors) run on the wasm build with the `vectors` feature. A passive client joins from the welcome and takes in every proposal and commit, and its epoch authenticator has to equal the vector's after each. These exercise the key schedule, the tree, TreeKEM, proposals, PSKs and the framing end to end. Other vector files (`crypto-basics`, `key-schedule`, `tree-math`, `message-protection`, ...) test internals that OpenMLS does not export; OpenMLS runs them in its own suite and they are not repeated here. The vectors' key packages have run out (made in 2024 and 2025), so the test sets the clock (`Date.now`, which `web-time` reads) to a day inside each file's lifetimes while it runs.
- `e2ee-engine.test.ts` the engine on the real wasm module and the mock service: two and three people, adds, removes, commits, a lost race, a lost answer, a reload, a second tab, a swapped key package, and what the server and the sealed record can see.
- `e2ee-engine-routes.test.ts` the same flows on the **real routes** with the route tests' in-memory database, so the mock service is held to the routes' behaviour.
- `e2e/e2ee-browsers.mjs` two headless browsers (Chrome) on the production build, exchanging messages through the mock service: both devices start in a worker, add / welcome / message / commit, the sealed record in IndexedDB (non-extractable AES key, no plaintext), a reload, a second tab, the lock (a write waits while another tab holds the profile's lock), writes from two tabs at once, and the switch off (no worker, no database, no request). Run it with `PLAYWRIGHT_CORE=<dir with node_modules/playwright-core> CHROME_PATH=<chrome> node e2e/e2ee-browsers.mjs`. It is not in `pnpm test`, because it needs a browser and `playwright-core`, neither of which is a dependency of the project.

## Bundle size

Measured by `e2e/e2ee-browsers.mjs` on a Vite production build (minified) of the page that opens the client; what a page loads when it turns the package on, not what it loads otherwise (that is nothing: the package is imported by no page).

| File | Raw | gzip | brotli |
|---|---:|---:|---:|
| `mls_bg.wasm` (OpenMLS, ciphersuite 0x0001 and what it pulls in) | 1,277,527 | 470,175 | 358,597 |
| worker script (engine, vault, IndexedDB, locks, glue) | 28,190 | 8,211 | 7,334 |
| page script (`E2eeClient`) | 3,973 | 1,638 | 1,467 |
| **Total** | **1,309,690** | **480,024** | **367,398** |

(The page's `index.html` of the check is not counted.) The wasm module is fetched by the worker, not by the page, when a person first has a reason to use encryption, and can be cached for good: it changes only when `wasm/build.sh` is run again. `wasm-opt -Oz` was tried and gave 8 % raw and no gain after compression (472 KB gzip), so the build does not need `binaryen`. The module needs WebAssembly bulk memory, sign extension and non-trapping float-to-int conversion (checked with `wasm-opt --mvp-features`); no SIMD and no threads. That is Firefox 79, Safari 15 and Chrome 75 and later.

## What switching it on needed

These are changes the flag-off build must not make; they were made when the switch was turned on in production:

- `script-src` in `src/lib/csp.ts` needs `'wasm-unsafe-eval'` (a worker's own policy is the one served with its script), or the browser refuses to compile the module. `worker-src 'self'` already covers the worker; `connect-src 'self'` covers the routes.
- Next has to be told to emit the worker and the wasm file (`new Worker(new URL("./worker.ts", import.meta.url))` and the glue's `new URL("mls_bg.wasm", import.meta.url)` are the forms Next and Vite both bundle); the check above proves them with Vite, and a build of the app with a page that imports the package is the first thing the card that wires it in does.
- The database `thecord-e2ee` is listed in `src/site/storage.ts` as set in production (the storage test requires every browser storage use to be listed) and has a line in the privacy policy's Cookies section, in both languages. With the switch unset nothing is stored.
- A page must give `enabled` (the server's `e2eeEnabled()`), and a user stream event should call `receive`; a key that needs a person goes behind `KeyStore`.

## Rebuilding the module

`src/lib/e2ee/wasm/build.sh` (a Rust toolchain with `wasm32-unknown-unknown`, `wasm-bindgen-cli` 0.2.130 = the `wasm-bindgen` version `Cargo.lock` pins). It builds `pkg/` (shipped) and `vectors-pkg/` (tests) and fails on a changed lock file (`--locked`). Both are committed; run it after changing the crate or its dependencies, and commit the results with the lock file. The build leaves no path of the machine in the module, so the same compiler writes the same bytes anywhere. The `module` job of `reproduce.yml` builds it in a Rust image pinned by digest (rustc 1.100.1) and fails unless the result equals the committed `pkg/mls_bg.wasm`: build with that compiler before committing, and move the digest and the module together.
