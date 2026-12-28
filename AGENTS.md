# AGENTS.md — Zotero Reading Workspace 开发与协作规范

本项目（`zotero-reading-workspace`）基于上游 `yilewang/llm-for-zotero@6a124469`（v3.9.25）深度定制，面向 Zotero 10（`10.0.*`）提供一体化双语论文阅读、本机多 Agent 协作与研究笔记工作区。

定位原则：**通用优先，个人配置外挂**——内置通用默认项目、标准 11 栏精读模板与自包含中文提示词，开箱即用；个人 Word 参考模板、自定义栏目与附加提示词作为可选配置，缺失不得报错。

---

## 核心红线（7 条）

1. **原生数据唯一主稿**
   - PDF 标注、富文本笔记正文、正式存储附件必须通过 Zotero 原生接口/事务写入并沿用 Zotero 官方同步，不自建平行同步体系。
   - 插件缓存与索引存于独立本地目录（`reading-workspace/`）；**MinerU 缓存同步始终保持关闭**。
2. **数据与个人内容安全**
   - 自动化测试只能在隔离的 `.scaffold/test/profile` 与 `.scaffold/test/data` 中运行，**严禁触碰用户正式文库**。
   - 正式环境安装/升级须先正常关闭 Zotero，通过 `scripts/install-reading-workspace.py` 备份并生成回滚回执；回滚绝不回滚文库或删除新建笔记、标注与附件。
   - 精读草稿必须**先预览后应用**，仅填充空白栏目或生成补充，绝不覆盖用户已有编辑或代写「个人记录」；Word 导出保持单向版本归档，不覆盖外部编辑。
3. **通用优先，严禁单篇特判**
   - 图文恢复、公式修复、选区对齐与提示词必须基于通用 PDF/SDT/几何与样式特征，**禁止写死论文名、PDF 哈希或特定段落 ID**。
   - 无可靠原文字符范围或坐标（或存在同形歧义）时仅回退「查看原页」，绝不伪造精确高亮或猜测位置。
4. **成本控制与零静默请求**
   - 重新打开论文、滚动、调整布局、切换模型均不得自动触发翻译或额外模型请求。
   - 默认测试套件严禁调用付费在线翻译或模型 API（仅显式开启 live flag 时启用）。
5. **零隐私泄露**
   - API Key、Token、本机私有路径、测试论文样本不得写入仓库、笔记、便携导出 JSON 或打包进 XPI（`scripts/package-release.mjs` 强制审计）。
6. **架构边界、更新通道与开源许可**
   - 保持上游固定基线（`6a124469`）、原插件 ID 及偏好前缀，使用独立手动更新通道（防被上游自动覆盖）。
   - 严格遵守单向分层 `core < foundation < services < agent < modules < reading-workspace < composition root`（0 新增违规）与 0 循环依赖。
   - 遵循 **AGPL-3.0-or-later**，复用的第三方许可文件（如 `vendor/zbr` MIT、`claude-bridge` NOTICE/MIT）必须随 XPI 分发。
7. **提示词统一收口**
   - `src/readingWorkspace/` 下所有 Agent 与翻译任务提示词统一定义于 `src/readingWorkspace/prompts.ts`，使用精炼中文指令并保留严格格式、禁编造、保护公式与页码锚点约束。
   - 精读草稿使用内置自包含提示词（禁止整篇拼接外部旧 Word 工作流 `SKILL.md`），复用当前论文 Agent 会话以保留 Zotero MCP `paper_read` 原图提取能力；其余轻量分析任务通过 `runIsolatedTask` 在独立只读临时会话运行。

---

## 分层验证节奏

### 日常开发（必跑，秒级）

```sh
npm run typecheck
npm run check:architecture
npm run check:cycles
npm run test:reading
python3 test-node/test_word_export.py
```

### 发版或改动原生 Reader / 标注 / 笔记 / 导出链路时（增量补跑）

```sh
npm run lint:check
node scripts/reading-command.mjs native \
  test-workflows/readingWorkspace.features.workflow.test.ts \
  test-workflows/readingWorkspace.workflow.test.ts \
  test-workflows/readingWorkspace.annotation.workflow.test.ts \
  test-workflows/readingWorkspace.interaction.workflow.test.ts
node scripts/package-release.mjs
```

---

## 明确非目标（不做）

- 不做 Word 双向往返合并（维持原生笔记主稿 + Word 单向归档）。
- 不做播客音视频生成、公开社交评论社区、自建文献管理树或多人实时协作。
- 实机验收边界须诚实标明：不得以本机 OOXML 字段存在代替 Windows Word/WPS 动态引文刷新或跨电脑同步验收。
