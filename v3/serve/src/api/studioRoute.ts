import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../infra/database.js';
import { config } from '../config.js';
import type { ChatService } from '../app/chatService.js';
import type { IRecordRepo, IConversationRepo } from '../types.js';
import { TimelineRepo } from '../infra/timelineRepo.js';

export interface StudioRouteDeps {
  chatService: ChatService;
  recordRepo: IRecordRepo;
  conversationRepo: IConversationRepo;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function formatPreferenceLine(p: {
  topic: string;
  summary: string;
  memory_kind: string;
  why_context: string | null;
  how_to_apply: string | null;
}): string {
  const bits = [`[${p.memory_kind}] ${p.topic}: ${p.summary}`];
  if (p.why_context?.trim()) bits.push(`原因: ${p.why_context.trim()}`);
  if (p.how_to_apply?.trim()) bits.push(`应用: ${p.how_to_apply.trim()}`);
  return bits.join(' · ');
}

export function registerStudioRoutes(app: FastifyInstance, deps: StudioRouteDeps) {
  const timelineRepo = new TimelineRepo();

  app.get('/studio/vector-stats', async () => {
    const db = getDatabase();
    const row = db
      .prepare(
        `SELECT COUNT(*) AS cnt, MAX(dimension) AS dim, MAX(model) AS model FROM embeddings`,
      )
      .get() as { cnt: number; dim: number | null; model: string | null };
    return {
      embedding_count: row.cnt ?? 0,
      dimension: row.dim ?? config.embedding.dimension,
      embedding_model: config.embedding.model,
      fusion_metric: 'cosine + FTS5 bm25（融合见检索实验室）',
    };
  });

  app.post<{
    Body: { query: string; limit?: number; conversation_id?: string | null };
  }>(
    '/studio/vector-search',
    {
      schema: {
        body: {
          type: 'object',
          required: ['query'],
          properties: {
            query: { type: 'string', minLength: 1 },
            limit: { type: 'number' },
            conversation_id: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          },
        },
      },
    },
    async (request) => {
      const q = request.body.query.trim();
      const limit = Math.min(30, Math.max(1, request.body.limit ?? 12));
      const preview = await deps.chatService.retrievalDebugPreview({
        message: q,
        conversation_id: request.body.conversation_id ?? undefined,
      });
      const pipe = preview.pipeline;
      if (!pipe) {
        return { query: q, results: [] as unknown[], policy: preview.policy_snapshot };
      }
      const poolById = new Map(pipe.vector_pool.map((r) => [r.id, r]));
      const rows = pipe.fusion_ranked.slice(0, limit).map((r) => {
        const p = poolById.get(r.embedding_id);
        const previewText = p?.preview ?? '';
        const kindLabel = r.source_kind === 'turn' ? '轮次摘要' : '单条消息';
        const originZh =
          r.retrieval_origin === 'fts_only'
            ? '仅全文'
            : r.retrieval_origin === 'vector_only'
              ? '仅向量'
              : '向量+全文';
        return {
          id: r.embedding_id,
          type: `${originZh} · ${kindLabel}`,
          summary: previewText || `message_id=${r.message_id}`,
          scores: {
            vector: clamp01(r.vec_norm),
            typeWeight: r.source_kind === 'turn' ? 0.85 : 0.65,
            timeDecay: clamp01(p?.vec_decay ?? r.vec_decay),
            keywordBonus: clamp01(r.fts_norm),
            final: clamp01(r.fusion),
          },
          conversation_id: r.conversation_id,
          message_id: r.message_id,
          excluded_by_scope: p?.excluded_by_scope ?? false,
        };
      });
      return {
        query: q,
        query_effective: preview.query_text,
        conversation_id: preview.conversation_id,
        fusion_weights: pipe.fusion_weights,
        results: rows,
        policy: preview.policy_snapshot,
      };
    },
  );

  app.get('/studio/profile', async () => {
    const identity = deps.recordRepo.get_identity();
    const events = timelineRepo.list_recent_all(24);
    const db = getDatabase();
    const lastMsg = db
      .prepare(
        `SELECT MAX(created_at) AS t FROM messages WHERE role IN ('user','assistant')`,
      )
      .get() as { t: string | null };
    return {
      identity: identity ?? { name: '', notes: '', updated_at: null as string | null },
      last_message_at: lastMsg.t,
      recent_events: events.map((e) => ({
        id: e.id,
        created_at: e.created_at,
        event_type: e.event_type,
        content: e.content,
        conversation_id: e.conversation_id,
      })),
    };
  });

  app.put<{
    Body: { name?: string; notes?: string };
  }>(
    '/studio/profile',
    {
      schema: {
        body: {
          type: 'object',
          properties: { name: { type: 'string' }, notes: { type: 'string' } },
        },
      },
    },
    async (request) => {
      deps.recordRepo.set_identity({
        name: request.body.name ?? '',
        notes: request.body.notes ?? '',
      });
      return { ok: true, identity: deps.recordRepo.get_identity() };
    },
  );

  app.get('/studio/memory', async () => {
    const db = getDatabase();
    const prefRows = db
      .prepare(
        `SELECT id, topic, summary, memory_kind, why_context, how_to_apply
         FROM preferences
         WHERE superseded_by_id IS NULL
           AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))
         ORDER BY COALESCE(updated_at, created_at) DESC
         LIMIT 200`,
      )
      .all() as Array<{
      id: string;
      topic: string;
      summary: string;
      memory_kind: string;
      why_context: string | null;
      how_to_apply: string | null;
    }>;

    const requirements = prefRows
      .filter((r) =>
        ['project_context', 'interaction_feedback', 'reference_pointer'].includes(
          (r.memory_kind || '').toLowerCase(),
        ),
      )
      .map(formatPreferenceLine);

    const preferences = prefRows
      .filter((r) => (r.memory_kind || 'preference').toLowerCase() === 'preference')
      .map(formatPreferenceLine);

    const corrections = deps.recordRepo.list_corrections(100).map(
      (c) => `「${c.previous}」→「${c.correction}」${c.why_context ? `（${c.why_context}）` : ''}`,
    );

    const forbidden = deps.recordRepo.get_ignored_topics();

    return {
      requirements_text: requirements.length ? requirements.join('\n') : '（暂无）',
      preferences_text: preferences.length ? preferences.join('\n') : '（暂无）',
      corrections_text: corrections.length ? corrections.join('\n') : '（暂无）',
      forbidden_text: forbidden.length ? forbidden.join('\n') : '',
      /** 含 id，供 Studio 删除重复条等维护操作 */
      preferences_index: prefRows.map((r) => ({
        id: r.id,
        memory_kind: r.memory_kind,
        topic: r.topic,
        summary: r.summary,
        why_context: r.why_context,
        how_to_apply: r.how_to_apply,
      })),
    };
  });

  app.delete<{
    Params: { id: string };
  }>(
    '/studio/preferences/:id',
    {
      schema: {
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string', minLength: 1 } },
        },
      },
    },
    async (request, reply) => {
      const ok = deps.recordRepo.delete_preference(request.params.id);
      if (!ok) {
        return reply.status(404).send({ ok: false, error: 'NOT_FOUND' });
      }
      return { ok: true, id: request.params.id };
    },
  );

  app.put<{
    Body: { topics: string[] };
  }>(
    '/studio/memory/ignored-topics',
    {
      schema: {
        body: {
          type: 'object',
          required: ['topics'],
          properties: { topics: { type: 'array', items: { type: 'string' } } },
        },
      },
    },
    async (request) => {
      const topics = request.body.topics.map((t) => String(t).trim()).filter(Boolean);
      deps.recordRepo.set_ignored_topics(topics);
      return { ok: true, topics: deps.recordRepo.get_ignored_topics() };
    },
  );

  app.get<{
    Querystring: { limit?: number };
  }>('/studio/monitoring', async (request) => {
    const limit = Math.min(100, Math.max(1, Number(request.query.limit) || 40));
    const db = getDatabase();

    const assistantAgg = db
      .prepare(
        `SELECT COUNT(*) AS n, IFNULL(SUM(COALESCE(token_count, 0)), 0) AS out_sum
         FROM messages WHERE role = 'assistant'`,
      )
      .get() as { n: number; out_sum: number };

    const userN = (
      db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE role = 'user'`).get() as {
        n: number;
      }
    ).n;

    const emb = db
      .prepare(`SELECT COUNT(*) AS n FROM embeddings`)
      .get() as { n: number };

    const convN = db.prepare(`SELECT COUNT(*) AS n FROM conversations`).get() as { n: number };

    const rows = db
      .prepare(
        `SELECT m.id, m.conversation_id, m.created_at, m.token_count
         FROM messages m
         WHERE m.role = 'assistant'
         ORDER BY m.created_at DESC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      id: string;
      conversation_id: string;
      created_at: string;
      token_count: number | null;
    }>;

    const out: Array<{
      id: string;
      time: string;
      session: string;
      type: string;
      input: number;
      output: number;
      hit: number;
      miss: number;
      hitRate: number;
      inference: number;
      estimated: boolean;
    }> = [];

    for (const r of rows) {
      const prevUser = db
        .prepare(
          `SELECT LENGTH(content) AS chars FROM messages
           WHERE conversation_id = ? AND role = 'user' AND created_at <= ?
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(r.conversation_id, r.created_at) as { chars: number } | undefined;
      const inputEst = prevUser?.chars ? Math.round(prevUser.chars / 4) : 0;
      out.push({
        id: r.id,
        time: r.created_at,
        session: r.conversation_id.slice(0, 8),
        type: '助手回复',
        input: inputEst,
        output: r.token_count ?? 0,
        hit: 0,
        miss: 0,
        hitRate: 0,
        inference: 0,
        estimated: true,
      });
    }

    const totalOut = assistantAgg.out_sum;
    const cacheNote =
      '缓存命中/推理 token 需 LLM 原始 usage 落库后统计；当前输出列为库内 assistant.token_count，输入列为上一条用户消息长度/4 的粗估。';

    return {
      note: cacheNote,
      summary: {
        assistant_replies: assistantAgg.n,
        user_messages: userN,
        assistant_output_tokens: totalOut,
        embeddings_count: emb.n,
        conversations_count: convN,
      },
      rows: out,
    };
  });

  app.get<{
    Querystring: { limit?: number };
  }>('/studio/conversations-activity', async (request) => {
    const limit = Math.min(80, Math.max(1, Number(request.query.limit) || 30));
    return deps.conversationRepo.list(limit, 0).map((c) => ({
      id: c.id,
      path: c.title || '（无标题）',
      changes: c.message_count,
      lastModified: c.updated_at,
    }));
  });
}
