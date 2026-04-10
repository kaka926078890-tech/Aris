/**
 * 会话 compaction：库内 `conversation_compaction.summary_text` 存 JSON 字符串
 *（或历史散文摘要，兼容旧数据）。进窗前格式化为可读「前情提要」。
 */

/** 首轮 / 合并轮：生成结构化 JSON */
export const COMPACTION_LLM_SYSTEM = [
  '你是对话「前情提要」压缩器。输出必须是单个 JSON 对象，不要 markdown 代码围栏，不要前后解释。',
  'Schema（键名固定）：{"timeline": string[], "causal_chain": string, "core_issue": string}',
  '语义约束：',
  '- timeline：按时间顺序 6～14 条短句；每条 ≤96 字；建议「谁+做了什么/结论」，如「用户质疑…」「AI承认…」。',
  '- 不要在此重复已写入长期档案的稳定偏好、纠错、身份细节（那些由 record_facts 注入）；此处只保留对话走向与议题脉络。',
  '- causal_chain：用 ASCII 箭头 -> 连接 3～6 个节点的一条链，≤220 字，概括议题如何演化。',
  '- core_issue：一句话点出主轴或反复出现的矛盾/未决点，≤160 字。',
  '- 不要输出用户原话长引用、诗词、括号内的 memories_compressed 等额外字段；若需精确原话应依赖下游工具检索，不在此堆砌。',
].join('\n');

/** 解析失败时的修复轮 */
export const COMPACTION_REPAIR_SYSTEM = [
  '你是 JSON 修复器。用户文本本应是对象：{"timeline": string[], "causal_chain": string, "core_issue": string}。',
  '请去掉 markdown 围栏与多余说明，只输出一个合法 JSON（UTF-8），键名必须与上述完全一致。',
].join('\n');

export interface CompactionPayload {
  timeline: string[];
  causal_chain: string;
  core_issue: string;
}

const TIMELINE_MAX_ITEMS = 14;
const TIMELINE_ITEM_MAX_CHARS = 96;
const CAUSAL_MAX_CHARS = 220;
const CORE_ISSUE_MAX_CHARS = 160;

/** 去掉 ```json ... ``` 等围栏，便于解析模型输出 */
export function stripJsonFences(text: string): string {
  let t = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/im.exec(t);
  if (fence) t = fence[1].trim();
  return t;
}

function clampStr(s: string, max: number): string {
  const x = s.trim();
  if (x.length <= max) return x;
  return `${x.slice(0, max - 1)}…`;
}

function normalizePayload(p: CompactionPayload): CompactionPayload {
  const timeline = p.timeline
    .map((s) => clampStr(String(s), TIMELINE_ITEM_MAX_CHARS))
    .filter(Boolean)
    .slice(0, TIMELINE_MAX_ITEMS);
  return {
    timeline,
    causal_chain: clampStr(p.causal_chain, CAUSAL_MAX_CHARS),
    core_issue: clampStr(p.core_issue, CORE_ISSUE_MAX_CHARS),
  };
}

/**
 * 校验并归一化；不合法返回 null（调用方可走散文回退或修复轮）。
 */
export function parseCompactionPayload(raw: string): CompactionPayload | null {
  const stripped = stripJsonFences(raw);
  let data: unknown;
  try {
    data = JSON.parse(stripped) as unknown;
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const o = data as Record<string, unknown>;
  const tl = o.timeline;
  const cc = o.causal_chain;
  const ci = o.core_issue;
  if (!Array.isArray(tl) || typeof cc !== 'string' || typeof ci !== 'string') {
    return null;
  }
  if (!tl.every((x) => typeof x === 'string')) return null;
  const timeline = tl.map((x) => String(x).trim()).filter(Boolean);
  if (timeline.length === 0) return null;
  if (!cc.trim() || !ci.trim()) return null;
  return normalizePayload({
    timeline,
    causal_chain: cc,
    core_issue: ci,
  });
}

export function serializeCompactionPayload(p: CompactionPayload): string {
  return JSON.stringify(normalizePayload(p));
}

/**
 * 将库里的 summary_text 转为进窗正文（非 JSON 则原样返回，兼容旧摘要）。
 */
export function formatCompactionForPrompt(stored: string): string {
  const trimmed = stored.trim();
  const parsed = parseCompactionPayload(trimmed);
  if (!parsed) return trimmed;

  const lines = [
    '【前情提要｜结构化摘要】早轮原文仍保留在本地，可通过 get_timeline、search_memories 等工具按关键词或时间线检索；本块仅节省 token，不得仅凭本块断言精确原话或先后顺序。',
    `核心议题：${parsed.core_issue}`,
    `因果链：${parsed.causal_chain}`,
    '时间线：',
    ...parsed.timeline.map((t) => `- ${t}`),
  ];
  return lines.join('\n');
}
