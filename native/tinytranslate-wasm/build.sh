#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# 用法：./build.sh /path/to/tinytranslate（含指定提交的本地 git 仓库）
set -eu
upstream=$(cd "${1:?请传入 tinytranslate 源码目录}" && pwd)
cd "$(dirname "$0")"
rev=7a5531ca12c0712394664dd7dc9f94d888c9a6c5
mkdir -p target/core
git -C "$upstream" archive "$rev" Cargo.toml src LICENSE >target/core.tar
tar -xf target/core.tar -C target/core
patch -d target/core -p1 < kernels.patch
patch -d target/core -p1 < lib.patch
cp bt_simd.rs target/core/src/

build() {
    RUSTFLAGS="-C target-feature=$1" cargo build --locked --release --target wasm32-unknown-unknown
    out="target/$2.wasm"
    cp target/wasm32-unknown-unknown/release/bt_wasm.wasm "$out"
    if command -v wasm-opt >/dev/null 2>&1; then
        # 仅做无损结构与死代码消除，不做 -O3 SIMD 重排，确保不损失任何 V8 推理吞吐。
        tmp="${out}.opt"
        wasm-opt $3 \
            --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext \
            --enable-mutable-globals --enable-multivalue --enable-reference-types \
            --strip-debug --strip-producers --strip-target-features \
            --remove-unused-module-elements --remove-unused-types --remove-unused-names \
            --duplicate-function-elimination --merge-similar-functions \
            --simplify-globals-optimizing --vacuum --dce \
            "$out" -o "$tmp"
        mv "$tmp" "$out"
    fi
}
build +simd128,+relaxed-simd tinytranslate-relaxed "--enable-simd --enable-relaxed-simd"
build +simd128,-relaxed-simd tinytranslate "--enable-simd"
build -simd128,-relaxed-simd tinytranslate-scalar ""
