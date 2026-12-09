# dsh-auto-skills

为 **DeepSeek Harness (DSH >= 0.2.2)** 打造的自动技能总结与管理插件，完整复刻 PowerAgent 的自主驱动自动技能总结（`AutoSkillSummary` + `AutoSkillStore` + `LexicalAutoSkillRetriever`）架构，并提供原生风格的 DSH 设置界面。

## 核心特性

1. **物理隔离，零污染**
   - 每个工作区的自动技能独立保存在 `<workspace>/.dsh/auto-skills/<name>/SKILL.md`。
   - 用户手动维护的技能（`.dsh/skills/`、`.agents/skills/`、`~/.dsh/skills/`）完全只读，绝不覆盖。
2. **100% KV Cache 友好**
   - System prompt 仅注册一段字节恒定的 L0 指南（`dsh-auto-skills-guide`），不含动态技能清单。
   - 每轮通过 `agent/pre-step` 本地词法预取高置信候选技能，以 `## Suggested Auto-Skills` 消息块按需注入到用户消息前。
   - 默认继承对话主模型执行答复后异步复盘时，复用 `session.deriveMessages()` 与主循环工具定义以保活 Provider KV 前缀缓存。
3. **完整复刻 PowerAgent 三大工具 + 双向查重 + 词法检索引擎**
   - `auto_skill_search`：CJK bigram + ASCII 词分词、语料平滑 IDF、5 级字段权重（精确 trigger 4.5 / trigger 词 3.5 / 名称与标签 2.5 / 描述 1.8 / 标题 1.0）、覆盖率调节与使用强化。
   - `auto_skill_load`：按需加载 `SKILL.md` 或同目录辅助文件，使用统计写入 `.stats.json` 不污染 `SKILL.md` 的 mtime。
   - `auto_skill_manage`：支持 `create` / `patch` / `update` / `deprecate` / `status`；写前同时与手动技能和已有自动技能做相似度查重（默认阈值 `0.72`），修改前自动备份最近 5 个历史版本到 `.history/<name>/`。
4. **双模式自动复盘**
   - `self_driven`（默认）：持久化累计会话内非元工具调用数；主循环主动沉淀后自动清零；达到阈值（默认 `20`）且轮次正常结束后，在后台启动最多 4 轮、90 秒超时的严格受限复盘（拦截一切非 `auto_skill_*` 工具）。
   - `legacy_background`：兼容传统单次 JSON 总结模式。
5. **DSH 原生设置面板（配置 + 分工作区多选管理）**
   - 设置 → **自动技能**，100% 遵循 `--dsw-alias-*` 令牌，原生适配亮色 / 暗色主题与中英双语。
   - **总结配置页**：总开关、运行模式、累计工具调用间隔、预取上限、查重阈值、预取最低分、复盘专用模型与推理强度，修改即热生效（持久化在 `<DSH_HOME>/auto-skills/config.json`）。
   - **分工作区技能管理页**：顶部工作区胶囊切换、关键词与标签/状态筛选（生效中 / 已归档 / 全部）、结构化与原始 `SKILL.md` 双模式编辑器、**多选批量归档 / 批量恢复 / 批量删除**（支持全选、`Shift` 区间连选、二次确认防误触、删除默认移入 `.trash/` 可恢复），以及最近复盘日志查看与手动触发复盘。

## 目录结构

| 路径 | 用途 |
| --- | --- |
| `<workspace>/.dsh/auto-skills/<name>/SKILL.md` | 自动沉淀的技能文档（含 `triggers` / `tags` / `status` 等 YAML frontmatter） |
| `<workspace>/.dsh/auto-skills/.stats.json` | 预取命中、加载次数、版本号与最近使用时间 |
| `<workspace>/.dsh/auto-skills/.history/<name>/` | 每次更新 / 编辑 / 归档前的自动备份（最多保留 5 份） |
| `<workspace>/.dsh/auto-skills/.trash/` | 设置页删除后的安全回收站 |
| `<workspace>/.dsh/auto-skills/.runs.json` | 最近复盘运行记录 |
| `<workspace>/.dsh/auto-skills/.session-counters.json` | 会话级累计工具调用计数（跨重启持久化） |
| `<DSH_HOME>/auto-skills/config.json` | 设置面板保存的运行时配置覆盖 |

## 安装与挂载

```bash
npm install
npm run build
node scripts/mount.mjs   # 幂等挂载到默认 web profile（自动备份 package.json）
```

重启 `dsh web` 或 DSH 桌面端后，打开 **设置 → 自动技能** 即可使用；也可在对话中输入 `/autoskills` 查看当前工作区状态。

## 开发与测试

```bash
npm run build                        # esbuild 构建 lib/index.js + lib/client.js
node --test test/*.test.mjs          # 运行单元测试套件
node scripts/verify-web-profile.mjs  # 在真实 DSH web profile 中核验挂载与路由
```

## License

MIT
