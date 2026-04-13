import type {
  IEmbeddingClient,
  IMessageRepo,
  IVectorStore,
  PromptPolicyConfig,
  VectorMeta,
} from '../types.js';
import { searchMessagesFts } from '../infra/messageFts.js';
import {
  getRetrievalFusionWeightsEffective,
  getRetrievalFusionWeightsRawFromDb,
} from '../infra/retrievalFusionSettingsRepo.js';
import { config } from '../config.js';
import { buildRetrievalMemoryBlock } from './promptBuilder.js';

/** 本条进入最终列表时的「主来源」：全文仅 FTS；向量=仅余弦；向量+全文=余弦行且该 message 也被 FTS 命中 */
export type RetrievalOrigin = 'fts_only' | 'vector_only' | 'vector_with_fts';

export interface RetrievalHitDebug {
  scope: 'current' | 'cross';
  kind: 'turn' | 'message';
  score: number;
  text_preview: string;
  conversation_id: string;
  message_id: string;
  retrieval_origin: RetrievalOrigin;
  /** 未截断正文，供 search_memories 工具返回 */
  full_text: string;
}

export interface HybridRetrievalDebug {
  candidates: number;
  candidates_after_scope_filter: number;
  dropped_current: number;
  dropped_dedup: number;
  selected: number;
  selected_turn: number;
  selected_message: number;
  hits: RetrievalHitDebug[];
  fts_raw_hits: number;
  fts_scoped_hits: number;
  fusion_weight_fts: number;
  fusion_weight_vector: number;
}

export type FusionWeightsSource = 'override' | 'database' | 'env';

export interface HybridPipelineVectorRow {
  id: string;
  cosine: number;
  vec_decay: number;
  conversation_id: string;
  source_kind: 'message' | 'turn';
  message_id: string;
  preview: string;
  excluded_by_scope: boolean;
}

export interface HybridPipelineFtsRow {
  message_id: string;
  conversation_id: string;
  bm25: number;
  fts_quality: number;
  fts_decay: number;
  preview: string;
}

export interface HybridPipelineFusionRow {
  sort_rank: number;
  source: 'vector' | 'fts_only';
  /** 与 RetrievalHitDebug.retrieval_origin 一致 */
  retrieval_origin: RetrievalOrigin;
  embedding_id: string;
  message_id: string;
  conversation_id: string;
  source_kind: 'message' | 'turn';
  vec_decay: number;
  fts_decay: number;
  vec_norm: number;
  fts_norm: number;
  fusion: number;
}

export interface HybridPipelineSelectionEntry {
  sort_rank: number;
  outcome: 'picked' | 'skipped';
  reason?:
    | 'turn_quota'
    | 'message_quota'
    | 'empty_text'
    | 'ignored_topic'
    | 'duplicate_text'
    | 'history_dedup'
    | 'budget_filled';
  embedding_id?: string;
  message_id?: string;
  source?: 'vector' | 'fts_only';
  retrieval_origin?: RetrievalOrigin;
  fusion?: number;
  injection_line?: string;
}

export interface HybridPipelineDebug {
  fusion_weights: { weight_fts: number; weight_vector: number };
  fusion_weights_source: FusionWeightsSource;
  vector_pool: HybridPipelineVectorRow[];
  fts_pool: HybridPipelineFtsRow[];
  fusion_ranked: HybridPipelineFusionRow[];
  selection_log: HybridPipelineSelectionEntry[];
  retrieval_lines: string[];
  /** 与 PromptBuilder 一致的 retrieval 注入块（未做 memory token 预算裁剪） */
  injected_retrieval_block: string | null;
}

export interface HybridRetrievalResult {
  lines: string[];
  debug: HybridRetrievalDebug;
  pipeline?: HybridPipelineDebug;
}

type VectorItem = { id: string; score: number; metadata: VectorMeta };

type PendingRow =
  | {
      source: 'vector';
      item: VectorItem;
      vecDecay: number;
      ftsDecay: number;
    }
  | {
      source: 'fts_only';
      message_id: string;
      conversation_id: string;
      content: string;
      created_at: string;
      vecDecay: number;
      ftsDecay: number;
    };

type RankedRow = PendingRow & {
  fusion: number;
  vecNorm: number;
  ftsNorm: number;
};

function retrievalOrigin(r: RankedRow): RetrievalOrigin {
  if (r.source === 'fts_only') return 'fts_only';
  return r.ftsDecay > 0 ? 'vector_with_fts' : 'vector_only';
}

/** 注入行里用的短标签（省 token） */
function retrievalOriginTagZh(o: RetrievalOrigin): string {
  switch (o) {
    case 'fts_only':
      return '全文';
    case 'vector_only':
      return '向量';
    case 'vector_with_fts':
      return '向量+全文';
  }
}

function retrievalScoreWithDecay(
  score: number,
  createdAt: string | undefined,
  lambdaPerDay: number,
): number {
  if (!lambdaPerDay || lambdaPerDay <= 0 || !createdAt) return score;
  const days = (Date.now() - new Date(createdAt).getTime()) / 86_400_000;
  if (days <= 0) return score;
  return score * Math.exp(-days * lambdaPerDay);
}

export function normalizeForDedup(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/[\u201c\u201d"']/g, '')
    .replace(/[，。！？、,.!?;；:：\-—]/g, '')
    .trim()
    .toLowerCase();
}

function minMaxNorm(values: number[]): number[] {
  if (values.length === 0) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (max - min < 1e-12) {
    return values.map((v) => (v > 0 ? 1 : 0));
  }
  return values.map((v) => (v - min) / (max - min));
}

function normalizeFusionPair(wf: number, wv: number): {
  weight_fts: number;
  weight_vector: number;
} {
  const a = Math.max(0, wf);
  const b = Math.max(0, wv);
  const s = a + b;
  if (s <= 1e-9) {
    return {
      weight_fts: config.prompt.retrieval.fusion_weight_fts,
      weight_vector: config.prompt.retrieval.fusion_weight_vector,
    };
  }
  return { weight_fts: a / s, weight_vector: b / s };
}

function resolveFusionWeights(override?: {
  weight_fts: number;
  weight_vector: number;
} | null): {
  weights: { weight_fts: number; weight_vector: number };
  source: FusionWeightsSource;
} {
  if (
    override &&
    Number.isFinite(override.weight_fts) &&
    Number.isFinite(override.weight_vector)
  ) {
    return {
      weights: normalizeFusionPair(override.weight_fts, override.weight_vector),
      source: 'override',
    };
  }
  if (getRetrievalFusionWeightsRawFromDb() !== null) {
    return {
      weights: getRetrievalFusionWeightsEffective(),
      source: 'database',
    };
  }
  return {
    weights: getRetrievalFusionWeightsEffective(),
    source: 'env',
  };
}

function emptyDebug(): HybridRetrievalDebug {
  return {
    candidates: 0,
    candidates_after_scope_filter: 0,
    dropped_current: 0,
    dropped_dedup: 0,
    selected: 0,
    selected_turn: 0,
    selected_message: 0,
    hits: [],
    fts_raw_hits: 0,
    fts_scoped_hits: 0,
    fusion_weight_fts: 0,
    fusion_weight_vector: 0,
  };
}

export function emptyHybridRetrievalResult(): HybridRetrievalResult {
  return { lines: [], debug: emptyDebug() };
}

export async function runHybridRetrieval(args: {
  queryText: string;
  currentConversationId: string;
  policy: PromptPolicyConfig;
  embeddingClient: IEmbeddingClient;
  vectorStore: IVectorStore;
  messageRepo: IMessageRepo;
  excludeCurrentConversation: boolean;
  ignoredTopicKeys: string[];
  applyTurnMessageQuota: boolean;
  maxPick: number;
  /** 仅此请求使用，不写库 */
  fusionWeightsOverride?: { weight_fts: number; weight_vector: number } | null;
  collectPipeline?: boolean;
}): Promise<HybridRetrievalResult> {
  const {
    queryText,
    currentConversationId,
    policy,
    embeddingClient,
    vectorStore,
    messageRepo,
    excludeCurrentConversation,
    ignoredTopicKeys,
    applyTurnMessageQuota,
    maxPick,
    fusionWeightsOverride,
    collectPipeline,
  } = args;
  const ret = policy.retrieval;

  if (!ret.enabled || !queryText.trim()) {
    return { lines: [], debug: emptyDebug() };
  }

  const { vectors } = await embeddingClient.embed([queryText]);
  const queryVector = vectors[0];
  if (!queryVector) {
    return { lines: [], debug: emptyDebug() };
  }

  const topKTurn = Math.max(0, ret.top_k_turn);
  const topKMessage = Math.max(0, ret.top_k_message);
  const totalTarget = Math.max(0, Math.floor(maxPick));
  if (totalTarget <= 0) {
    return { lines: [], debug: emptyDebug() };
  }

  const { weights, source: fusionWeightsSource } = resolveFusionWeights(
    fusionWeightsOverride ?? null,
  );
  const lambda = ret.time_decay_per_day;

  const candidates = await vectorStore.query(
    queryVector,
    Math.max(totalTarget * 4, 20),
    ret.score_threshold,
  );

  let droppedCurrent = 0;
  const scopedVec = candidates.filter((item) => {
    if (!excludeCurrentConversation) return true;
    const isCurrent = item.metadata.conversation_id === currentConversationId;
    if (isCurrent) droppedCurrent += 1;
    return !isCurrent;
  });

  const ftsByMessageId = new Map<string, number>();
  const ftsBestRows = new Map<
    string,
    {
      ftsDecay: number;
      bm25: number;
      conversation_id: string;
      content: string;
      created_at: string;
    }
  >();
  let ftsRaw = 0;
  if (ret.fts_enabled) {
    const ftsHits = searchMessagesFts(queryText, ret.fts_top_k);
    ftsRaw = ftsHits.length;
    for (const h of ftsHits) {
      if (excludeCurrentConversation && h.conversation_id === currentConversationId) {
        continue;
      }
      const quality = -h.bm25;
      const decayed = retrievalScoreWithDecay(quality, h.created_at, lambda);
      const prev = ftsByMessageId.get(h.message_id);
      if (prev === undefined || decayed > prev) {
        ftsByMessageId.set(h.message_id, decayed);
        ftsBestRows.set(h.message_id, {
          ftsDecay: decayed,
          bm25: h.bm25,
          conversation_id: h.conversation_id,
          content: h.content,
          created_at: h.created_at,
        });
      }
    }
  }
  const ftsScoped = ftsBestRows.size;

  const vecMessageIds = new Set(
    scopedVec.map((v) => v.metadata.message_id).filter(Boolean),
  );

  const rows: PendingRow[] = [];

  for (const item of scopedVec) {
    const vecDecay = retrievalScoreWithDecay(
      item.score,
      item.metadata.source_created_at,
      lambda,
    );
    const ftsDecay = ftsByMessageId.get(item.metadata.message_id) ?? 0;
    rows.push({ source: 'vector', item, vecDecay, ftsDecay });
  }

  if (ret.fts_enabled) {
    for (const [message_id, h] of ftsBestRows) {
      if (vecMessageIds.has(message_id)) continue;
      rows.push({
        source: 'fts_only',
        message_id,
        conversation_id: h.conversation_id,
        content: h.content,
        created_at: h.created_at,
        vecDecay: 0,
        ftsDecay: h.ftsDecay,
      });
    }
  }

  const vecVals = rows.map((r) => r.vecDecay);
  const ftsVals = rows.map((r) => r.ftsDecay);
  const vecN = minMaxNorm(vecVals);
  const ftsN = minMaxNorm(ftsVals);

  const ranked: RankedRow[] = rows.map((r, i) => {
    const fusion =
      weights.weight_vector * vecN[i]! + weights.weight_fts * ftsN[i]!;
    return {
      ...r,
      fusion,
      vecNorm: vecN[i]!,
      ftsNorm: ftsN[i]!,
    } as RankedRow;
  });
  ranked.sort((a, b) => b.fusion - a.fusion);

  const picked: string[] = [];
  const hits: RetrievalHitDebug[] = [];
  const seenTexts = new Set<string>();
  let droppedDedup = 0;
  let turnCount = 0;
  let messageCount = 0;

  const historyRows = currentConversationId
    ? messageRepo.find_by_conversation(
        currentConversationId,
        policy.recent_turns * 2,
      )
    : [];
  const historyDedupSet = new Set<string>();
  for (const row of historyRows) {
    const norm = normalizeForDedup(row.content);
    if (norm) historyDedupSet.add(norm);
  }

  const toItem = (r: RankedRow): VectorItem => {
    if (r.source === 'vector') return r.item;
    return {
      id: `fts:${r.message_id}`,
      score: r.fusion,
      metadata: {
        message_id: r.message_id,
        conversation_id: r.conversation_id,
        source_kind: 'message',
        source_text: r.content,
        source_created_at: r.created_at,
      },
    };
  };

  const selectionLog: HybridPipelineSelectionEntry[] = [];
  let sortRank = 0;

  for (const r of ranked) {
    sortRank += 1;
    const item = toItem(r);
    const ro = retrievalOrigin(r);
    const baseLog: HybridPipelineSelectionEntry = {
      sort_rank: sortRank,
      outcome: 'skipped',
      embedding_id: item.id,
      message_id: item.metadata.message_id,
      source: r.source,
      retrieval_origin: ro,
      fusion: Number(r.fusion.toFixed(6)),
    };

    if (applyTurnMessageQuota) {
      if (item.metadata.source_kind === 'turn' && turnCount >= topKTurn) {
        if (collectPipeline) {
          selectionLog.push({ ...baseLog, reason: 'turn_quota' });
        }
        continue;
      }
      if (item.metadata.source_kind === 'message' && messageCount >= topKMessage) {
        if (collectPipeline) {
          selectionLog.push({ ...baseLog, reason: 'message_quota' });
        }
        continue;
      }
    }
    const rawText = item.metadata.source_text?.trim();
    if (!rawText) {
      if (collectPipeline) selectionLog.push({ ...baseLog, reason: 'empty_text' });
      continue;
    }
    if (ignoredTopicKeys.length) {
      const normText = normalizeForDedup(rawText);
      if (
        normText &&
        ignoredTopicKeys.some((k) => k && normText.includes(k))
      ) {
        if (collectPipeline) {
          selectionLog.push({ ...baseLog, reason: 'ignored_topic' });
        }
        continue;
      }
    }
    if (seenTexts.has(rawText)) {
      if (collectPipeline) {
        selectionLog.push({ ...baseLog, reason: 'duplicate_text' });
      }
      continue;
    }
    const dedupKey = normalizeForDedup(rawText);
    if (dedupKey && historyDedupSet.has(dedupKey)) {
      droppedDedup += 1;
      if (collectPipeline) {
        selectionLog.push({ ...baseLog, reason: 'history_dedup' });
      }
      continue;
    }
    const clipped =
      rawText.length > 280 ? `${rawText.slice(0, 280)}...` : rawText;
    const scopeLabel =
      item.metadata.conversation_id === currentConversationId
        ? '当前会话'
        : '跨会话';
    const scope = item.metadata.conversation_id === currentConversationId
      ? 'current'
      : 'cross';
    const kindLabel =
      item.metadata.source_kind === 'turn' ? '对话片段' : '单条消息';
    const kind = item.metadata.source_kind === 'turn' ? 'turn' : 'message';
    const scoreLabel = Number(r.fusion.toFixed(3));
    const originTag = retrievalOriginTagZh(ro);
    const line = `[${scopeLabel}/${kindLabel}/来源:${originTag}/mix:${scoreLabel}] ${clipped}`;
    picked.push(line);
    hits.push({
      scope,
      kind,
      score: scoreLabel,
      text_preview: clipped,
      conversation_id: item.metadata.conversation_id,
      message_id: item.metadata.message_id,
      retrieval_origin: ro,
      full_text: rawText,
    });
    if (collectPipeline) {
      selectionLog.push({
        sort_rank: sortRank,
        outcome: 'picked',
        embedding_id: item.id,
        message_id: item.metadata.message_id,
        source: r.source,
        retrieval_origin: ro,
        fusion: scoreLabel,
        injection_line: line,
      });
    }
    seenTexts.add(rawText);
    if (item.metadata.source_kind === 'turn') turnCount += 1;
    if (item.metadata.source_kind === 'message') messageCount += 1;
    if (picked.length >= totalTarget) {
      if (collectPipeline && sortRank < ranked.length) {
        // 标记后续因已满未再尝试的项可选；此处不逐条写 budget_filled
      }
      break;
    }
  }

  const debug: HybridRetrievalDebug = {
    candidates: candidates.length,
    candidates_after_scope_filter: scopedVec.length,
    dropped_current: droppedCurrent,
    dropped_dedup: droppedDedup,
    selected: picked.length,
    selected_turn: turnCount,
    selected_message: messageCount,
    hits,
    fts_raw_hits: ftsRaw,
    fts_scoped_hits: ftsScoped,
    fusion_weight_fts: weights.weight_fts,
    fusion_weight_vector: weights.weight_vector,
  };

  let pipeline: HybridPipelineDebug | undefined;
  if (collectPipeline) {
    const vector_pool: HybridPipelineVectorRow[] = candidates.map((c) => {
      const excluded =
        excludeCurrentConversation &&
        c.metadata.conversation_id === currentConversationId;
      const vecDecay = retrievalScoreWithDecay(
        c.score,
        c.metadata.source_created_at,
        lambda,
      );
      return {
        id: c.id,
        cosine: c.score,
        vec_decay: vecDecay,
        conversation_id: c.metadata.conversation_id,
        source_kind: c.metadata.source_kind,
        message_id: c.metadata.message_id,
        preview: (c.metadata.source_text || '').replace(/\s+/g, ' ').slice(0, 120),
        excluded_by_scope: excluded,
      };
    });

    const fts_pool: HybridPipelineFtsRow[] = [];
    for (const [message_id, row] of ftsBestRows) {
      fts_pool.push({
        message_id,
        conversation_id: row.conversation_id,
        bm25: row.bm25,
        fts_quality: -row.bm25,
        fts_decay: row.ftsDecay,
        preview: row.content.replace(/\s+/g, ' ').slice(0, 120),
      });
    }

    const fusion_ranked: HybridPipelineFusionRow[] = ranked.map((r, i) => {
      const it = toItem(r);
      return {
        sort_rank: i + 1,
        source: r.source,
        retrieval_origin: retrievalOrigin(r),
        embedding_id: it.id,
        message_id: it.metadata.message_id,
        conversation_id: it.metadata.conversation_id,
        source_kind: it.metadata.source_kind,
        vec_decay: r.vecDecay,
        fts_decay: r.ftsDecay,
        vec_norm: r.vecNorm,
        fts_norm: r.ftsNorm,
        fusion: r.fusion,
      };
    });

    pipeline = {
      fusion_weights: weights,
      fusion_weights_source: fusionWeightsSource,
      vector_pool,
      fts_pool,
      fusion_ranked,
      selection_log: selectionLog,
      retrieval_lines: picked,
      injected_retrieval_block: buildRetrievalMemoryBlock(picked),
    };
  }

  return {
    lines: picked,
    debug,
    pipeline,
  };
}
