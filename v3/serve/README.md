# aris_v3_serve

一个最小后端，只做三件事：

1. 固定中文人设；
2. 调用 llm_api 对话；
3. 本地保存聊天记录和向量数据。

**设计规格（提示词 / 记忆 / 工具，按文档可直接拆任务实现）**：[`v3/docs/prompt-memory-tool-final-spec.md`](../docs/prompt-memory-tool-final-spec.md)。

## 快速启动

```bash
cd v3/serve
cp .env.example .env
npm install
npm run dev
```

最少只需要配置 `DEEPSEEK_API_KEY`。

## 接口

- `GET /health`
- `POST /chat`
- `POST /chat/preview`（仅预览提示词，不落库、不调用对话模型）
- `GET /conversations`
- `GET /conversations/current`
- `PUT /conversations/current`
- `GET /conversations/:id`
- `GET /conversations/:id/messages`
- `DELETE /conversations/:id`
- `DELETE /conversations`
- `GET /retrieval-fusion`（当前 FTS/向量融合权重与是否使用数据库覆盖）
- `PUT /retrieval-fusion`（请求体：`{ "weight_fts": number, "weight_vector": number }`，服务端归一化后写入 `settings`）
- `DELETE /retrieval-fusion`（清除数据库中的权重覆盖，恢复为环境变量默认）
- `POST /retrieval/debug-preview`（检索实验室：请求体含 `message`；可选 `conversation_id`、`reply_to_message_id`、临时 `weight_fts`/`weight_vector`；返回向量池、FTS 池、融合排序、逐条锁定日志、与 PromptBuilder 一致的 `injected_retrieval_block`）
- `GET /studio/memory`（记忆面板数据源；除 `*_text` 外含 **`preferences_index`**：每条 `preferences` 的 `id`/`topic`/`memory_kind` 等，便于去重维护）
- `DELETE /studio/preferences/:id`（按主键删除一条 `preferences` 行；不存在返回 404；会写入 timeline 事件 `record_preference_deleted`）

### post_/chat 请求体（snake_case）

```json
{
  "message": "你好",
  "conversation_id": "可选_已有会话_id",
  "model": "可选_模型名",
  "include_trace": false,
  "reply_to_message_id": "可选_引用某条消息的_id_结构化指代"
}
```

`reply_to_message_id`：`/chat`、`/chat/stream`、`/chat/preview` 均支持。服务端会在本条用户正文前拼接引用片段（非关键词路由）。

### 会话引擎（transcript + compaction + pruning）

- **事实源**：消息全量在 SQLite；每轮从 transcript 组装进窗历史，并受 `PROMPT_*_BUDGET` 约束。
- **Compaction**：当历史过长或估算超过阈值时，将更早部分压成持久摘要（`conversation_compaction` 表），**尾部 K 条消息**始终保留原文；压缩前会写入时间线事件 `compaction_flush`。新产生的摘要为 **JSON**（`timeline`、`causal_chain`、`core_issue`），首次解析失败会再走一轮修复提示；仍失败则按散文存盘（与旧数据兼容）。早轮**原文仍在库里**，细节靠 `get_timeline` / `search_memories`；`record_facts` 进窗行会做归一化去重。
- **Session pruning**：较早轮的 assistant `metadata.tool_trace` 默认不重复注入（最近 N 条保留，见 `PROMPT_COMPACTION_PRUNE_METADATA_KEEP_LAST`）；需要细节时用工具按需取数。
- **进窗拼装顺序**：`promptBuilder` 产出「首条 system + 记忆块 + `current_time` + 本轮 user」后，`mergeToolAndRuntimePolicyIntoMessages` 在**第二条**插入 **`toolPolicy`**；**`运行时强约束`**因随本轮用户输入动态变化（`executeRuntimePolicy`），放在 **`current_time` 之后、本轮 user 之前**，以免打断前方相对稳定的前缀。记忆块顺序仍为：`session_context` → `compaction` → `record_facts` → `retrieval` → `tool_summaries` → `runtime_facts` → 进窗 `user`/`assistant` → `current_time` → `运行时强约束` → 本轮 user。`PROMPT_MEMORY_BUDGET` 与历史截断逻辑不变。**不再注入** `history_time_hints`；先后顺序以 `get_timeline` 等工具取证为准。

### 记忆检索（最终方案）

- 每轮会对两类内容做向量化并落库：
  - 单条消息：`user` / `assistant` 各一条
  - 对话片段：`用户+回复` 组合成一条 turn 片段
- **SQLite FTS5**：对 `user`/`assistant` 消息正文建全文索引；检索时对查询做短语 `MATCH`，用 `bm25` 与向量余弦两路分别做时间衰减后 **min-max 归一化**，再按权重 **`PROMPT_RETRIEVAL_FUSION_WEIGHT_FTS` / `PROMPT_RETRIEVAL_FUSION_WEIGHT_VECTOR`**（默认 **0.4 / 0.6**）线性融合为 `mix` 分排序。仅向量命中或仅 FTS 命中的条目都会进入同一排序池（配额仍受 `top_k_turn` / `top_k_message` 约束）。
- **Web 调试**：前端「设置」面板可读写上述比例（持久在 `settings.retrieval_fusion_weights_json`）；`DELETE /retrieval-fusion` 恢复 `.env` 默认。
- 每次对话会先做混合检索，再把召回记忆与最近轮历史一起打包进 prompt。
- 默认不检索当前会话（避免与 recent history 重复），仅从历史会话召回，并按「片段优先 + 消息补充」融合。
- 注入前会与 recent history 做归一化去重，避免重复文本二次注入。
- Prompt 记忆块注入优先级（与上节「进窗拼装顺序」一致；均受 `PROMPT_MEMORY_BUDGET` 约束，靠前的块优先保留）：
  1) 本会话备忘（若有）  
  2) compaction 摘要（若有）  
  3) 结构化长期记忆（`record_facts`）  
  4) 语义召回（跨会话）  
  5) 近期工具摘要 / 运行时预取事实（若有）  
  6) 进窗聊天历史（尾部优先、较远消息截断）
- 这样可在不牺牲“长期记忆能力”的前提下，让慢变内容尽量处于固定前缀，利于服务端 prompt 缓存，并降低旧闲聊对当前语境的干扰。
- **FTS 为何常 0 命中**：`buildFtsMatchQuery` 把整段查询收成 **一条 FTS5 短语**（`MATCH "…"`），要求与 **`unicode61` 分词后的 token 顺序、边界**一致；正文里「有这几个字」但插字、换序或与分词边界不一致时，仍会不匹配。**易命中用法**：从某条历史消息正文里**原样复制**一小段连续文字（勿改写），越短越容易与短语对齐；单字如 **「我」** 在常见中文库里往往单独成 token、较易命中。**向量侧**：`exclude_current_conversation=true` 时，来自**当前会话**的向量候选会全部丢弃，与 FTS 权重无关。
- **导入 v2 对话（仅 SQLite，扩充 FTS）**：`npm run db:import-v2` 从 v2 的 `conversations` 表按 `session_id` 批量导入为多个 v3 会话（**不写入**既有消息的 `embeddings`，仅全文索引与后续新对话产生的向量）。可选 **`ARIS_V2_SQLITE_IMPORT`** 指向本机 v2 的 `aris.db`；不设时尝试仓库内 `v2/data/aris.db`。

### 聊天工具层（对齐 v2 最小聊天能力）

`/chat` 已接入 function tools（自动工具调用；轮次上限见环境变量 **`ARIS_MAX_TOOL_ROUNDS`**，默认 **20**；用尽仍无正文时会补一轮不传 tools 的总结，失败则返回明确降级文案）：

- **工具参数**：模型侧策略要求每次调用**仅使用**各工具 schema 已声明的字段（含 `record.payload` 内合法键），禁止私自增加未声明参数；细则见 `toolPolicy.ts` 与 [`prompt-memory-tool-final-spec.md` §8](../docs/prompt-memory-tool-final-spec.md)。

- `record`
  - **诚实表述 / 能力边界**：工具层**无**按条删除偏好、向量或消息；模型侧策略要求不得在未见到写工具 `ok: true` 时宣称「已删除/已清库」。替代：`ignore_topics`（别再提某主题）、`correction`（否定旧说法）。已向量化落库的内容无法通过聊天工具物理抹除。
  - `identity`：写用户信息（name/notes）
  - `preference`：写长期条目（topic/summary；可选 `memory_kind`：`preference` | `interaction_feedback` | `project_context` | `reference_pointer`，及 `description` / `why_context` / `how_to_apply` / `expires_at`）
  - `correction`：写纠错（previous/correction，可选 `why_context`）
  - `session_context`：写**当前会话**备忘（`payload.note`）；进窗展示，**随 compaction 并入摘要后清空**（勿与长期偏好混用）
  - `ignore_topics`：写「忽略主题」列表（`payload.topics: string[]`）；后续对话中这些主题视为未存储（不注入、不检索、不比较）
- `get_record`
  - `identity` / `preferences`（可选 `options.memory_kinds` 数组按种类筛）/ `corrections`
  - `ignored_topics`：读取当前忽略主题列表
- `search_memories`
  - 语义检索历史记忆（跨会话），**只读**，不可删改存储
- `get_current_time`
  - 返回当前时间
- `web_search`
  - 最终方案：多源检索编排（tavily/searx/duckduckgo）→ 去重重排 → 抓取 topN 正文补全证据 → 返回 citation/url
- `web_fetch`
  - 抓取指定 URL 正文（带注入清洗、域名策略、超时与截断控制）

### 历史接口补充

- `GET /conversations` 额外返回：
  - `message_count`: 会话消息数
  - `last_message_preview`: 最近一条消息预览
  - `is_current`: 是否当前会话
- `GET /conversations/:id/messages` 支持 `newest_first=true`（按最新优先返回）
- `GET /conversations/current` 返回当前会话 id（可为 null）
- `PUT /conversations/current` 请求体：

```json
{
  "conversation_id": "会话_id_或_null"
}
```

## 当前结构

```txt
src/
  index.ts
  config.ts
  logger.ts
  errors.ts
  types.ts
  app/
    promptPolicy.ts
    promptBuilder.ts
    chatService.ts
    chatTools.ts
    webResearch.ts
  infra/
    database.ts
    conversationRepo.ts
    messageRepo.ts
    recordRepo.ts
    llmClient.ts
    embeddingClient.ts
    vectorStore.ts
  api/
    server.ts
    chatRoute.ts
    conversationRoute.ts
```

## 配置项

以 `.env.example` 为准，文档与实现已同步。  
**控制台（默认 `LOG_LEVEL=info`）**：只保留关键行——每次 LLM 调用的 **token 用量**（含缓存命中等）、每轮对话结束时的 **`chat 完成` / `chat_stream 完成`**（`wall_ms`、`completion_tokens`、是否走工具、`assistant_chars`）。**HTTP 全链路、请求体、工具明细、提示词组装** 等已降为 **debug**，需要排障时设 `LOG_LEVEL=debug`。与 v2 类似，API 返回里仍有 `prompt_tokens` / `completion_tokens` / `total_tokens`（若有）及 `prompt_cached_tokens` 等。完整 LLM messages 仅当 `ARIS_DEBUG_LLM_REQUEST_BODY=true` 时以 info 打印。Windows / Git Bash 下若中文或 ANSI 异常：进程启动时会尝试 `chcp 65001`（可用 `ARIS_SKIP_CHCP=1` 关闭）；`LOG_PRETTY=true` 时 Windows 默认关闭着色（可用 `LOG_COLOR=true` 打开，适合 Windows Terminal）。

**助手回复像被掐断**：服务端已不再拼接「先说到这」类人工收尾。若上游返回 **`finish_reason=length`**，会在控制台打 **`warn`**（`LLM` / `LLM stream`），表示**输出触达模型或网关的 max_tokens 上限**；未出现该日志时，多为模型自行以省略号收束或别的原因，需结合该轮 `completion_tokens` 与原文判断。可通过 **`ARIS_LLM_MAX_COMPLETION_TOKENS`**（`>0` 时对非流式与流式请求写入 `max_tokens`；**`0` 表示不传**，用对端默认）抬高上限；助手消息的 `metadata.llm_completion` 会保存 `finish_reason` 与 `truncated`（是否为 `length`），`chat 完成` / `chat_stream 完成` 日志含 `finish_reason` / `truncated`。

重点配置：

- `DEEPSEEK_API_KEY`
- `DEEPSEEK_API_URL`
- `LLM_DEFAULT_MODEL`
- `ARIS_LLM_MAX_COMPLETION_TOKENS`（`0` 不传；`>0` 限制助手 completion 长度，减轻 `length` 截断）
- `OLLAMA_HOST`
- `ARIS_EMBED_MODEL`
- `ARIS_V2_DATA_DIR`
- `ARIS_WEB_TOOLS_ENABLED`（是否启用联网工具）
- `ARIS_WEB_SEARCH_API_URL`（搜索 API 地址）
- `ARIS_WEB_SEARCH_API_KEY`（可选；配置后优先走 Tavily）
- `ARIS_WEB_SEARCH_PROVIDER_ORDER`（多源顺序：tavily,searx,duckduckgo）
- `ARIS_WEB_SEARX_ENDPOINTS`（可选，自建/公共 SearxNG）
- `ARIS_WEB_DUCKDUCKGO_HTML_ENDPOINT`（无 key 兜底来源）
- `ARIS_WEB_SEARCH_LANGUAGE`
- `ARIS_WEB_SEARCH_MAX_RESULTS`
- `ARIS_WEB_SEARCH_QUERY_VARIANTS`（query 扩展变体数）
- `ARIS_WEB_SEARCH_FETCH_TOP_N`（检索后抓取正文条数）
- `ARIS_WEB_TRUSTED_DOMAINS`（可信域名加权）
- `ARIS_WEB_BLOCKED_DOMAINS`（域名黑名单）
- `ARIS_WEB_ENABLE_INJECTION_GUARD`（网页注入清洗）
- `ARIS_WEB_FETCH_TIMEOUT_MS`
- `ARIS_WEB_FETCH_MAX_CHARS`
- `PROMPT_RECENT_TURNS`
- `PROMPT_RETRIEVAL_ENABLED`
- `PROMPT_RETRIEVAL_TOP_K_TURN`
- `PROMPT_RETRIEVAL_TOP_K_MESSAGE`
- `PROMPT_RETRIEVAL_SCORE_THRESHOLD`
- `PROMPT_RETRIEVAL_EXCLUDE_CURRENT_CONVERSATION`
- `PROMPT_RETRIEVAL_TIME_DECAY_PER_DAY`（语义检索按消息年龄衰减，0 关闭）
- `PROMPT_RETRIEVAL_FTS_ENABLED`（是否启用 FTS5 分支）
- `PROMPT_RETRIEVAL_FTS_TOP_K`（FTS 候选条数上限）
- `PROMPT_RETRIEVAL_FUSION_WEIGHT_FTS` / `PROMPT_RETRIEVAL_FUSION_WEIGHT_VECTOR`（融合权重默认，和为 1；可被 Web 覆盖）
- `PROMPT_COMPACTION_ENABLED`
- `PROMPT_COMPACTION_TAIL_MESSAGES`（`0` 表示 `PROMPT_RECENT_TURNS*2`）
- `PROMPT_COMPACTION_TOKEN_TRIGGER_RATIO`
- `PROMPT_COMPACTION_PRUNE_METADATA_KEEP_LAST`
- `ARIS_LLM_STREAM_INCLUDE_USAGE`（流式是否请求 usage）
- `ARIS_DEBUG_LLM_REQUEST_BODY`（是否打印完整请求 messages）
