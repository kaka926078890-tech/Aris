import React, { useCallback, useEffect, useState } from "react";
import { FlaskConical, Play, Loader2 } from "lucide-react";

type FusionWeightsSource = "override" | "database" | "env";

type RetrievalOrigin = "fts_only" | "vector_only" | "vector_with_fts";

function originLabelZh(o: RetrievalOrigin): string {
  switch (o) {
    case "fts_only":
      return "仅全文(FTS5)";
    case "vector_only":
      return "仅向量";
    case "vector_with_fts":
      return "向量+全文";
  }
}

type Pipeline = {
  fusion_weights: { weight_fts: number; weight_vector: number };
  fusion_weights_source: FusionWeightsSource;
  vector_pool: Array<{
    id: string;
    cosine: number;
    vec_decay: number;
    conversation_id: string;
    source_kind: string;
    message_id: string;
    preview: string;
    excluded_by_scope: boolean;
  }>;
  fts_pool: Array<{
    message_id: string;
    bm25: number;
    fts_quality: number;
    fts_decay: number;
    preview: string;
    conversation_id: string;
  }>;
  fusion_ranked: Array<{
    sort_rank: number;
    source: string;
    retrieval_origin: RetrievalOrigin;
    embedding_id: string;
    fusion: number;
    vec_norm: number;
    fts_norm: number;
    vec_decay: number;
    fts_decay: number;
    source_kind: string;
    message_id: string;
    conversation_id: string;
  }>;
  selection_log: Array<{
    sort_rank: number;
    outcome: string;
    reason?: string;
    fusion?: number;
    injection_line?: string;
    source?: string;
    retrieval_origin?: RetrievalOrigin;
  }>;
  retrieval_lines: string[];
  injected_retrieval_block: string | null;
};

type DebugApiResponse = {
  query_text: string;
  conversation_id: string | null;
  exclude_current_conversation: boolean;
  retrieval: {
    lines: string[];
    debug: {
      candidates: number;
      candidates_after_scope_filter: number;
      dropped_current: number;
      dropped_dedup: number;
      selected: number;
      fts_raw_hits: number;
      fts_scoped_hits: number;
      fusion_weight_fts: number;
      fusion_weight_vector: number;
    };
  };
  policy_snapshot: {
    retrieval_enabled: boolean;
    top_k_turn: number;
    top_k_message: number;
    fts_enabled: boolean;
    fts_top_k: number;
    score_threshold: number;
  };
  pipeline: Pipeline | null;
};

export default function RetrievalDebugPanel() {
  const api_base_url = import.meta.env.VITE_API_BASE_URL || "/api";
  const [message, setMessage] = useState("");
  const [conversationId, setConversationId] = useState("");
  const [weightFts, setWeightFts] = useState(0.4);
  const [useWeightOverride, setUseWeightOverride] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DebugApiResponse | null>(null);

  const loadDefaultWeights = useCallback(async () => {
    try {
      const res = await fetch(`${api_base_url}/retrieval-fusion`);
      if (!res.ok) return;
      const j = (await res.json()) as {
        weight_fts: number;
        weight_vector: number;
      };
      setWeightFts(j.weight_fts);
    } catch {
      /* ignore */
    }
  }, [api_base_url]);

  useEffect(() => {
    void loadDefaultWeights();
  }, [loadDefaultWeights]);

  const runPreview = async () => {
    setError("");
    setLoading(true);
    setResult(null);
    try {
      const body: Record<string, unknown> = {
        message: message.trim(),
      };
      if (conversationId.trim()) body.conversation_id = conversationId.trim();
      if (useWeightOverride) {
        body.weight_fts = weightFts;
        body.weight_vector = Math.max(0, 1 - weightFts);
      }
      const res = await fetch(`${api_base_url}/retrieval/debug-preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const t = await res.text();
        throw new Error(t || String(res.status));
      }
      setResult((await res.json()) as DebugApiResponse);
    } catch (e) {
      setError(e instanceof Error ? e.message : "请求失败");
    } finally {
      setLoading(false);
    }
  };

  const p = result?.pipeline;

  return (
    <div className="h-full bg-paper text-ink overflow-y-auto scrollbar-none pt-24 pb-16 px-6">
      <div className="max-w-5xl mx-auto space-y-12">
        <header className="space-y-2">
          <div className="flex items-center gap-3">
            <FlaskConical size={28} className="text-ink/60" />
            <h2 className="text-3xl font-black tracking-tighter text-ink">检索实验室</h2>
          </div>
          <p className="text-sm text-ink/45 max-w-2xl leading-relaxed">
            输入当作「当前用户话」做 embedding + FTS5 混合检索（与真实进窗逻辑一致，含排除当前会话、配额与去重）。
            下方可临时改融合比例，仅本页请求生效；持久比例仍在「设置」里保存。
          </p>
        </header>

        <section className="space-y-6 border border-border-ink/20 rounded-2xl p-6 bg-mist/30">
          <label className="block space-y-2">
            <span className="text-[10px] font-black uppercase tracking-widest text-ink/35">
              模拟用户输入
            </span>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={4}
              placeholder="例如：我们上周说的 docker 最后怎么配的？"
              className="w-full rounded-xl border border-border-ink/30 bg-paper px-4 py-3 text-sm outline-none focus:border-ink/40 resize-y min-h-[100px]"
            />
          </label>

          <label className="block space-y-2">
            <span className="text-[10px] font-black uppercase tracking-widest text-ink/35">
              会话 ID（可选，用于「排除当前会话」语义；留空则用服务端当前会话）
            </span>
            <input
              value={conversationId}
              onChange={(e) => setConversationId(e.target.value)}
              placeholder="conv_xxx"
              className="w-full rounded-xl border border-border-ink/30 bg-paper px-4 py-2.5 text-sm outline-none focus:border-ink/40 font-mono"
            />
          </label>

          <div className="flex flex-wrap items-center gap-6">
            <label className="flex items-center gap-2 text-sm text-ink/70 cursor-pointer">
              <input
                type="checkbox"
                checked={useWeightOverride}
                onChange={(e) => setUseWeightOverride(e.target.checked)}
                className="accent-ink"
              />
              本请求临时指定 FTS 权重
            </label>
            {useWeightOverride ? (
              <div className="flex flex-1 min-w-[200px] flex-col gap-1 max-w-md">
                <div className="flex justify-between text-[10px] text-ink/40 uppercase font-bold tracking-widest">
                  <span>FTS</span>
                  <span>向量</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(weightFts * 100)}
                  onChange={(e) => setWeightFts(Number(e.target.value) / 100)}
                  className="w-full accent-ink"
                />
                <div className="text-xs font-mono text-ink/60">
                  FTS {weightFts.toFixed(2)} · 向量 {(1 - weightFts).toFixed(2)}
                </div>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            disabled={loading || !message.trim()}
            onClick={() => void runPreview()}
            className="inline-flex items-center gap-2 rounded-full bg-ink text-paper px-6 py-2.5 text-xs font-bold uppercase tracking-widest disabled:opacity-40"
          >
            {loading ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} />}
            运行检索预览
          </button>
          {error ? <p className="text-sm text-red-600/90">{error}</p> : null}
        </section>

        {result ? (
          <>
            {!result.policy_snapshot.retrieval_enabled ? (
              <p className="text-sm text-amber-800/90 bg-amber-500/10 border border-amber-600/20 rounded-xl px-4 py-3">
                当前环境已关闭记忆检索（<span className="font-mono">PROMPT_RETRIEVAL_ENABLED=false</span>
                ），以下为占位结果。
              </p>
            ) : null}
            <section className="space-y-3">
              <h3 className="text-[10px] font-black uppercase tracking-[0.3em] text-ink/25">
                解析后的查询文本
              </h3>
              <pre className="text-xs bg-mist/50 border border-border-ink/20 rounded-xl p-4 whitespace-pre-wrap break-words font-mono text-ink/80">
                {result.query_text}
              </pre>
              <p className="text-xs text-ink/45">
                会话：<span className="font-mono">{result.conversation_id ?? "null"}</span>
                {" · "}
                exclude_current_conversation=
                {String(result.exclude_current_conversation)}
              </p>
            </section>

            <section className="grid md:grid-cols-2 gap-6">
              <div className="space-y-2 border border-border-ink/15 rounded-xl p-4">
                <h3 className="text-[10px] font-black uppercase tracking-[0.3em] text-ink/25">
                  策略快照
                </h3>
                <pre className="text-xs font-mono text-ink/75 whitespace-pre-wrap">
                  {JSON.stringify(result.policy_snapshot, null, 2)}
                </pre>
              </div>
              <div className="space-y-2 border border-border-ink/15 rounded-xl p-4">
                <h3 className="text-[10px] font-black uppercase tracking-[0.3em] text-ink/25">
                  融合权重（本请求实际）
                </h3>
                {p ? (
                  <div className="text-sm space-y-1">
                    <p>
                      FTS <strong>{p.fusion_weights.weight_fts.toFixed(4)}</strong> · 向量{" "}
                      <strong>{p.fusion_weights.weight_vector.toFixed(4)}</strong>
                    </p>
                    <p className="text-ink/50 text-xs">
                      来源：<span className="font-mono">{p.fusion_weights_source}</span>
                      {p.fusion_weights_source === "override"
                        ? "（仅本次预览，不写库）"
                        : null}
                    </p>
                  </div>
                ) : null}
                <pre className="text-xs font-mono text-ink/60 mt-2">
                  {JSON.stringify(result.retrieval.debug, null, 2)}
                </pre>
              </div>
            </section>

            {p ? (
              <>
                <section className="rounded-xl border border-border-ink/15 bg-mist/20 p-4 text-xs text-ink/65 leading-relaxed space-y-1">
                  <p className="font-bold text-ink/80">来源图例（与注入行「来源:…」一致）</p>
                  <ul className="list-disc pl-4 space-y-1">
                    <li>
                      <strong>仅全文(FTS5)</strong>：仅出现在 FTS 候选、未单独占一条向量索引行（纯关键词路径）。
                    </li>
                    <li>
                      <strong>仅向量</strong>：来自向量库；该 message 未被本轮 FTS 命中（融合里 FTS 分支权重仍可能参与，但该维归一化后为 0）。
                    </li>
                    <li>
                      <strong>向量+全文</strong>：向量库行，且该 message_id 同时被 FTS5 命中（两路信号都参与融合分）。
                    </li>
                  </ul>
                </section>

                <section className="space-y-3">
                  <h3 className="text-[10px] font-black uppercase tracking-[0.3em] text-ink/25">
                    向量候选池（含被会话范围排除）
                  </h3>
                  <div className="overflow-x-auto border border-border-ink/15 rounded-xl">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-mist/60 text-ink/45 uppercase tracking-wider">
                        <tr>
                          <th className="p-2">id</th>
                          <th className="p-2">cos</th>
                          <th className="p-2">vec_decay</th>
                          <th className="p-2">kind</th>
                          <th className="p-2">排除?</th>
                          <th className="p-2">preview</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-ink/10">
                        {p.vector_pool.slice(0, 80).map((r) => (
                          <tr
                            key={r.id}
                            className={r.excluded_by_scope ? "bg-ink/[0.03] text-ink/40" : ""}
                          >
                            <td className="p-2 font-mono truncate max-w-[120px]">{r.id}</td>
                            <td className="p-2 font-mono">{r.cosine.toFixed(3)}</td>
                            <td className="p-2 font-mono">{r.vec_decay.toFixed(3)}</td>
                            <td className="p-2">{r.source_kind}</td>
                            <td className="p-2">{r.excluded_by_scope ? "是" : ""}</td>
                            <td className="p-2 text-ink/70 max-w-md truncate">{r.preview}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {p.vector_pool.length > 80 ? (
                      <p className="text-[10px] text-ink/35 p-2">仅显示前 80 条</p>
                    ) : null}
                  </div>
                </section>

                <section className="space-y-3">
                  <h3 className="text-[10px] font-black uppercase tracking-[0.3em] text-ink/25">
                    FTS 候选（去重后、已应用会话排除）
                  </h3>
                  <div className="overflow-x-auto border border-border-ink/15 rounded-xl">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-mist/60 text-ink/45 uppercase tracking-wider">
                        <tr>
                          <th className="p-2">message_id</th>
                          <th className="p-2">bm25</th>
                          <th className="p-2">fts_decay</th>
                          <th className="p-2">preview</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-ink/10">
                        {p.fts_pool.map((r) => (
                          <tr key={r.message_id}>
                            <td className="p-2 font-mono truncate max-w-[140px]">{r.message_id}</td>
                            <td className="p-2 font-mono">{r.bm25.toFixed(4)}</td>
                            <td className="p-2 font-mono">{r.fts_decay.toFixed(4)}</td>
                            <td className="p-2 text-ink/70 max-w-lg truncate">{r.preview}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className="space-y-3">
                  <h3 className="text-[10px] font-black uppercase tracking-[0.3em] text-ink/25">
                    融合排序（归一化后加权 fusion，降序）
                  </h3>
                  <div className="overflow-x-auto border border-border-ink/15 rounded-xl max-h-[360px] overflow-y-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 bg-mist z-10 text-ink/45 uppercase tracking-wider">
                        <tr>
                          <th className="p-2">#</th>
                          <th className="p-2">来源</th>
                          <th className="p-2">src</th>
                          <th className="p-2">fusion</th>
                          <th className="p-2">v_n</th>
                          <th className="p-2">f_n</th>
                          <th className="p-2">kind</th>
                          <th className="p-2">embedding_id</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-ink/10">
                        {p.fusion_ranked.slice(0, 100).map((r) => (
                          <tr key={`${r.sort_rank}-${r.embedding_id}`}>
                            <td className="p-2">{r.sort_rank}</td>
                            <td className="p-2 whitespace-nowrap text-ink/80">
                              {originLabelZh(r.retrieval_origin)}
                            </td>
                            <td className="p-2">{r.source}</td>
                            <td className="p-2 font-mono">{r.fusion.toFixed(4)}</td>
                            <td className="p-2 font-mono">{r.vec_norm.toFixed(4)}</td>
                            <td className="p-2 font-mono">{r.fts_norm.toFixed(4)}</td>
                            <td className="p-2">{r.source_kind}</td>
                            <td className="p-2 font-mono truncate max-w-[180px]">{r.embedding_id}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className="space-y-3">
                  <h3 className="text-[10px] font-black uppercase tracking-[0.3em] text-ink/25">
                    锁定过程（按融合序依次尝试）
                  </h3>
                  <ol className="space-y-2 text-sm border border-border-ink/15 rounded-xl p-4 max-h-[400px] overflow-y-auto">
                    {p.selection_log.map((s, i) => (
                      <li
                        key={i}
                        className={
                          s.outcome === "picked"
                            ? "text-ink border-l-2 border-ink pl-3"
                            : "text-ink/45 border-l-2 border-transparent pl-3"
                        }
                      >
                        <span className="font-mono text-[10px] mr-2">#{s.sort_rank}</span>
                        {s.retrieval_origin ? (
                          <span className="text-[10px] font-bold text-ink/50 mr-2">
                            [{originLabelZh(s.retrieval_origin)}]
                          </span>
                        ) : null}
                        <strong>{s.outcome}</strong>
                        {s.reason ? (
                          <span className="text-ink/40"> · {s.reason}</span>
                        ) : null}
                        {s.injection_line ? (
                          <pre className="mt-1 text-xs bg-paper/80 p-2 rounded whitespace-pre-wrap break-words">
                            {s.injection_line}
                          </pre>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                </section>

                <section className="space-y-3">
                  <h3 className="text-[10px] font-black uppercase tracking-[0.3em] text-ink/25">
                    最终注入块（retrieval；未模拟 memory token 预算裁剪）
                  </h3>
                  {p.injected_retrieval_block ? (
                    <pre className="text-xs bg-mist/50 border border-border-ink/20 rounded-xl p-4 whitespace-pre-wrap break-words font-mono text-ink/80 max-h-[480px] overflow-y-auto">
                      {p.injected_retrieval_block}
                    </pre>
                  ) : (
                    <p className="text-sm text-ink/45">无检索行，不注入。</p>
                  )}
                </section>
              </>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
