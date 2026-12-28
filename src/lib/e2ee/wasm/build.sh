#!/bin/sh
# Builds the module the browser loads (pkg/) and the build that runs the RFC 9420 test vectors (vectors-pkg/).
# Needs: a Rust toolchain with the wasm32-unknown-unknown target, and wasm-bindgen-cli 0.2.130 (the version Cargo.lock
# pins). The built files are committed, so nobody needs this to run the app or the tests.
#   Linux:  cargo install wasm-bindgen-cli --version 0.2.130 --locked
set -eu
here=$(cd "$(dirname "$0")" && pwd)
cd "$here"
target=${CARGO_TARGET_DIR:-"$here/target"}

# No path of the building machine goes into the module, so two machines with the same toolchain write the same bytes.
# This variable replaces the rustflags of .cargo/config.toml, so the getrandom backend is named here too.
sep=$(printf '\037')
CARGO_ENCODED_RUSTFLAGS="--cfg${sep}getrandom_backend=\"wasm_js\"${sep}--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo${sep}--remap-path-prefix=$here=/mls"
export CARGO_ENCODED_RUSTFLAGS

cargo build --release --locked --target wasm32-unknown-unknown
rm -rf pkg
wasm-bindgen --target web --out-dir pkg --out-name mls "$target/wasm32-unknown-unknown/release/thecord_mls.wasm"

CARGO_TARGET_DIR="$target-vectors" cargo build --release --locked --target wasm32-unknown-unknown --features vectors
rm -rf vectors-pkg
wasm-bindgen --target web --out-dir vectors-pkg --out-name vectors "$target-vectors/wasm32-unknown-unknown/release/thecord_mls.wasm"
rm -f vectors-pkg/*.d.ts vectors-pkg/vectors_bg.wasm.d.ts
ls -l pkg vectors-pkg
