# TinyTranslate 单线程 WASM

本目录的 wrapper 和 SIMD 改动使用 Apache-2.0。构建只提取上游提交
`7a5531ca12c0712394664dd7dc9f94d888c9a6c5` 的 Cargo.toml、src 和 LICENSE。
`kernels.patch` 修改上游 src/kernels.rs，在 wasm_simd 模块内引入 bt_simd.rs。
许可证全文见 [NOTICE](../../public/wasm/THIRD_PARTY_TINYTRANSLATE_NOTICE.txt)。

在本目录使用 Rust 1.101.0、Git、tar 和 patch 构建。

```sh
rustup target add wasm32-unknown-unknown
./build.sh /path/to/tinytranslate
shasum -a 256 target/*.wasm
```

脚本只写入本地 target；若本机安装了 `wasm-opt`（Binaryen），会自动追加纯结构化与死代码消除 pass（不做 `-O3` SIMD 循环重排，避免影响 V8 吞吐）。发布前用相同模型对照旧版逐步译文和延迟。
worker 必须先释放流，再释放翻译器。stream_next 返回的 UTF-8 字符串
由流持有，下次成功步进或释放流后失效。返回 0 时上一帧仍可读。

relaxed SIMD 在加载 Q4/Q3 面板时将两个半字节同时偏移 8，所有 batch
共用一份权重。行查找和标量路径还原偏移。两个 SIMD 版本共用 FP16
转换、64 维 RMSNorm/RoPE 和共享 KV 注意力。其他维度及超过 512 个
位置的注意力沿用上游实现。
