# TinyTranslate Blood 推理实现与评测

本目录使用 **Blood `v0.0.30`**（`#76630ce8`）实现零 `unsafe`、零宿主导入（`imports=0`）、无全局可变状态的 TinyTranslate（`TTPACK03`，14+8 层）单线程推理流水线，支持编译为 `wasm32-unknown-unknown --emit cdylib` 与 macOS ARM64 原生基准程序。

## 模块结构

| 文件 | 说明 |
| --- | --- |
| `package.blood` | Blood 包清单与能力声明（`wasm32 cdylib` 仍保持 `imports=0`） |
| `src/ttpack.blood` | `TTPACK03` 解析与加载期重排：F16/F32→DenseF32、Q8、Q3/Q4 统一转 32-elem/16B split-nibble 块、Q2_LUT 64-elem/16B 位平面重排 + `lut_i8`（`[-1, -b, +b, +1]`） |
| `src/tokenizer.blood` | SentencePiece Unigram Viterbi 分词、`<0xXX>` 字节回退、保留符号、`<nl>` 与 HTML `<a href="...">` 锚点无损保护/还原 |
| `src/kernels.blood` | 便携 `std.simd` 算子：`usdot` Q4/Q3（`g=64` 展开快路径）、`u8x16.swizzle + i8x16.sdot` Q2_LUT（复用 `ActQuant`）、`f32x4.fma` Dense/RMSNorm/RoPE/Attention、`lm_head_argmax`（16 激活向量外提） |
| `src/model.blood` | 14 层 Encoder + 5-tap depth mixer + 8 层 GQA Decoder + LoRA + 控制位 steering；权重展平零查表，解码零堆分配 |
| `src/stream.blood` | 流式 `advance_n(max_steps)` 与异常复读尾部检测（对齐 `native/tinytranslate-wasm/lib.patch`） |
| `src/root.blood` | `@export` C ABI（基于 `std.hot` 分代句柄）与 cdylib 根锚点 |
| `src/bench.blood` | macOS ARM64 原生基准 CLI |
| `src/tests.blood` | Blood 单元测试（FP16 转换、HTML 锚点、RMSNorm、Q4/Q2 核、`lm_head_argmax`） |
| `build.sh` | 一键构建 Blood WASM（SIMD128 O3 / `--opt z` / `-mno-simd128`）与原生 ARM64 可执行程序 |
| `bench.mjs` | 5 轮 ABBA 交叉基准与译文一致性核对脚本（对比 Rust `relaxed` / `simd` / `scalar`） |

## 构建、测试与复现基准

前置工具：Blood `v0.0.30`（`~/.blood/bin/blood`）与 `wasm-ld`（如 Homebrew `lld@20`）。若本机默认 LLVM 22 缺少依赖，可通过 `BLOOD_LLVM_DLL` / `BLOOD_LLVM_BIN` 指向 `llvm@20`（`build.sh` 已自动探测）。

```sh
# 静态检查、Lint 与单元测试
export PATH="$HOME/.blood/bin:$PATH"
export BLOOD_LLVM_DLL=/opt/homebrew/Cellar/llvm@20/20.1.8/lib/libLLVM.dylib
export BLOOD_LLVM_BIN=/opt/homebrew/Cellar/llvm@20/20.1.8/bin
blood check --all-errors && blood lint && blood test

# 构建 WASM 与原生 ARM64 基准（输出至本地 target/，已被 .gitignore 忽略）
./build.sh

# 准备 5 个真实模型权重（core / en / en_in / zh / zh_out .ttpack）后运行基准
node bench.mjs /path/to/models
./target/tinytranslate-blood-bench /path/to/models
```

## 评测摘要（`en -> zh`，5 轮 ABBA 中位数）

- **译文一致性**：`short_en`、`batch4_nl`、`medium_para`、`html_anchor` 四个用例与 Rust `relaxed` / `simd` / `scalar` 逐字 `EXACT`；`long_para` 语义完整一致（仅 1 处近义用词：“矢量” vs “向量”）。
- **体积与指令密度**：

| 引擎 | Raw 字节 | `gzip -9` | `imports` | `simd128` 前缀 | `relaxed-simd` |
| --- | ---: | ---: | ---: | ---: | ---: |
| `blood-simd` (O3) | 263,989 B | 88,537 B | 0 | 8,043 | 0 |
| `blood-optz` (`--opt z`) | 192,423 B | 66,221 B | 0 | 5,499 | 0 |
| `blood-scalar` | 375,764 B | 120,399 B | 0 | 45 | 0 |
| `rust-relaxed`（生产默认） | 603,662 B | 203,318 B | 0 | 8,408 | 660 |
| `rust-simd` | 589,868 B | 196,272 B | 0 | 8,947 | 0 |
| `rust-scalar` | 449,515 B | 158,245 B | 0 | 42 | 0 |

- **解码吞吐对比（`short_en` / `medium_para` / `long_para`）**：
  - `blood-simd` WASM：`94.5` / `92.8` / `74.3 tok/s`（`10.58` / `10.78` / `13.46 ms/tok`）
  - `rust-simd` WASM：`333.7` / `341.9` / `333.2 tok/s`（`3.00` / `2.93` / `3.00 ms/tok`）
  - `rust-relaxed` WASM：`953.5` / `935.2` / `847.1 tok/s`（`1.05` / `1.07` / `1.18 ms/tok`）
  - `rust-scalar` WASM：`36.1` / `38.5` / `38.6 tok/s`（`27.71` / `26.00` / `25.91 ms/tok`）
  - `blood-bench` Native ARM64（5 次最优）：`269–280 tok/s`（`3.57–3.71 ms/tok`）

- **结论**：Blood `v0.0.30` 在零 `unsafe` 下产出的 WASM 体积仅为 Rust 的 **32%–45%**，比 `rust-scalar` 快约 **2.6×**；但尚不支持 `wasm32` `relaxed-simd` 发射，且内层循环残留边界检查与寄存器溢出，速度落后同 ISA `rust-simd` **3.5×–4.5×**、落后生产 `rust-relaxed` **9.5×–11.4×**。因此**保留 `public/wasm/tinytranslate-*.wasm` 现有 Rust 产物不替换**。
