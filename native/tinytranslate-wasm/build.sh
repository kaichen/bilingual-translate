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
    cp target/wasm32-unknown-unknown/release/bt_wasm.wasm "target/$2.wasm"
}
build +simd128,+relaxed-simd tinytranslate-relaxed
build +simd128,-relaxed-simd tinytranslate
build -simd128,-relaxed-simd tinytranslate-scalar
