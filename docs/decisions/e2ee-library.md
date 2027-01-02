# The end-to-end encryption library in the browser

Status: built and live in production, where `E2EE_ENABLED=true`; with the switch unset the package stays shut. Card #1122 (the browser half of #1070, which the server half of the same work, the `/api/e2ee` routes, preceded).

*Note, 31 December 2026:* the readable messages from before the encryption are gone from the code. With the switch unset the package still stays shut, and an instance then has no messages at all, where this page says that nothing a person can see changes ([what was deleted](../security/legacy-purge.md)).

## Decision

| | |
|---|---|
| Library | **OpenMLS 0.9.2** (`openmls` on crates.io, Rust), with `openmls_libcrux_crypto` 0.4.0 as the crypto provider, compiled to WebAssembly with `wasm-bindgen` 0.2.130. `libcrux-kem` 0.0.9 under it is a copy with two fixes ([below](#known-holes-in-the-crates)) |
| Protocol | MLS, RFC 9420 |
| Ciphersuite | **0x004F**, `MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519`, a hybrid of ML-KEM-768 and X25519 ([the design](../security/design.md#mls-one-group-per-set-of-readers)). The only one the module is built to use: key packages of another suite are refused (`inspect_key_package`) and groups are made in this one |
| Fallback | **ts-mls** (a pure TypeScript implementation of RFC 9420 on the npm registry, 2.0.0 when this was written, with the ciphersuite 0x0001 among its suites), used only if the wasm build cannot be made or loaded. It is **not** in use and not added to `package.json`: OpenMLS built with the toolchain at hand, so the fallback stays a name and a reason, not code. Switching means replacing `src/lib/e2ee/wasm` and the thin `Mls` class `engine.ts` talks to (about twenty methods, listed in `wasm/src/lib.rs`); the engine, the store and the routes do not change |
| Where it runs | A dedicated worker started by the page (`src/lib/e2ee/worker.ts`). Nothing runs on the page's thread but the RPC |
| State | One sealed record per profile in IndexedDB, written under a Web Lock; see below |

The card names OpenMLS 0.9.x and the 0x0001 suite as the plan's recommendation and asks for this note if it could not be built. It could: a Rust 1.9x toolchain with the `wasm32-unknown-unknown` target, the `wasm-bindgen` 0.2.130 command line program and nothing else (the crypto provider is pure Rust, so no C compiler is needed for the wasm). Two things in the build are not obvious, and both are in the crate so they cannot be lost: OpenMLS pulls two versions of `getrandom` (0.4 and 0.2), which on `wasm32-unknown-unknown` need the `wasm_js`/`js` features and `--cfg getrandom_backend="wasm_js"` (`wasm/.cargo/config.toml`), and the clock is read through `web-time`, which is the `js` feature of `openmls`.

Why OpenMLS over the fallback: it is a maintained Rust implementation of the whole of RFC 9420 that runs the RFC's test vectors in its own suite, and it does the tree, the key schedule and the framing in one memory-safe module with the cryptography in pure Rust, which is what let it build for the browser with no C toolchain. The cost is the 1.5 MB module, below.

## What was built

`src/lib/e2ee` is the package. Only a few named files outside it import it for its types or its plain modules (`e2ee-flag.test.ts` fails when another one does), and the client itself is loaded by `import()` when a device is opened.

- `wasm/` the Rust crate (`src/lib.rs`), its build script (`build.sh`), the built module (`pkg/`) and a second build with the test-vector runner (`vectors-pkg/`, feature `vectors`, never loaded by the app). The built files are committed so that nobody needs Rust to run the app or the tests. The module's API is bytes in, bytes out: `init_identity`, `key_packages`, `create_group`, `add_members`, `remove_members`, `commit` (a self update), `merge_pending` / `discard_pending`, `join` (a welcome), `encrypt`, `process` (a commit or an application message), `members`, `leaves` (each with the key it signs with), `epoch`, `export_state`. Groups are always sent as `PrivateMessage` (the server sees no sender and no kind), carry the ratchet tree in the welcome, and keep eight past epochs so a message from just before a commit still opens.
- `engine.ts` the operations: `open` (identity, registration, key packages, welcomes), `createGroup`, `addDevices`, `removeDevices`, `commit`, `send`, `receive` / `ack`, `requestJoin` / `admitPending`. Each runs under the profile's lock, reads the state as stored and writes it back sealed before it lets go.
- `worker.ts`, `handler.ts`, `rpc.ts`, `client.ts` the worker and the page's handle on it (`E2eeClient`).
- `vault.ts`, `store.ts`, `idb.ts`, `locks.ts` the sealed state, where it is kept, and the Web Locks.
- `api.ts` the client of the `/api/e2ee` routes; `mock-service.ts` an in-memory service of the same contract, for the tests and the two-browser check.

### Commit flow

A commit is staged in the module, written to the sealed state together with the request it will make (so a page that dies mid-way can find out what happened), sent to `POST .../commits` with the epoch it was made in, and then either merged (201) or thrown away (409: another commit took the epoch; the engine catches up and makes its commit again, four tries). When the answer was lost, the next `pull` reads the group's commit for that epoch and merges ours if the bytes are ours, and discards it if they are not. A message works the same way through an outbox with a `clientId` the server stores once. Key packages claimed for a device are checked against the device's certificate (the credential must name that device and carry the signing key in the certificate) before anyone is added: the routes say the certificate is the client's to check.

A device removed from a group gets 404 from its routes (it has no device in the group any more) and cannot fetch the commit that removed it; the engine takes that 404 as the removal.

There is no timer anywhere: every operation is something the caller asked for, and `receive` / `sync` is what a caller does when it has a reason (a stream event, a person opening a group). The routes publish events such as `e2ee.message` on the person's own stream, and those are what call `receive`.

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
- `e2ee-short-keys.test.ts` key packages with a key of the wrong length, signed again by their own device, given to the module and to an owner's engine: each is refused with an error, and the next person gets in.
- `e2ee-engine-routes.test.ts` the same flows on the **real routes** with the route tests' in-memory database, so the mock service is held to the routes' behaviour.
- `e2e/e2ee-browsers.mjs` two headless browsers (Chrome) on the production build, exchanging messages through the mock service: both devices start in a worker, add / welcome / message / commit, the sealed record in IndexedDB (non-extractable AES key, no plaintext), a reload, a second tab, the lock (a write waits while another tab holds the profile's lock), writes from two tabs at once, and the switch off (no worker, no database, no request). Run it with `PLAYWRIGHT_CORE=<dir with node_modules/playwright-core> CHROME_PATH=<chrome> node e2e/e2ee-browsers.mjs`. It is not in `pnpm test`, because it needs a browser and `playwright-core`, neither of which is a dependency of the project.

## Bundle size

Measured on the committed `pkg/mls_bg.wasm`, compressed with Node's `zlib` at its default settings. A page loads it when it opens a device and not before.

| File | Raw | gzip | brotli |
|---|---:|---:|---:|
| `mls_bg.wasm` (OpenMLS, ciphersuite 0x004F and what it pulls in) | 1,504,784 | 517,465 | 387,481 |

The wasm module is fetched by the worker, not by the page, when a person first has a reason to use encryption, and can be cached for good: it changes only when `wasm/build.sh` is run again. `wasm-opt -Oz` was tried and gave 8 % raw and no gain after compression, so the build does not need `binaryen`. The module needs WebAssembly bulk memory, sign extension and non-trapping float-to-int conversion (checked with `wasm-opt --mvp-features`); no SIMD and no threads. That is Firefox 79, Safari 15 and Chrome 75 and later.

## What switching it on needed

These are changes the flag-off build must not make; they were made when the switch was turned on in production:

- `script-src` in `src/lib/csp.ts` needs `'wasm-unsafe-eval'` (a worker's own policy is the one served with its script), or the browser refuses to compile the module. `worker-src 'self'` already covers the worker; `connect-src 'self'` covers the routes.
- Next has to be told to emit the worker and the wasm file (`new Worker(new URL("./worker.ts", import.meta.url))` and the glue's `new URL("mls_bg.wasm", import.meta.url)` are the forms Next and Vite both bundle); the check above proves them with Vite, and a build of the app with a page that imports the package is the first thing the card that wires it in does.
- The database `thecord-e2ee` is listed in `src/site/storage.ts` as set in production (the storage test requires every browser storage use to be listed) and has a line in the privacy policy's Cookies section, in both languages. With the switch unset nothing is stored.
- A page must give `enabled` (the server's `e2eeEnabled()`), and a user stream event should call `receive`; a key that needs a person goes behind `KeyStore`.

## Known holes in the crates

On 2 January 2027 I checked `Cargo.lock` against the advisories at [osv.dev](https://osv.dev) for the first time. The lock file lists more than is compiled, so each was looked up in what the shipped module holds (`cargo tree --target wasm32-unknown-unknown -e normal`) and in what can reach it.

| Advisory | In the module | What came of it |
|---|---|---|
| `libcrux-kem` 0.0.9, RUSTSEC-2026-0331: a panic on a hybrid public key that is too short | Yes, and **it could be reached**: whoever was let into a group could publish a key package with a short key, signed by their own device. Adding them stopped the module of the owner or moderator who did, and opening the server did it again after every reload | Fixed in the copy in `wasm/vendor/libcrux-kem`. The module also refuses a key package with a key that nothing can be sealed to, and the engine passes such a device over |
| `libcrux-kem` 0.0.9, RUSTSEC-2026-0330: a panic on a short seed | Yes. Not reached: the function is never called, and no seed comes from outside | Fixed in the same copy |
| `curve25519-dalek` 4.1.3, RUSTSEC-2026-0620: wrong results on AVX-512 | Yes, for signing. Not reached: that code is for x86-64 processors only | Moved to 4.1.4 |
| `libcrux-hmac-drbg` 0.0.1, RUSTSEC-2026-0329: a panic when a multiple of 65,536 random bytes is asked for | Yes. Not reached: OpenMLS's provider does not call that function, and asks for 32 bytes or fewer at a time | Stays: the fix is in 0.0.2, and the provider pins 0.0.1 |
| `crypto-bigint` 0.5.5, RUSTSEC-2026-0387: timing that depends on secrets | Compiled, for the P-256 and P-384 signatures of `openmls_basic_credential`. Not reached: this module signs with Ed25519 only | Stays: the fix is in 0.7.6, and `elliptic-curve` 0.13 needs 0.5 |
| `libsqlite3-sys` 0.35.0, RUSTSEC-2026-0459 | No: an optional part of OpenMLS that nothing here switches on | Nothing to do |
| `proc-macro-error2` 2.0.1, no longer maintained | No: it belongs to libcrux's own proof tool (`cfg(hax)`) and is never built here | Nothing to do |

**Why a copy and not OpenMLS 0.10.** OpenMLS 0.9 reaches `libcrux-kem` through `hpke-rs-libcrux` 0.7.0, which pins 0.0.9 exactly, so the fixed 0.0.10 cannot be taken alone. OpenMLS 0.10.0 brings it, and also derives the keys of this ciphersuite in another way and gives the suite another number (0x0010): its changelog says that groups and key packages of 0.9 cannot be used with it. Moving to it means a new group for every server and every conversation, which is a change of its own. The copy is the published crate with the length checks of 0.0.10 and nothing else; its `CHANGELOG.md` names them. It goes when OpenMLS moves.

**What is left.** An owner or a moderator, or a member in the cases where the server takes a commit from one, can still put a bad key in the tree with a commit of their own. The others then get an error where the module used to stop, and the group stands still, as with any other commit that breaks one ([the threat model](../security/threat-model.md#adversaries-and-the-verdict-for-each)).

## Rebuilding the module

`src/lib/e2ee/wasm/build.sh` (a Rust toolchain with `wasm32-unknown-unknown`, `wasm-bindgen-cli` 0.2.130 = the `wasm-bindgen` version `Cargo.lock` pins). It builds `pkg/` (shipped) and `vectors-pkg/` (tests) and fails on a changed lock file (`--locked`). Both are committed; run it after changing the crate or its dependencies, and commit the results with the lock file. The build leaves no path of the machine in the module, so the same compiler writes the same bytes anywhere. The `module` job of `reproduce.yml` builds it in a Rust image pinned by digest (rustc 1.100.1) and fails unless the result equals the committed `pkg/mls_bg.wasm`: build with that compiler before committing, and move the digest and the module together.
