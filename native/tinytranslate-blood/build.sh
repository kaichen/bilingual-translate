#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# 用法：./build.sh
set -eu
cd "$(dirname "$0")"

export PATH="$HOME/.blood/bin:$PATH"
if [ -z "${BLOOD_LLVM_DLL:-}" ] && [ -f /opt/homebrew/Cellar/llvm@20/20.1.8/lib/libLLVM.dylib ]; then
    export BLOOD_LLVM_DLL=/opt/homebrew/Cellar/llvm@20/20.1.8/lib/libLLVM.dylib
    export BLOOD_LLVM_BIN=/opt/homebrew/Cellar/llvm@20/20.1.8/bin
fi
if [ -z "${BLOOD_WASM_LD:-}" ]; then
    for cand in /opt/homebrew/Cellar/lld@20/*/bin/wasm-ld /opt/homebrew/opt/llvm/bin/wasm-ld "$(command -v wasm-ld 2>/dev/null || true)"; do
        if [ -n "$cand" ] && [ -x "$cand" ]; then
            export BLOOD_WASM_LD="$cand"
            break
        fi
    done
fi

mkdir -p target

echo "=== Building Blood WASM SIMD128 (O3) ==="
blood build tinytranslate.root --target wasm32-unknown-unknown --emit cdylib -o target/tinytranslate-blood.wasm

echo "=== Building Blood WASM SIMD128 (--opt z) ==="
blood build tinytranslate.root --opt z --target wasm32-unknown-unknown --emit cdylib -o target/tinytranslate-blood-optz.wasm

echo "=== Building Blood WASM Scalar (-mno-simd128) ==="
BLOOD_CPU=-mno-simd128 blood build tinytranslate.root --target wasm32-unknown-unknown --emit cdylib -o target/tinytranslate-blood-scalar.wasm

echo "=== Building Blood Native (macOS arm64) ==="
blood build tinytranslate.main -o target/tinytranslate-blood-bench || true

ls -lh target/*.wasm target/tinytranslate-blood-bench 2>/dev/null || true
