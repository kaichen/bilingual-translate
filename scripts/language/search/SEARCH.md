# 语言判断离线搜索

种子 701；仅用 `open/train.jsonl` 学习参数，dev 只用于评分。代码候选使用 2/3 字符散列朴素贝叶斯、弱上下文先验、局部声明及通用句子/文字体系边界。权重为 45,056 bytes。生成权重保存在 `.agents/out/language-v1/search/`，不随源码提交。

```sh
agent-python -B scripts/language/search/train.py
mise exec -- pnpm --silent run language scripts/language/search/code.mjs code
```

修正 UTF-16 码元对齐后的真实 JS 评分：完整正确 28,211 / 30,320，基线 21,513；相对基线修复 7,178、新增错误 480；漏译 963 / 21,891、同语多送 1,007 / 13,179、范围外送译 168 / 5,322，均低于基线。单语识别 9,838 / 10,000；p99 17.084 μs。未达到漏译 <0.5% 和同语多送 <1% 的目标。该评估尚未验证外部来源。
