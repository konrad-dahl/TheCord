# Third-party notices

TheCord itself is source-available under the [PolyForm Shield License 1.0.0](LICENSE). The software below is not covered by that license: each package keeps its own license, listed here. The lists are generated from `src/lib/e2ee/wasm/Cargo.lock` (the Rust crates compiled into the WebAssembly module in `src/lib/e2ee/wasm/pkg`) and from `pnpm-lock.yaml` (the npm packages), and the license of each entry is the one its own `Cargo.toml` or `package.json` declares, as an SPDX expression. Where an expression offers a choice (`MIT OR Apache-2.0`), either license may be used.

The typefaces under `src/fonts` are licensed under the SIL Open Font License 1.1 (see `src/fonts/README.md`).

## WebAssembly module (Rust crates)

The MLS engine is OpenMLS 0.9.2 (MIT) with its libcrux back end (`openmls_libcrux_crypto`), built to WebAssembly with `wasm-bindgen` (MIT OR Apache-2.0). The list is every crate in `Cargo.lock`; some of them (build-time macros, platform crates for targets other than the browser) are not in the shipped `.wasm` file, so the list is a superset of what is bundled. 220 crates.

The WebAssembly module includes hpke-rs, hpke-rs-crypto and hpke-rs-libcrux 0.7.0, unmodified, under the Mozilla Public License 2.0. Their source code is at https://docs.rs/crate/hpke-rs/0.7.0/source/ and at the same address under each of the other two names.

libcrux-kem is used in a changed copy: 0.0.9 with two fixes of 0.0.10, in [`src/lib/e2ee/wasm/vendor/libcrux-kem`](src/lib/e2ee/wasm/vendor/libcrux-kem), whose `CHANGELOG.md` names them.

| Package | Version | License |
| --- | --- | --- |
| addr2line | 0.27.1 | Apache-2.0 OR MIT |
| adler2 | 2.0.1 | 0BSD OR MIT OR Apache-2.0 |
| aead | 0.5.2 | MIT OR Apache-2.0 |
| aes | 0.8.4 | MIT OR Apache-2.0 |
| aes-gcm | 0.10.3 | Apache-2.0 OR MIT |
| aho-corasick | 1.1.5 | Unlicense OR MIT |
| autocfg | 1.5.2 | Apache-2.0 OR MIT |
| backtrace | 0.3.77 | MIT OR Apache-2.0 |
| base16ct | 0.2.0 | Apache-2.0 OR MIT |
| base64ct | 1.8.3 | Apache-2.0 OR MIT |
| bindgen | 0.72.1 | BSD-3-Clause |
| bitflags | 2.13.2 | MIT OR Apache-2.0 |
| block-buffer | 0.10.4 | MIT OR Apache-2.0 |
| block-buffer | 0.12.2 | MIT OR Apache-2.0 |
| bumpalo | 3.20.4 | MIT OR Apache-2.0 |
| cast | 0.3.0 | MIT OR Apache-2.0 |
| cc | 1.14.0 | MIT OR Apache-2.0 |
| cexpr | 0.6.0 | Apache-2.0/MIT |
| cfg-if | 1.0.5 | MIT OR Apache-2.0 |
| chacha20 | 0.10.2 | MIT OR Apache-2.0 |
| chacha20 | 0.9.1 | Apache-2.0 OR MIT |
| chacha20poly1305 | 0.10.1 | Apache-2.0 OR MIT |
| cipher | 0.4.4 | MIT OR Apache-2.0 |
| clang-sys | 1.9.1 | Apache-2.0 |
| cmov | 0.5.4 | Apache-2.0 OR MIT |
| const-oid | 0.10.3 | Apache-2.0 OR MIT |
| const-oid | 0.9.6 | Apache-2.0 OR MIT |
| core-models | 0.0.7 | Apache-2.0 |
| cpufeatures | 0.2.17 | MIT OR Apache-2.0 |
| cpufeatures | 0.3.2 | MIT OR Apache-2.0 |
| crabgrind | 0.2.6 | MIT |
| crossbeam-deque | 0.8.8 | MIT OR Apache-2.0 |
| crossbeam-epoch | 0.9.21 | MIT OR Apache-2.0 |
| crossbeam-utils | 0.8.23 | MIT OR Apache-2.0 |
| crypto-bigint | 0.5.5 | Apache-2.0 OR MIT |
| crypto-common | 0.1.7 | MIT OR Apache-2.0 |
| crypto-common | 0.2.2 | MIT OR Apache-2.0 |
| ctr | 0.9.2 | MIT OR Apache-2.0 |
| ctutils | 0.4.9 | Apache-2.0 OR MIT |
| curve25519-dalek | 4.1.4 | BSD-3-Clause |
| curve25519-dalek | 5.1.0 | BSD-3-Clause |
| curve25519-dalek-derive | 0.1.1 | MIT/Apache-2.0 |
| der | 0.7.10 | Apache-2.0 OR MIT |
| der | 0.8.3 | Apache-2.0 OR MIT |
| digest | 0.10.7 | MIT OR Apache-2.0 |
| digest | 0.11.3 | MIT OR Apache-2.0 |
| ecdsa | 0.16.9 | Apache-2.0 OR MIT |
| ed25519 | 2.2.3 | Apache-2.0 OR MIT |
| ed25519-dalek | 2.2.0 | BSD-3-Clause |
| either | 1.19.0 | MIT OR Apache-2.0 |
| elliptic-curve | 0.13.8 | Apache-2.0 OR MIT |
| ff | 0.13.1 | MIT/Apache-2.0 |
| fiat-crypto | 0.2.9 | MIT OR Apache-2.0 OR BSD-1-Clause |
| fiat-crypto | 0.3.0 | MIT OR Apache-2.0 OR BSD-1-Clause |
| find-msvc-tools | 0.1.18 | MIT OR Apache-2.0 |
| futures-core | 0.3.34 | MIT OR Apache-2.0 |
| futures-task | 0.3.34 | MIT OR Apache-2.0 |
| futures-util | 0.3.34 | MIT OR Apache-2.0 |
| generic-array | 0.14.7 | MIT |
| getrandom | 0.2.17 | MIT OR Apache-2.0 |
| getrandom | 0.4.4 | MIT OR Apache-2.0 |
| ghash | 0.5.1 | Apache-2.0 OR MIT |
| gimli | 0.34.1 | MIT OR Apache-2.0 |
| glob | 0.3.4 | MIT OR Apache-2.0 |
| group | 0.13.0 | MIT/Apache-2.0 |
| hax-lib | 0.3.7 | Apache-2.0 |
| hax-lib-macros | 0.3.7 | Apache-2.0 |
| hax-lib-macros-types | 0.3.7 | Apache-2.0 |
| hex | 0.4.3 | MIT OR Apache-2.0 |
| hkdf | 0.12.4 | MIT OR Apache-2.0 |
| hkdf | 0.13.0 | MIT OR Apache-2.0 |
| hmac | 0.12.1 | MIT OR Apache-2.0 |
| hmac | 0.13.0 | MIT OR Apache-2.0 |
| hpke-rs | 0.7.0 | MPL-2.0 |
| hpke-rs-crypto | 0.7.0 | MPL-2.0 |
| hpke-rs-libcrux | 0.7.0 | MPL-2.0 |
| hpke-rs-rust-crypto | 0.7.0 | MPL-2.0 |
| hybrid-array | 0.4.16 | MIT OR Apache-2.0 |
| inout | 0.1.4 | MIT OR Apache-2.0 |
| itertools | 0.13.0 | MIT OR Apache-2.0 |
| itertools | 0.14.0 | MIT OR Apache-2.0 |
| itoa | 1.0.19 | MIT OR Apache-2.0 |
| js-sys | 0.3.107 | MIT OR Apache-2.0 |
| k256 | 0.13.4 | Apache-2.0 OR MIT |
| keccak | 0.2.3 | Apache-2.0 OR MIT |
| kem | 0.3.0 | Apache-2.0 OR MIT |
| libc | 0.2.191 | MIT OR Apache-2.0 |
| libcrux-aead | 0.0.9 | Apache-2.0 |
| libcrux-aes | 0.0.9 | Apache-2.0 |
| libcrux-chacha20poly1305 | 0.0.9 | Apache-2.0 |
| libcrux-curve25519 | 0.0.8 | Apache-2.0 |
| libcrux-ecdh | 0.0.8 | Apache-2.0 |
| libcrux-hacl-rs | 0.0.5 | Apache-2.0 |
| libcrux-hkdf | 0.0.8 | Apache-2.0 |
| libcrux-hmac | 0.0.8 | Apache-2.0 |
| libcrux-intrinsics | 0.0.8 | Apache-2.0 |
| libcrux-kem | 0.0.9+thecord.1 | Apache-2.0 |
| libcrux-macros | 0.0.3 | Apache-2.0 |
| libcrux-ml-kem | 0.0.10 | Apache-2.0 |
| libcrux-p256 | 0.0.8 | Apache-2.0 |
| libcrux-platform | 0.0.3 | Apache-2.0 |
| libcrux-poly1305 | 0.0.6 | Apache-2.0 |
| libcrux-secrets | 0.0.6 | Apache-2.0 |
| libcrux-sha2 | 0.0.8 | Apache-2.0 |
| libcrux-sha3 | 0.0.10 | Apache-2.0 |
| libcrux-traits | 0.0.8 | Apache-2.0 |
| libloading | 0.8.9 | ISC |
| libm | 0.2.16 | MIT |
| log | 0.4.35 | MIT OR Apache-2.0 |
| memchr | 2.8.4 | Unlicense OR MIT |
| minicov | 0.3.8 | Apache-2.0/MIT |
| minimal-lexical | 0.2.1 | MIT/Apache-2.0 |
| miniz_oxide | 0.9.1 | MIT OR Zlib OR Apache-2.0 |
| ml-dsa | 0.1.3 | Apache-2.0 OR MIT |
| ml-kem | 0.3.8 | Apache-2.0 OR MIT |
| module-lattice | 0.2.7 | Apache-2.0 OR MIT |
| nom | 7.1.3 | MIT |
| nu-ansi-term | 0.50.3 | MIT |
| num-bigint | 0.4.8 | MIT OR Apache-2.0 |
| num-integer | 0.1.47 | MIT OR Apache-2.0 |
| num-traits | 0.2.19 | MIT OR Apache-2.0 |
| object | 0.40.0 | Apache-2.0 OR MIT |
| once_cell | 1.21.4 | MIT OR Apache-2.0 |
| oorandom | 11.1.5 | MIT |
| opaque-debug | 0.3.1 | MIT OR Apache-2.0 |
| openmls | 0.9.2 | MIT |
| openmls_basic_credential | 0.6.0 | MIT |
| openmls_memory_storage | 0.6.0 | MIT |
| openmls_rust_crypto | 0.6.0 | MIT |
| openmls_serialization_helpers | 0.1.0 | MIT |
| openmls_test | 0.3.0 | MIT |
| openmls_traits | 0.6.0 | MIT |
| p256 | 0.13.2 | Apache-2.0 OR MIT |
| p384 | 0.13.1 | Apache-2.0 OR MIT |
| pastey | 0.2.3 | MIT OR Apache-2.0 |
| pem-rfc7468 | 0.7.0 | Apache-2.0 OR MIT |
| pin-project-lite | 0.2.19 | Apache-2.0 OR MIT |
| pkcs8 | 0.10.2 | Apache-2.0 OR MIT |
| pkcs8 | 0.11.0 | Apache-2.0 OR MIT |
| pkg-config | 0.3.34 | MIT OR Apache-2.0 |
| poly1305 | 0.8.0 | Apache-2.0 OR MIT |
| polyval | 0.6.2 | Apache-2.0 OR MIT |
| ppv-lite86 | 0.2.21 | MIT OR Apache-2.0 |
| prettyplease | 0.2.37 | MIT OR Apache-2.0 |
| primeorder | 0.13.6 | Apache-2.0 OR MIT |
| proc-macro-error-attr2 | 2.0.0 | MIT OR Apache-2.0 |
| proc-macro-error2 | 2.0.1 | MIT OR Apache-2.0 |
| proc-macro2 | 1.0.107 | MIT OR Apache-2.0 |
| quote | 1.0.47 | MIT OR Apache-2.0 |
| r-efi | 7.2.0 | MIT OR Apache-2.0 OR LGPL-2.1-or-later |
| rand | 0.10.5 | MIT OR Apache-2.0 |
| rand_chacha | 0.10.0 | MIT OR Apache-2.0 |
| rand_chacha | 0.3.1 | MIT OR Apache-2.0 |
| rand_core | 0.10.1 | MIT OR Apache-2.0 |
| rand_core | 0.6.4 | MIT OR Apache-2.0 |
| rayon | 1.12.0 | MIT OR Apache-2.0 |
| rayon-core | 1.13.0 | MIT OR Apache-2.0 |
| regex | 1.13.2 | MIT OR Apache-2.0 |
| regex-automata | 0.4.19 | MIT OR Apache-2.0 |
| regex-syntax | 0.8.12 | MIT OR Apache-2.0 |
| rfc6979 | 0.4.0 | Apache-2.0 OR MIT |
| rustc_version | 0.4.1 | MIT OR Apache-2.0 |
| rustc-demangle | 0.1.28 | MIT/Apache-2.0 |
| rustc-hash | 2.1.4 | Apache-2.0 OR MIT |
| rustversion | 1.0.23 | MIT OR Apache-2.0 |
| same-file | 1.0.6 | Unlicense/MIT |
| sec1 | 0.7.3 | Apache-2.0 OR MIT |
| semver | 1.0.28 | MIT OR Apache-2.0 |
| serde | 1.0.230 | MIT OR Apache-2.0 |
| serde_bytes | 0.11.19 | MIT OR Apache-2.0 |
| serde_core | 1.0.230 | MIT OR Apache-2.0 |
| serde_derive | 1.0.230 | MIT OR Apache-2.0 |
| serde_json | 1.0.157 | MIT OR Apache-2.0 |
| sha2 | 0.10.9 | MIT OR Apache-2.0 |
| sha2 | 0.11.3 | MIT OR Apache-2.0 |
| sha3 | 0.12.0 | MIT OR Apache-2.0 |
| shake | 0.1.0 | MIT OR Apache-2.0 |
| shlex | 1.3.0 | MIT OR Apache-2.0 |
| shlex | 2.0.1 | MIT OR Apache-2.0 |
| signature | 2.2.0 | Apache-2.0 OR MIT |
| signature | 3.0.0 | Apache-2.0 OR MIT |
| slab | 0.4.12 | MIT |
| spki | 0.7.3 | Apache-2.0 OR MIT |
| spki | 0.8.1 | Apache-2.0 OR MIT |
| sponge-cursor | 0.1.0 | MIT OR Apache-2.0 |
| subtle | 2.6.1 | BSD-3-Clause |
| syn | 2.0.119 | MIT OR Apache-2.0 |
| syn | 3.0.10 | MIT OR Apache-2.0 |
| thiserror | 2.0.21 | MIT OR Apache-2.0 |
| thiserror-impl | 2.0.21 | MIT OR Apache-2.0 |
| tls_codec | 0.5.0 | Apache-2.0 OR MIT |
| tls_codec_derive | 0.5.0 | Apache-2.0 OR MIT |
| tokio | 1.54.2 | MIT |
| typenum | 1.20.1 | MIT OR Apache-2.0 |
| unicode-ident | 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 |
| universal-hash | 0.5.1 | MIT OR Apache-2.0 |
| uuid | 1.29.3 | Apache-2.0 OR MIT |
| version_check | 0.9.5 | MIT/Apache-2.0 |
| walkdir | 2.5.1 | Unlicense/MIT |
| wasi | 0.11.1+wasi-snapshot-preview1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT |
| wasm-bindgen | 0.2.130 | MIT OR Apache-2.0 |
| wasm-bindgen-futures | 0.4.80 | MIT OR Apache-2.0 |
| wasm-bindgen-macro | 0.2.130 | MIT OR Apache-2.0 |
| wasm-bindgen-macro-support | 0.2.130 | MIT OR Apache-2.0 |
| wasm-bindgen-shared | 0.2.130 | MIT OR Apache-2.0 |
| wasm-bindgen-test | 0.3.80 | MIT OR Apache-2.0 |
| wasm-bindgen-test-macro | 0.3.80 | MIT OR Apache-2.0 |
| wasm-bindgen-test-shared | 0.2.130 | MIT OR Apache-2.0 |
| web-time | 1.1.0 | MIT OR Apache-2.0 |
| winapi-util | 0.1.11 | Unlicense OR MIT |
| windows-link | 0.2.1 | MIT OR Apache-2.0 |
| windows-sys | 0.61.2 | MIT OR Apache-2.0 |
| x-wing | 0.1.1 | Apache-2.0 OR MIT |
| x25519-dalek | 2.0.1 | BSD-3-Clause |
| x25519-dalek | 3.0.0 | BSD-3-Clause |
| zerocopy | 0.8.66 | BSD-2-Clause OR Apache-2.0 OR MIT |
| zerocopy-derive | 0.8.66 | BSD-2-Clause OR Apache-2.0 OR MIT |
| zeroize | 1.9.2 | Apache-2.0 OR MIT |
| zeroize_derive | 1.5.0 | Apache-2.0 OR MIT |
| zmij | 1.0.23 | MIT |

## Packages the app runs on (npm)

Every package the production dependencies of `package.json` reach, direct and transitive. 164 packages.

| Package | Version | License |
| --- | --- | --- |
| @babel/code-frame | 7.29.7 | MIT |
| @babel/compat-data | 7.29.7 | MIT |
| @babel/core | 7.29.7 | MIT |
| @babel/generator | 7.29.8 | MIT |
| @babel/helper-compilation-targets | 7.29.7 | MIT |
| @babel/helper-globals | 7.29.7 | MIT |
| @babel/helper-module-imports | 7.29.7 | MIT |
| @babel/helper-module-transforms | 7.29.7 | MIT |
| @babel/helper-string-parser | 7.29.7 | MIT |
| @babel/helper-validator-identifier | 7.29.7 | MIT |
| @babel/helper-validator-option | 7.29.7 | MIT |
| @babel/helpers | 7.29.10 | MIT |
| @babel/parser | 7.29.9 | MIT |
| @babel/template | 7.29.7 | MIT |
| @babel/traverse | 7.29.10 | MIT |
| @babel/types | 7.29.8 | MIT |
| @bufbuild/protobuf | 1.10.1 | (Apache-2.0 AND BSD-3-Clause) |
| @clerk/backend | 3.23.2 | MIT |
| @clerk/localizations | 4.23.0 | MIT |
| @clerk/nextjs | 7.9.14 | MIT |
| @clerk/react | 6.17.8 | MIT |
| @clerk/shared | 4.40.0 | MIT |
| @emnapi/runtime | 1.11.3 | MIT |
| @img/colour | 1.1.0 | MIT |
| @img/sharp-darwin-arm64 | 0.35.5 | Apache-2.0 |
| @img/sharp-darwin-x64 | 0.35.5 | Apache-2.0 |
| @img/sharp-freebsd-wasm32 | 0.35.5 | Apache-2.0 |
| @img/sharp-libvips-darwin-arm64 | 1.3.4 | LGPL-3.0-or-later |
| @img/sharp-libvips-darwin-x64 | 1.3.4 | LGPL-3.0-or-later |
| @img/sharp-libvips-linux-arm | 1.3.4 | LGPL-3.0-or-later |
| @img/sharp-libvips-linux-arm64 | 1.3.4 | LGPL-3.0-or-later |
| @img/sharp-libvips-linux-ppc64 | 1.3.4 | LGPL-3.0-or-later |
| @img/sharp-libvips-linux-riscv64 | 1.3.4 | LGPL-3.0-or-later |
| @img/sharp-libvips-linux-s390x | 1.3.4 | LGPL-3.0-or-later |
| @img/sharp-libvips-linux-x64 | 1.3.4 | LGPL-3.0-or-later |
| @img/sharp-libvips-linuxmusl-arm64 | 1.3.4 | LGPL-3.0-or-later |
| @img/sharp-libvips-linuxmusl-x64 | 1.3.4 | LGPL-3.0-or-later |
| @img/sharp-linux-arm | 0.35.5 | Apache-2.0 |
| @img/sharp-linux-arm64 | 0.35.5 | Apache-2.0 |
| @img/sharp-linux-ppc64 | 0.35.5 | Apache-2.0 |
| @img/sharp-linux-riscv64 | 0.35.5 | Apache-2.0 |
| @img/sharp-linux-s390x | 0.35.5 | Apache-2.0 |
| @img/sharp-linux-x64 | 0.35.5 | Apache-2.0 |
| @img/sharp-linuxmusl-arm64 | 0.35.5 | Apache-2.0 |
| @img/sharp-linuxmusl-x64 | 0.35.5 | Apache-2.0 |
| @img/sharp-wasm32 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later AND MIT |
| @img/sharp-webcontainers-wasm32 | 0.35.5 | Apache-2.0 |
| @img/sharp-win32-arm64 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later |
| @img/sharp-win32-ia32 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later |
| @img/sharp-win32-x64 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later |
| @jridgewell/gen-mapping | 0.3.13 | MIT |
| @jridgewell/remapping | 2.3.5 | MIT |
| @jridgewell/resolve-uri | 3.1.2 | MIT |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT |
| @jridgewell/trace-mapping | 0.3.31 | MIT |
| @konrad-dahl/clerk-kit | 0.11.0 (github:konrad-dahl/clerk-kit#v0.11.0) | none declared; the maintainer's own module |
| @livekit/mutex | 1.1.1 | Apache-2.0 |
| @livekit/protocol | 1.56.0 | Apache-2.0 |
| @next/env | 16.5.2 | MIT |
| @next/safe-image-optimization | 0.0.5 | MIT |
| @next/safe-image-optimization-darwin-arm64 | 0.0.5 | MIT |
| @next/safe-image-optimization-darwin-x64 | 0.0.5 | MIT |
| @next/safe-image-optimization-freebsd-wasm | 0.0.5 | MIT |
| @next/safe-image-optimization-linux-arm64-gnu | 0.0.5 | MIT |
| @next/safe-image-optimization-linux-arm64-musl | 0.0.5 | MIT |
| @next/safe-image-optimization-linux-riscv64-gnu | 0.0.5 | MIT |
| @next/safe-image-optimization-linux-x64-gnu | 0.0.5 | MIT |
| @next/safe-image-optimization-linux-x64-musl | 0.0.5 | MIT |
| @next/safe-image-optimization-webcontainers-wasm | 0.0.5 | MIT |
| @next/safe-image-optimization-win32-arm64-msvc | 0.0.5 | MIT |
| @next/safe-image-optimization-win32-x64-msvc | 0.0.5 | MIT |
| @next/swc-darwin-arm64 | 16.5.2 | MIT |
| @next/swc-darwin-x64 | 16.5.2 | MIT |
| @next/swc-linux-arm64-gnu | 16.5.2 | MIT |
| @next/swc-linux-arm64-musl | 16.5.2 | MIT |
| @next/swc-linux-x64-gnu | 16.5.2 | MIT |
| @next/swc-linux-x64-musl | 16.5.2 | MIT |
| @next/swc-win32-arm64-msvc | 16.5.2 | MIT |
| @next/swc-win32-x64-msvc | 16.5.2 | MIT |
| @parcel/watcher | 2.6.0 | MIT |
| @parcel/watcher-android-arm64 | 2.6.0 | MIT |
| @parcel/watcher-darwin-arm64 | 2.6.0 | MIT |
| @parcel/watcher-darwin-x64 | 2.6.0 | MIT |
| @parcel/watcher-freebsd-x64 | 2.6.0 | MIT |
| @parcel/watcher-linux-arm-glibc | 2.6.0 | MIT |
| @parcel/watcher-linux-arm-musl | 2.6.0 | MIT |
| @parcel/watcher-linux-arm64-glibc | 2.6.0 | MIT |
| @parcel/watcher-linux-arm64-musl | 2.6.0 | MIT |
| @parcel/watcher-linux-x64-glibc | 2.6.0 | MIT |
| @parcel/watcher-linux-x64-musl | 2.6.0 | MIT |
| @parcel/watcher-win32-arm64 | 2.6.0 | MIT |
| @parcel/watcher-win32-x64 | 2.6.0 | MIT |
| @prisma/client | 5.22.0 | Apache-2.0 |
| @prisma/debug | 5.22.0 | Apache-2.0 |
| @prisma/engines | 5.22.0 | Apache-2.0 |
| @prisma/engines-version | 5.22.0-44.605197351a3c8bdd595af2d2a9bc3025bca48ea2 | Apache-2.0 |
| @prisma/fetch-engine | 5.22.0 | Apache-2.0 |
| @prisma/get-platform | 5.22.0 | Apache-2.0 |
| @stablelib/base64 | 1.0.1 | MIT |
| @swc/helpers | 0.5.24 | Apache-2.0 |
| @tanstack/query-core | 5.104.2 | MIT |
| @types/dom-mediacapture-record | 1.0.22 | MIT |
| @types/node | 20.19.43 | MIT |
| @types/sdp-transform | 2.15.0 | MIT |
| baseline-browser-mapping | 2.11.28 | Apache-2.0 |
| browserslist | 4.29.3 | MIT |
| caniuse-lite | 1.0.30001816 | CC-BY-4.0 |
| chokidar | 5.0.0 | MIT |
| client-only | 0.0.1 | MIT |
| convert-source-map | 2.0.0 | MIT |
| debug | 4.4.3 | MIT |
| dequal | 2.0.3 | MIT |
| detect-libc | 2.1.2 | Apache-2.0 |
| electron-to-chromium | 1.5.453 | ISC |
| escalade | 3.2.0 | MIT |
| events | 3.3.0 | MIT |
| fast-sha256 | 1.3.0 | Unlicense |
| fsevents | 2.3.3 | MIT |
| gensync | 1.0.0-beta.2 | MIT |
| glob-to-regexp | 0.4.1 | BSD-2-Clause |
| immutable | 5.1.9 | MIT |
| is-extglob | 2.1.1 | MIT |
| is-glob | 4.0.3 | MIT |
| jose | 6.3.1 | MIT |
| js-cookie | 3.0.8 | MIT |
| js-tokens | 4.0.0 | MIT |
| jsesc | 3.1.0 | MIT |
| json5 | 2.2.3 | MIT |
| livekit-client | 2.26.3 | Apache-2.0 |
| loglevel | 1.9.2 | MIT |
| lru-cache | 5.1.1 | ISC |
| machina | 7.0.1 | MIT |
| ms | 2.1.3 | MIT |
| nanoid | 3.3.20 | MIT |
| nanoid | 5.1.16 | MIT |
| next | 16.5.2 | MIT |
| node-addon-api | 7.1.1 | MIT |
| node-releases | 2.0.58 | MIT |
| picocolors | 1.1.1 | ISC |
| picomatch | 4.0.7 | MIT |
| postcss | 8.5.23 | MIT |
| prisma | 5.22.0 | Apache-2.0 |
| react | 19.2.3 | MIT |
| react-dom | 19.2.3 | MIT |
| readdirp | 5.1.1 | MIT |
| rxjs | 7.8.2 | Apache-2.0 |
| sass | 1.105.1 | MIT |
| scheduler | 0.27.0 | MIT |
| sdp | 3.2.3 | MIT |
| sdp-transform | 2.15.0 | MIT |
| semver | 6.3.2 | ISC |
| semver | 7.8.6 | ISC |
| server-only | 0.0.1 | MIT |
| sharp | 0.35.5 | Apache-2.0 |
| source-map-js | 1.2.2 | BSD-3-Clause |
| standardwebhooks | 1.1.1 | MIT |
| styled-jsx | 5.1.6 | MIT |
| tslib | 2.8.1 | 0BSD |
| typed-emitter | 2.1.0 | MIT |
| undici-types | 6.21.0 | MIT |
| update-browserslist-db | 1.3.4 | MIT |
| webrtc-adapter | 9.0.6 | BSD-3-Clause |
| yallist | 3.1.1 | ISC |
| zod | 4.6.7 | MIT |

## Packages used only to build, lint and test (npm)

Development tooling reached only through `devDependencies`. It is not shipped to users. 441 packages.

| Package | Version | License |
| --- | --- | --- |
| @acemir/cssom | 0.9.32 | MIT |
| @asamuzakjp/css-color | 5.1.11 | MIT |
| @asamuzakjp/dom-selector | 6.8.1 | MIT |
| @asamuzakjp/generational-cache | 1.0.1 | MIT |
| @asamuzakjp/nwsapi | 2.3.9 | MIT |
| @babel/helper-plugin-utils | 7.29.7 | MIT |
| @babel/plugin-transform-react-jsx-self | 7.29.7 | MIT |
| @babel/plugin-transform-react-jsx-source | 7.29.7 | MIT |
| @bramus/specificity | 2.4.3 | MIT |
| @csstools/color-helpers | 6.1.2 | MIT-0 |
| @csstools/css-calc | 3.4.3 | MIT |
| @csstools/css-color-parser | 4.2.6 | MIT |
| @csstools/css-parser-algorithms | 4.0.2 | MIT |
| @csstools/css-syntax-patches-for-csstree | 1.1.15 | MIT-0 |
| @csstools/css-tokenizer | 4.0.2 | MIT |
| @emnapi/core | 1.10.0 | MIT |
| @emnapi/runtime | 1.10.0 | MIT |
| @emnapi/wasi-threads | 1.2.1 | MIT |
| @esbuild/aix-ppc64 | 0.28.2 | MIT |
| @esbuild/android-arm | 0.28.2 | MIT |
| @esbuild/android-arm64 | 0.28.2 | MIT |
| @esbuild/android-x64 | 0.28.2 | MIT |
| @esbuild/darwin-arm64 | 0.28.2 | MIT |
| @esbuild/darwin-x64 | 0.28.2 | MIT |
| @esbuild/freebsd-arm64 | 0.28.2 | MIT |
| @esbuild/freebsd-x64 | 0.28.2 | MIT |
| @esbuild/linux-arm | 0.28.2 | MIT |
| @esbuild/linux-arm64 | 0.28.2 | MIT |
| @esbuild/linux-ia32 | 0.28.2 | MIT |
| @esbuild/linux-loong64 | 0.28.2 | MIT |
| @esbuild/linux-mips64el | 0.28.2 | MIT |
| @esbuild/linux-ppc64 | 0.28.2 | MIT |
| @esbuild/linux-riscv64 | 0.28.2 | MIT |
| @esbuild/linux-s390x | 0.28.2 | MIT |
| @esbuild/linux-x64 | 0.28.2 | MIT |
| @esbuild/netbsd-arm64 | 0.28.2 | MIT |
| @esbuild/netbsd-x64 | 0.28.2 | MIT |
| @esbuild/openbsd-arm64 | 0.28.2 | MIT |
| @esbuild/openbsd-x64 | 0.28.2 | MIT |
| @esbuild/openharmony-arm64 | 0.28.2 | MIT |
| @esbuild/sunos-x64 | 0.28.2 | MIT |
| @esbuild/win32-arm64 | 0.28.2 | MIT |
| @esbuild/win32-ia32 | 0.28.2 | MIT |
| @esbuild/win32-x64 | 0.28.2 | MIT |
| @eslint-community/eslint-utils | 4.10.1 | MIT |
| @eslint-community/regexpp | 4.12.2 | MIT |
| @eslint/config-array | 0.21.2 | Apache-2.0 |
| @eslint/config-helpers | 0.4.2 | Apache-2.0 |
| @eslint/core | 0.17.0 | Apache-2.0 |
| @eslint/eslintrc | 3.3.7 | MIT |
| @eslint/js | 9.39.5 | MIT |
| @eslint/object-schema | 2.1.7 | Apache-2.0 |
| @eslint/plugin-kit | 0.4.1 | Apache-2.0 |
| @exodus/bytes | 1.16.0 | MIT |
| @humanfs/core | 0.19.2 | Apache-2.0 |
| @humanfs/node | 0.16.8 | Apache-2.0 |
| @humanfs/types | 0.15.0 | Apache-2.0 |
| @humanwhocodes/module-importer | 1.0.1 | Apache-2.0 |
| @humanwhocodes/retry | 0.4.3 | Apache-2.0 |
| @isaacs/nonrecursive-glob-match | 1.1.0 | BlueOak-1.0.0 |
| @napi-rs/lzma-linux-x64-gnu | 1.5.1 | MIT |
| @napi-rs/wasm-runtime | 1.2.5 | MIT |
| @next/eslint-plugin-next | 16.1.6 | MIT |
| @nodelib/fs.scandir | 2.1.5 | MIT |
| @nodelib/fs.stat | 2.0.5 | MIT |
| @nodelib/fs.walk | 1.2.8 | MIT |
| @nolyfill/is-core-module | 1.0.39 | MIT |
| @polka/url | 1.0.0-next.29 | MIT |
| @rolldown/pluginutils | 1.0.0-rc.3 | MIT |
| @rollup/rollup-android-arm-eabi | 4.64.6 | MIT |
| @rollup/rollup-android-arm64 | 4.64.6 | MIT |
| @rollup/rollup-darwin-arm64 | 4.64.6 | MIT |
| @rollup/rollup-darwin-x64 | 4.64.6 | MIT |
| @rollup/rollup-freebsd-arm64 | 4.64.6 | MIT |
| @rollup/rollup-freebsd-x64 | 4.64.6 | MIT |
| @rollup/rollup-linux-arm-gnueabihf | 4.64.6 | MIT |
| @rollup/rollup-linux-arm-musleabihf | 4.64.6 | MIT |
| @rollup/rollup-linux-arm64-gnu | 4.64.6 | MIT |
| @rollup/rollup-linux-arm64-musl | 4.64.6 | MIT |
| @rollup/rollup-linux-loong64-gnu | 4.64.6 | MIT |
| @rollup/rollup-linux-loong64-musl | 4.64.6 | MIT |
| @rollup/rollup-linux-ppc64-gnu | 4.64.6 | MIT |
| @rollup/rollup-linux-ppc64-musl | 4.64.6 | MIT |
| @rollup/rollup-linux-riscv64-gnu | 4.64.6 | MIT |
| @rollup/rollup-linux-riscv64-musl | 4.64.6 | MIT |
| @rollup/rollup-linux-s390x-gnu | 4.64.6 | MIT |
| @rollup/rollup-linux-x64-gnu | 4.64.6 | MIT |
| @rollup/rollup-linux-x64-musl | 4.64.6 | MIT |
| @rollup/rollup-openbsd-x64 | 4.64.6 | MIT |
| @rollup/rollup-openharmony-arm64 | 4.64.6 | MIT |
| @rollup/rollup-win32-arm64-msvc | 4.64.6 | MIT |
| @rollup/rollup-win32-ia32-msvc | 4.64.6 | MIT |
| @rollup/rollup-win32-x64-gnu | 4.64.6 | MIT |
| @rollup/rollup-win32-x64-msvc | 4.64.6 | MIT |
| @rtsao/scc | 1.1.0 | MIT |
| @standard-schema/spec | 1.1.0 | MIT |
| @tybys/wasm-util | 0.10.4 | MIT |
| @types/babel__core | 7.20.5 | MIT |
| @types/babel__generator | 7.27.0 | MIT |
| @types/babel__template | 7.4.4 | MIT |
| @types/babel__traverse | 7.28.0 | MIT |
| @types/chai | 5.2.3 | MIT |
| @types/deep-eql | 4.0.2 | MIT |
| @types/estree | 1.0.9 | MIT |
| @types/json-schema | 7.0.15 | MIT |
| @types/json5 | 0.0.29 | MIT |
| @types/react | 19.3.0 | MIT |
| @types/react-dom | 19.3.0 | MIT |
| @typescript-eslint/eslint-plugin | 8.71.2 | MIT |
| @typescript-eslint/parser | 8.71.2 | MIT |
| @typescript-eslint/project-service | 8.71.2 | MIT |
| @typescript-eslint/scope-manager | 8.71.2 | MIT |
| @typescript-eslint/tsconfig-utils | 8.71.2 | MIT |
| @typescript-eslint/type-utils | 8.71.2 | MIT |
| @typescript-eslint/types | 8.71.2 | MIT |
| @typescript-eslint/typescript-estree | 8.71.2 | MIT |
| @typescript-eslint/utils | 8.71.2 | MIT |
| @typescript-eslint/visitor-keys | 8.71.2 | MIT |
| @unrs/resolver-binding-android-arm-eabi | 1.12.2 | MIT |
| @unrs/resolver-binding-android-arm64 | 1.12.2 | MIT |
| @unrs/resolver-binding-darwin-arm64 | 1.12.2 | MIT |
| @unrs/resolver-binding-darwin-x64 | 1.12.2 | MIT |
| @unrs/resolver-binding-freebsd-x64 | 1.12.2 | MIT |
| @unrs/resolver-binding-linux-arm-gnueabihf | 1.12.2 | MIT |
| @unrs/resolver-binding-linux-arm-musleabihf | 1.12.2 | MIT |
| @unrs/resolver-binding-linux-arm64-gnu | 1.12.2 | MIT |
| @unrs/resolver-binding-linux-arm64-musl | 1.12.2 | MIT |
| @unrs/resolver-binding-linux-loong64-gnu | 1.12.2 | MIT |
| @unrs/resolver-binding-linux-loong64-musl | 1.12.2 | MIT |
| @unrs/resolver-binding-linux-ppc64-gnu | 1.12.2 | MIT |
| @unrs/resolver-binding-linux-riscv64-gnu | 1.12.2 | MIT |
| @unrs/resolver-binding-linux-riscv64-musl | 1.12.2 | MIT |
| @unrs/resolver-binding-linux-s390x-gnu | 1.12.2 | MIT |
| @unrs/resolver-binding-linux-x64-gnu | 1.12.2 | MIT |
| @unrs/resolver-binding-linux-x64-musl | 1.12.2 | MIT |
| @unrs/resolver-binding-openharmony-arm64 | 1.12.2 | MIT |
| @unrs/resolver-binding-wasm32-wasi | 1.12.2 | MIT |
| @unrs/resolver-binding-win32-arm64-msvc | 1.12.2 | MIT |
| @unrs/resolver-binding-win32-ia32-msvc | 1.12.2 | MIT |
| @unrs/resolver-binding-win32-x64-msvc | 1.12.2 | MIT |
| @vitejs/plugin-react | 5.2.0 | MIT |
| @vitest/expect | 4.1.12 | MIT |
| @vitest/mocker | 4.1.12 | MIT |
| @vitest/pretty-format | 4.1.12 | MIT |
| @vitest/runner | 4.1.12 | MIT |
| @vitest/snapshot | 4.1.12 | MIT |
| @vitest/spy | 4.1.12 | MIT |
| @vitest/ui | 4.1.12 | MIT |
| @vitest/utils | 4.1.12 | MIT |
| acorn | 8.19.0 | MIT |
| acorn-jsx | 5.3.2 | MIT |
| agent-base | 7.1.4 | MIT |
| ajv | 6.15.0 | MIT |
| ansi-styles | 4.3.0 | MIT |
| argparse | 2.0.1 | Python-2.0 |
| aria-query | 5.3.2 | Apache-2.0 |
| array-buffer-byte-length | 1.0.2 | MIT |
| array-includes | 3.2.0 | MIT |
| array.prototype.findlast | 1.2.5 | MIT |
| array.prototype.findlastindex | 1.2.6 | MIT |
| array.prototype.flat | 1.3.3 | MIT |
| array.prototype.flatmap | 1.3.3 | MIT |
| array.prototype.tosorted | 1.1.4 | MIT |
| arraybuffer.prototype.slice | 1.0.4 | MIT |
| assertion-error | 2.0.1 | MIT |
| ast-types-flow | 0.0.8 | MIT |
| async-function | 1.0.0 | MIT |
| available-typed-arrays | 1.0.7 | MIT |
| axe-core | 4.14.0 | MPL-2.0 |
| axobject-query | 4.1.0 | Apache-2.0 |
| balanced-match | 1.0.2 | MIT |
| balanced-match | 4.0.4 | MIT |
| bidi-js | 1.1.0 | MIT |
| brace-expansion | 1.1.21 | MIT |
| brace-expansion | 5.0.12 | MIT |
| braces | 3.0.3 | MIT |
| call-bind | 1.0.9 | MIT |
| call-bind-apply-helpers | 1.0.2 | MIT |
| call-bound | 1.0.4 | MIT |
| callsites | 3.1.0 | MIT |
| chai | 6.3.0 | MIT |
| chalk | 4.1.2 | MIT |
| color-convert | 2.0.1 | MIT |
| color-name | 1.1.4 | MIT |
| concat-map | 0.0.1 | MIT |
| cross-spawn | 7.1.2 | MIT |
| css-tree | 3.2.1 | MIT |
| cssstyle | 6.2.0 | MIT |
| csstype | 3.2.3 | MIT |
| damerau-levenshtein | 1.0.8 | BSD-2-Clause |
| data-urls | 7.0.0 | MIT |
| data-view-buffer | 1.0.2 | MIT |
| data-view-byte-length | 1.0.2 | MIT |
| data-view-byte-offset | 1.0.1 | MIT |
| debug | 3.2.7 | MIT |
| decimal.js | 10.6.0 | MIT |
| deep-is | 0.1.4 | MIT |
| define-data-property | 1.1.4 | MIT |
| define-properties | 1.2.1 | MIT |
| doctrine | 2.1.0 | Apache-2.0 |
| dunder-proto | 1.0.1 | MIT |
| emoji-regex | 9.2.2 | MIT |
| entities | 8.1.0 | BSD-2-Clause |
| es-abstract | 1.24.2 | MIT |
| es-abstract-get | 1.0.0 | MIT |
| es-define-property | 1.0.1 | MIT |
| es-errors | 1.3.0 | MIT |
| es-iterator-helpers | 1.4.0 | MIT |
| es-module-lexer | 2.3.2 | MIT |
| es-object-atoms | 1.1.2 | MIT |
| es-set-tostringtag | 2.1.0 | MIT |
| es-shim-unscopables | 1.1.0 | MIT |
| es-to-primitive | 1.3.4 | MIT |
| esbuild | 0.28.2 | MIT |
| escape-string-regexp | 4.0.0 | MIT |
| eslint | 9.39.5 | MIT |
| eslint-config-next | 16.1.6 | MIT |
| eslint-import-resolver-node | 0.3.10 | MIT |
| eslint-import-resolver-typescript | 3.10.1 | ISC |
| eslint-module-utils | 2.14.0 | MIT |
| eslint-plugin-import | 2.32.0 | MIT |
| eslint-plugin-jsx-a11y | 6.10.2 | MIT |
| eslint-plugin-react | 7.37.5 | MIT |
| eslint-plugin-react-hooks | 7.1.1 | MIT |
| eslint-scope | 8.4.0 | BSD-2-Clause |
| eslint-visitor-keys | 3.4.3 | Apache-2.0 |
| eslint-visitor-keys | 4.2.1 | Apache-2.0 |
| eslint-visitor-keys | 5.0.1 | Apache-2.0 |
| espree | 10.4.0 | BSD-2-Clause |
| esquery | 1.7.0 | BSD-3-Clause |
| esrecurse | 4.3.0 | BSD-2-Clause |
| estraverse | 5.3.0 | BSD-2-Clause |
| estree-walker | 3.0.3 | MIT |
| esutils | 2.0.3 | BSD-2-Clause |
| expect-type | 1.4.0 | Apache-2.0 |
| fast-deep-equal | 3.1.3 | MIT |
| fast-glob | 3.3.1 | MIT |
| fast-json-stable-stringify | 2.1.0 | MIT |
| fast-levenshtein | 2.0.6 | MIT |
| fastq | 1.20.3 | ISC |
| fdir | 6.5.0 | MIT |
| fflate | 0.8.3 | MIT |
| file-entry-cache | 8.0.0 | MIT |
| fill-range | 7.1.1 | MIT |
| find-up | 5.0.0 | MIT |
| flat-cache | 4.0.1 | MIT |
| flatted | 3.4.4 | ISC |
| for-each | 0.3.5 | MIT |
| function-bind | 1.1.2 | MIT |
| function.prototype.name | 1.2.0 | MIT |
| functions-have-names | 1.2.3 | MIT |
| generator-function | 2.0.1 | MIT |
| get-intrinsic | 1.3.0 | MIT |
| get-proto | 1.0.1 | MIT |
| get-symbol-description | 1.1.0 | MIT |
| get-tsconfig | 4.14.3 | MIT |
| glob-parent | 5.1.2 | ISC |
| glob-parent | 6.0.2 | ISC |
| globals | 14.0.0 | MIT |
| globals | 16.4.0 | MIT |
| globalthis | 1.0.4 | MIT |
| gopd | 1.2.0 | MIT |
| has-bigints | 1.1.0 | MIT |
| has-flag | 4.0.0 | MIT |
| has-property-descriptors | 1.0.2 | MIT |
| has-proto | 1.2.0 | MIT |
| has-symbols | 1.1.0 | MIT |
| has-tostringtag | 1.0.2 | MIT |
| hasown | 2.0.4 | MIT |
| hermes-estree | 0.25.1 | MIT |
| hermes-parser | 0.25.1 | MIT |
| html-encoding-sniffer | 6.0.0 | MIT |
| http-proxy-agent | 7.0.2 | MIT |
| https-proxy-agent | 7.0.6 | MIT |
| ignore | 5.3.2 | MIT |
| ignore | 7.0.12 | MIT |
| import-fresh | 3.3.1 | MIT |
| imurmurhash | 0.1.4 | MIT |
| internal-slot | 1.1.0 | MIT |
| is-array-buffer | 3.0.5 | MIT |
| is-async-function | 2.1.1 | MIT |
| is-bigint | 1.1.0 | MIT |
| is-boolean-object | 1.2.2 | MIT |
| is-bun-module | 2.0.0 | MIT |
| is-callable | 1.2.7 | MIT |
| is-core-module | 2.17.0 | MIT |
| is-data-view | 1.0.2 | MIT |
| is-date-object | 1.1.0 | MIT |
| is-document.all | 1.0.0 | MIT |
| is-finalizationregistry | 1.1.1 | MIT |
| is-generator-function | 1.1.2 | MIT |
| is-map | 2.0.3 | MIT |
| is-negative-zero | 2.0.3 | MIT |
| is-number | 7.0.0 | MIT |
| is-number-object | 1.1.1 | MIT |
| is-potential-custom-element-name | 1.0.1 | MIT |
| is-regex | 1.2.1 | MIT |
| is-set | 2.0.3 | MIT |
| is-shared-array-buffer | 1.0.4 | MIT |
| is-string | 1.1.1 | MIT |
| is-symbol | 1.1.1 | MIT |
| is-typed-array | 1.1.15 | MIT |
| is-weakmap | 2.0.2 | MIT |
| is-weakref | 1.1.1 | MIT |
| is-weakset | 2.0.4 | MIT |
| isarray | 2.0.5 | MIT |
| isexe | 2.0.0 | ISC |
| iterator.prototype | 1.1.5 | MIT |
| js-yaml | 4.3.2 | MIT |
| jsdom | 28.1.0 | MIT |
| json-buffer | 3.0.1 | MIT |
| json-schema-traverse | 0.4.1 | MIT |
| json-stable-stringify-without-jsonify | 1.0.1 | MIT |
| json5 | 1.0.2 | MIT |
| jsx-ast-utils | 3.3.5 | MIT |
| keyv | 4.5.4 | MIT |
| language-subtag-registry | 0.3.23 | CC0-1.0 |
| language-tags | 1.0.9 | MIT |
| levn | 0.4.1 | MIT |
| locate-path | 6.0.0 | MIT |
| lodash.merge | 4.6.2 | MIT |
| loose-envify | 1.4.0 | MIT |
| lru-cache | 11.5.3 | BlueOak-1.0.0 |
| magic-string | 0.30.21 | MIT |
| math-intrinsics | 1.1.0 | MIT |
| mdn-data | 2.27.1 | CC0-1.0 |
| merge2 | 1.4.1 | MIT |
| micromatch | 4.0.8 | MIT |
| minimatch | 11.0.13 | BlueOak-1.0.0 |
| minimatch | 3.1.5 | ISC |
| minimist | 1.2.8 | MIT |
| mrmime | 2.0.1 | MIT |
| napi-postinstall | 0.3.4 | MIT |
| natural-compare | 1.4.0 | MIT |
| node-exports-info | 1.6.2 | MIT |
| object-assign | 4.1.1 | MIT |
| object-inspect | 1.13.4 | MIT |
| object-keys | 1.1.1 | MIT |
| object.assign | 4.1.7 | MIT |
| object.entries | 1.1.9 | MIT |
| object.fromentries | 2.0.8 | MIT |
| object.groupby | 1.0.3 | MIT |
| object.values | 1.2.1 | MIT |
| obug | 2.2.1 | MIT |
| optionator | 0.9.4 | MIT |
| own-keys | 1.0.2 | MIT |
| p-limit | 3.1.0 | MIT |
| p-locate | 5.0.0 | MIT |
| parent-module | 1.0.1 | MIT |
| parse5 | 8.0.1 | MIT |
| path-exists | 4.0.0 | MIT |
| path-key | 3.1.1 | MIT |
| path-parse | 1.0.7 | MIT |
| pathe | 2.0.3 | MIT |
| possible-typed-array-names | 1.1.0 | MIT |
| postcss | 8.5.30 | MIT |
| prelude-ls | 1.2.1 | MIT |
| prop-types | 15.8.1 | MIT |
| punycode | 2.3.1 | MIT |
| queue-microtask | 1.2.3 | MIT |
| react-is | 16.13.1 | MIT |
| react-refresh | 0.18.0 | MIT |
| reflect.getprototypeof | 1.0.10 | MIT |
| regexp.prototype.flags | 1.5.4 | MIT |
| require-from-string | 2.0.2 | MIT |
| resolve | 2.0.0-next.7 | MIT |
| resolve-from | 4.0.0 | MIT |
| resolve-pkg-maps | 1.0.0 | MIT |
| reusify | 1.1.0 | MIT |
| rollup | 4.64.6 | MIT |
| run-parallel | 1.2.0 | MIT |
| safe-array-concat | 1.1.4 | MIT |
| safe-push-apply | 1.0.0 | MIT |
| safe-regex-test | 1.1.0 | MIT |
| saxes | 6.0.0 | ISC |
| set-function-length | 1.2.2 | MIT |
| set-function-name | 2.0.2 | MIT |
| set-proto | 1.0.0 | MIT |
| shebang-command | 2.0.0 | MIT |
| shebang-regex | 3.0.0 | MIT |
| side-channel | 1.1.1 | MIT |
| side-channel-list | 1.0.1 | MIT |
| side-channel-map | 1.0.1 | MIT |
| side-channel-weakmap | 1.0.2 | MIT |
| siginfo | 2.0.0 | ISC |
| sirv | 3.0.2 | MIT |
| stable-hash | 0.0.5 | MIT |
| stackback | 0.0.2 | MIT |
| std-env | 4.3.0 | MIT |
| stop-iteration-iterator | 1.1.0 | MIT |
| string.prototype.includes | 2.0.1 | MIT |
| string.prototype.matchall | 4.1.0 | MIT |
| string.prototype.repeat | 1.0.0 | MIT |
| string.prototype.trim | 1.2.11 | MIT |
| string.prototype.trimend | 1.0.10 | MIT |
| string.prototype.trimstart | 1.0.8 | MIT |
| strip-bom | 3.0.0 | MIT |
| strip-json-comments | 3.1.1 | MIT |
| supports-color | 7.2.0 | MIT |
| supports-preserve-symlinks-flag | 1.0.0 | MIT |
| symbol-tree | 3.2.4 | MIT |
| tinybench | 2.9.0 | MIT |
| tinyexec | 1.3.1 | MIT |
| tinyglobby | 0.2.17 | MIT |
| tinyrainbow | 3.2.0 | MIT |
| tldts | 7.4.18 | MIT |
| tldts-core | 7.4.18 | MIT |
| to-regex-range | 5.0.1 | MIT |
| totalist | 3.0.1 | MIT |
| tough-cookie | 6.0.2 | BSD-3-Clause |
| tr46 | 6.0.0 | MIT |
| ts-api-utils | 2.5.0 | MIT |
| tsconfig-paths | 3.15.0 | MIT |
| type-check | 0.4.0 | MIT |
| typed-array-buffer | 1.0.3 | MIT |
| typed-array-byte-length | 1.0.3 | MIT |
| typed-array-byte-offset | 1.0.5 | MIT |
| typed-array-length | 1.0.8 | MIT |
| typescript | 5.9.3 | Apache-2.0 |
| typescript-eslint | 8.71.2 | MIT |
| unbox-primitive | 1.1.0 | MIT |
| undici | 7.30.5 | MIT |
| unrs-resolver | 1.12.2 | MIT |
| uri-js | 4.4.1 | BSD-2-Clause |
| vite | 7.3.7 | MIT |
| vitest | 4.1.12 | MIT |
| w3c-xmlserializer | 5.0.0 | MIT |
| webidl-conversions | 8.0.1 | BSD-2-Clause |
| whatwg-mimetype | 5.0.0 | MIT |
| whatwg-url | 16.0.1 | MIT |
| which | 2.0.2 | ISC |
| which-boxed-primitive | 1.1.1 | MIT |
| which-builtin-type | 1.2.1 | MIT |
| which-collection | 1.0.2 | MIT |
| which-typed-array | 1.1.24 | MIT |
| why-is-node-running | 2.3.0 | MIT |
| word-wrap | 1.2.5 | MIT |
| xml-name-validator | 5.0.0 | Apache-2.0 |
| xmlchars | 2.2.0 | MIT |
| yocto-queue | 0.1.0 | MIT |
| zod-validation-error | 4.0.2 | MIT |
