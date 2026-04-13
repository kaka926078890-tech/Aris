import type {
  PromptMessage,
  PromptPackage,
  Message,
  PromptPolicyConfig,
} from '../types.js';
import { estimateTokens } from './promptPolicy.js';
import { formatCompactionForPrompt } from './compactionSchema.js';

interface PromptMemoryContext {
  record_lines?: string[];
  retrieval_lines?: string[];
  /** 早期对话 compaction 摘要（OpenClaw 式） */
  compaction_summary?: string | null;
  /** 会话级备忘（短生命周期，与长期 record 分离） */
  session_note?: string | null;
  /** 工具执行摘要（落库后可回注入，避免 tool_trace 被裁剪后丢事实） */
  tool_summaries?: string[];
  /** 运行时策略：代码预取到的事实 */
  runtime_facts?: string[];
}

/** 运行时注入协议：避免模型把注入块与用户本轮输入错误绑定 */
const ENGINE_PREAMBLE = [
  '【引擎说明】除你的人格设定外，下文中的「当前本地时间」块与其它带注释边界的说明性文字，均为服务端运行时注入，用于补全上下文。',
  '这些内容与用户本轮输入不一定一一对应；请优先以用户当前自然语言为准。',
  '若注入中的事实与用户刚说的内容矛盾，以当前话为准，并可通过工具更新或废弃过时记录。',
].join('\n');

function wrapInject(kind: string, body: string): string {
  return `<!-- aris:${kind} -->\n${body}\n<!-- /aris:${kind} -->`;
}

export class PromptBuilder {
  build(
    policy: PromptPolicyConfig,
    recent_messages: Message[],
    user_input: string,
    context: PromptMemoryContext = {},
  ): PromptPackage {
    const nowLocal = new Date().toLocaleString('zh-CN', {
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    /** 首条 system 仅含人格 + 引擎说明，便于 LLM 服务端对前缀做 prompt cache（时间等易变块后置）。 */
    const stable_system_content =
      policy.system_template.replace('{persona}', policy.persona).trim() +
      `\n\n${ENGINE_PREAMBLE}`;

    const current_time_block = wrapInject(
      'current_time',
      `当前本地时间（用于语境判断）：${nowLocal}`,
    );

    const system_tokens =
      estimateTokens(stable_system_content) + estimateTokens(current_time_block);

    const memory_budget = policy.token_budget.memory;
    /** 按变化频次排列：慢变 system 块在前，进窗对话在后，利于 prefix 缓存。 */
    const memory_messages: PromptMessage[] = [];
    let memory_tokens = 0;

    const session_note = context.session_note?.trim();
    if (session_note) {
      const inner = [
        '【本会话备忘】仅本会话相关的临时进度或约定（非长期档案）。若与当前用户句冲突以当前句为准。',
        session_note,
      ].join('\n');
      const block = wrapInject('session_context', inner);
      const t = estimateTokens(block);
      if (memory_tokens + t <= memory_budget) {
        memory_messages.push({ role: 'system', content: block });
        memory_tokens += t;
      }
    }

    const compaction_summary = context.compaction_summary?.trim();
    if (compaction_summary) {
      const compactionBody = formatCompactionForPrompt(compaction_summary);
      const inner = [
        '以下是对话早期内容的压缩摘要（仅作背景；用户当前这句话优先；不要默认把「当前问题」当成在讨论摘要里的旧话题）。',
        '摘要可能遗漏细节；若用户追问精确原话、先后顺序或需可验证复述，必须再调用 get_timeline 或 search_memories 取证，不得仅凭摘要断言。',
        compactionBody,
      ].join('\n');
      const block = wrapInject('compaction', inner);
      const t = estimateTokens(block);
      if (memory_tokens + t <= memory_budget) {
        memory_messages.push({ role: 'system', content: block });
        memory_tokens += t;
      }
    }

    const record_lines = context.record_lines ?? [];
    if (record_lines.length > 0) {
      const inner = [
        '以下是已确认的长期用户记忆（身份、稳定偏好、纠错等），可作事实参考。',
        '记忆是某时刻快照，可能已过时；若与用户当前陈述冲突，以当前话为准，并应考虑通过 record 更新。',
        ...record_lines.map((item, idx) => `${idx + 1}. ${item}`),
      ].join('\n');
      const block = wrapInject('record_facts', inner);
      const t = estimateTokens(block);
      if (memory_tokens + t <= memory_budget) {
        memory_messages.push({ role: 'system', content: block });
        memory_tokens += t;
      }
    }

    const retrieval_lines = context.retrieval_lines ?? [];
    if (retrieval_lines.length > 0) {
      const inner = [
        '以下是与当前问题语义相关的历史片段（可能来自其他会话），仅在确实相关时参考。',
        '引用时不要假装是「用户刚才说的」；跨会话内容用「你以前提到过」等表述。',
        ...retrieval_lines.map((item, idx) => `${idx + 1}. ${item}`),
      ].join('\n');
      const block = wrapInject('retrieval', inner);
      const t = estimateTokens(block);
      if (memory_tokens + t <= memory_budget) {
        memory_messages.push({ role: 'system', content: block });
        memory_tokens += t;
      }
    }

    const tool_summaries = context.tool_summaries ?? [];
    if (tool_summaries.length > 0) {
      const inner = [
        '以下是近期工具执行的简要摘要（可用于回忆与自洽；若用户追问细节仍应再次调用相应工具取证）：',
        ...tool_summaries.map((item, idx) => `${idx + 1}. ${item}`),
      ].join('\n');
      const block = wrapInject('tool_summaries', inner);
      const t = estimateTokens(block);
      if (memory_tokens + t <= memory_budget) {
        memory_messages.push({ role: 'system', content: block });
        memory_tokens += t;
      }
    }

    const runtime_facts = context.runtime_facts ?? [];
    if (runtime_facts.length > 0) {
      const inner = [
        '以下为代码侧策略预取到的事实（优先级高于猜测）：',
        ...runtime_facts.map((item, idx) => `${idx + 1}. ${item}`),
      ].join('\n');
      const block = wrapInject('runtime_facts', inner);
      const t = estimateTokens(block);
      if (memory_tokens + t <= memory_budget) {
        memory_messages.push({ role: 'system', content: block });
        memory_tokens += t;
      }
    }

    const strongHistoryWindow = Math.max(2, Math.floor(policy.recent_turns * 0.6));
    const remainingForHistory = memory_budget - memory_tokens;
    const historyPicked: Array<{ role: 'user' | 'assistant'; content: string; t: number }> = [];
    let historyTokens = 0;
    for (let i = recent_messages.length - 1; i >= 0; i--) {
      const msg = recent_messages[i];
      const distanceFromLatest = recent_messages.length - 1 - i;
      const isOldHistory = distanceFromLatest >= strongHistoryWindow;
      const normalized = msg.content.replace(/\s+/g, ' ').trim();
      const clipped = normalized.length > 120 ? `${normalized.slice(0, 120)}...` : normalized;
      const content = isOldHistory ? clipped : normalized;
      const t = estimateTokens(content);
      if (historyTokens + t > remainingForHistory) break;
      if (msg.role !== 'user' && msg.role !== 'assistant') continue;
      historyPicked.push({ role: msg.role, content, t });
      historyTokens += t;
    }
    historyPicked.reverse();
    for (const row of historyPicked) {
      memory_messages.push({ role: row.role, content: row.content });
      memory_tokens += row.t;
    }
    // history_time_hints 已下线：不注入「用户@时间」列表；先后顺序须用 get_timeline 等工具取证。

    const user_tokens = estimateTokens(user_input);

    const messages: PromptMessage[] = [
      { role: 'system', content: stable_system_content },
      ...memory_messages,
      { role: 'system', content: current_time_block },
      { role: 'user', content: user_input },
    ];

    return {
      messages,
      token_usage: {
        system: system_tokens,
        memory: memory_tokens,
        user: user_tokens,
        total: system_tokens + memory_tokens + user_tokens,
      },
    };
  }
}

/** 与 build() 中 retrieval 块一致，供检索调试页展示「将注入的正文」 */
export function buildRetrievalMemoryBlock(retrieval_lines: string[]): string | null {
  if (retrieval_lines.length === 0) return null;
  const inner = [
    '以下是与当前问题语义相关的历史片段（可能来自其他会话），仅在确实相关时参考。',
    '引用时不要假装是「用户刚才说的」；跨会话内容用「你以前提到过」等表述。',
    ...retrieval_lines.map((item, idx) => `${idx + 1}. ${item}`),
  ].join('\n');
  return wrapInject('retrieval', inner);
}

/**
 * 在固定位置插入工具策略与运行时策略：
 * - `toolPolicy`：相对稳定，紧接首条 system（人格+引擎说明）。
 * - `运行时强约束`：由 `executeRuntimePolicy(本轮 user 文案, …)` 动态生成，随对话而变，
 *   故放在 **current_time 之后、本轮 user 之前**，避免打断「人格 + 工具纪律 + 记忆块 + 时间」的稳定前缀。
 */
export function mergeToolAndRuntimePolicyIntoMessages(
  messages: PromptMessage[],
  toolPolicyMessage: string,
  runtimePolicyMessage: string,
): PromptMessage[] {
  const out = [...messages];
  const run = runtimePolicyMessage.trim();
  if (out.length === 0) {
    const base: PromptMessage[] = [{ role: 'system', content: toolPolicyMessage }];
    if (run) base.push({ role: 'system', content: run });
    return base;
  }
  if (out[0]?.role !== 'system') {
    out.unshift({ role: 'system', content: toolPolicyMessage });
    if (run) insertRuntimeBeforeLastUser(out, run);
    return out;
  }
  out.splice(1, 0, { role: 'system', content: toolPolicyMessage });
  if (run) insertRuntimeBeforeLastUser(out, run);
  return out;
}

function insertRuntimeBeforeLastUser(out: PromptMessage[], run: string): void {
  const last = out.length - 1;
  if (last >= 0 && out[last]?.role === 'user') {
    out.splice(last, 0, { role: 'system', content: run });
  } else {
    out.push({ role: 'system', content: run });
  }
}
