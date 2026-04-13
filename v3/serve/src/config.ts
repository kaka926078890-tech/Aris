import { config as loadEnv } from 'dotenv';
import path from 'node:path';

loadEnv();

function env(key: string, fallback: string): string {
  return process.env[key] || fallback;
}
function envInt(key: string, fallback: number): number {
  const v = process.env[key];
  return v ? parseInt(v, 10) : fallback;
}
function envIntClamped(key: string, fallback: number, min: number, max: number): number {
  const v = process.env[key];
  if (!v) return fallback;
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
function envBool(key: string, fallback: boolean): boolean {
  const v = process.env[key];
  if (!v) return fallback;
  return v !== 'false' && v !== '0';
}
function envFloat(key: string, fallback: number): number {
  const v = process.env[key];
  if (!v) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function envCsv(key: string, fallback: string[]): string[] {
  const v = process.env[key];
  if (!v) return fallback;
  return v
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}

export const config = {
  port: envInt('PORT', 7899),
  host: env('HOST', '0.0.0.0'),
  data_dir: env('ARIS_V2_DATA_DIR', env('ARIS_DATA_DIR', path.join(process.cwd(), 'data'))),

  llm: {
    api_key: env('DEEPSEEK_API_KEY', ''),
    base_url: env('DEEPSEEK_API_URL', 'https://api.deepseek.com'),
    default_model: env('LLM_DEFAULT_MODEL', 'deepseek-chat'),
    timeout: envInt('LLM_TIMEOUT_MS', 60_000),
    /** 流式结束时请求 usage（OpenAI 兼容）；若对端报错可设 false） */
    stream_include_usage: envBool('ARIS_LLM_STREAM_INCLUDE_USAGE', true),
    /**
     * 主对话每轮用户消息内，带 tools 的 chat 最多迭代次数（与 v2 ARIS_MAX_TOOL_ROUNDS 对齐）。
     * 用尽后若仍无正文，会再请求一轮不传 tools 的总结回复（仍失败则降级文案）。
     */
    max_tool_rounds: envIntClamped('ARIS_MAX_TOOL_ROUNDS', 20, 1, 500),
    /** 单次补全 max_tokens；0 表示不传，用对端默认（易因默认偏小出现无提示截断） */
    max_completion_tokens: envIntClamped('ARIS_LLM_MAX_COMPLETION_TOKENS', 0, 0, 128_000),
  },

  embedding: {
    api_key: env('DEEPSEEK_API_KEY', ''),
    base_url: env('OLLAMA_HOST', 'http://127.0.0.1:11434'),
    model: env('ARIS_EMBED_MODEL', 'nomic-embed-text'),
    dimension: envInt('EMBEDDING_DIMENSION', 768),
  },

  web: {
    enabled: envBool('ARIS_WEB_TOOLS_ENABLED', true),
    search_api_url: env('ARIS_WEB_SEARCH_API_URL', 'https://api.tavily.com/search'),
    search_api_key: env('ARIS_WEB_SEARCH_API_KEY', ''),
    provider_order: envCsv('ARIS_WEB_SEARCH_PROVIDER_ORDER', [
      'tavily',
      'searx',
      'duckduckgo',
    ]),
    searx_endpoints: envCsv('ARIS_WEB_SEARX_ENDPOINTS', []),
    duckduckgo_html_endpoint: env(
      'ARIS_WEB_DUCKDUCKGO_HTML_ENDPOINT',
      'https://duckduckgo.com/html',
    ),
    search_language: env('ARIS_WEB_SEARCH_LANGUAGE', 'zh-CN'),
    search_max_results: envInt('ARIS_WEB_SEARCH_MAX_RESULTS', 5),
    query_variants: envInt('ARIS_WEB_SEARCH_QUERY_VARIANTS', 3),
    fetch_top_n: envInt('ARIS_WEB_SEARCH_FETCH_TOP_N', 3),
    trusted_domains: envCsv('ARIS_WEB_TRUSTED_DOMAINS', [
      'gov.cn',
      'edu.cn',
      'wikipedia.org',
      'github.com',
    ]),
    blocked_domains: envCsv('ARIS_WEB_BLOCKED_DOMAINS', []),
    enable_injection_guard: envBool('ARIS_WEB_ENABLE_INJECTION_GUARD', true),
    fetch_timeout_ms: envInt('ARIS_WEB_FETCH_TIMEOUT_MS', 12_000),
    fetch_max_chars: envInt('ARIS_WEB_FETCH_MAX_CHARS', 12_000),
  },

  prompt: {
    token_budget: {
      total: envInt('PROMPT_TOKEN_BUDGET', 8000),
      system: envInt('PROMPT_SYSTEM_BUDGET', 1500),
      memory: envInt('PROMPT_MEMORY_BUDGET', 3000),
      user: envInt('PROMPT_USER_BUDGET', 3500),
    },
    recent_turns: envInt('PROMPT_RECENT_TURNS', 10),
    retrieval: {
      enabled: envBool('PROMPT_RETRIEVAL_ENABLED', true),
      top_k_turn: envInt('PROMPT_RETRIEVAL_TOP_K_TURN', 4),
      top_k_message: envInt('PROMPT_RETRIEVAL_TOP_K_MESSAGE', 4),
      score_threshold: envFloat('PROMPT_RETRIEVAL_SCORE_THRESHOLD', 0.45),
      exclude_current_conversation: envBool(
        'PROMPT_RETRIEVAL_EXCLUDE_CURRENT_CONVERSATION',
        true,
      ),
      /** 按消息距今天数衰减检索分：final = score * exp(-days * λ)；0 表示关闭 */
      time_decay_per_day: envFloat('PROMPT_RETRIEVAL_TIME_DECAY_PER_DAY', 0),
      fts_enabled: envBool('PROMPT_RETRIEVAL_FTS_ENABLED', true),
      fts_top_k: envIntClamped('PROMPT_RETRIEVAL_FTS_TOP_K', 40, 5, 200),
      fusion_weight_fts: envFloat('PROMPT_RETRIEVAL_FUSION_WEIGHT_FTS', 0.4),
      fusion_weight_vector: envFloat(
        'PROMPT_RETRIEVAL_FUSION_WEIGHT_VECTOR',
        0.6,
      ),
    },
    /** OpenClaw 式：transcript 全量落库，进窗时 compaction + 尾部原文 + 元数据裁剪 */
    compaction: {
      enabled: envBool('PROMPT_COMPACTION_ENABLED', true),
      /** 0 表示使用 PROMPT_RECENT_TURNS*2 条消息作为尾部保留 */
      tail_messages: envInt('PROMPT_COMPACTION_TAIL_MESSAGES', 0),
      token_trigger_ratio: envFloat('PROMPT_COMPACTION_TOKEN_TRIGGER_RATIO', 0.85),
      prune_metadata_keep_last: envInt('PROMPT_COMPACTION_PRUNE_METADATA_KEEP_LAST', 8),
    },
  },

  log: {
    level: env('LOG_LEVEL', 'info'),
    pretty: envBool('LOG_PRETTY', true),
    /**
     * pino-pretty 是否使用 ANSI 着色。Windows 默认 false：MinGW/Cursor 等常吞掉 ESC，
     * 会出现中文旁残留 `[39m` 等；在 Windows Terminal 需要彩色时可设 LOG_COLOR=true。
     */
    color: envBool('LOG_COLOR', process.platform !== 'win32'),
    /** true 时在终端打印完整 messages 内容（调试）；默认仅摘要条数与字符量 */
    debug_llm_request_body: envBool('ARIS_DEBUG_LLM_REQUEST_BODY', false),
  },
} as const;

export type Config = typeof config;
