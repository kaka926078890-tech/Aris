import React, { useCallback, useEffect, useState } from "react";
import { Search, Loader2 } from "lucide-react";
import { motion } from "motion/react";
import { VectorResult } from "@/src/types";

type VectorStats = {
  embedding_count: number;
  dimension: number;
  embedding_model: string;
  fusion_metric: string;
};

type VectorSearchRow = VectorResult & {
  conversation_id?: string;
  message_id?: string;
  excluded_by_scope?: boolean;
};

export default function VectorDBPanel(props: {
  apiBaseUrl: string;
  conversationId: string | null;
}) {
  const { apiBaseUrl, conversationId } = props;
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(12);
  const [results, setResults] = useState<VectorSearchRow[]>([]);
  const [stats, setStats] = useState<VectorStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingStats, setLoadingStats] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${apiBaseUrl}/studio/vector-stats`);
        if (!res.ok) return;
        const j = (await res.json()) as VectorStats;
        if (!cancelled) setStats(j);
      } catch {
        /* ignore */
      } finally {
        if (!cancelled) setLoadingStats(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl]);

  const runSearch = useCallback(async () => {
    const q = query.trim();
    if (!q) {
      setError("请输入检索内容");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`${apiBaseUrl}/studio/vector-search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: q,
          limit,
          conversation_id: conversationId,
        }),
      });
      if (!res.ok) {
        const t = await res.text();
        throw new Error(t || `HTTP ${res.status}`);
      }
      const j = (await res.json()) as { results: VectorSearchRow[] };
      setResults(Array.isArray(j.results) ? j.results : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "检索失败");
      setResults([]);
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, conversationId, limit, query]);

  return (
    <div className="h-full bg-paper text-ink overflow-y-auto scrollbar-none pt-24 pb-12 px-6">
      <div className="max-w-2xl mx-auto space-y-16">
        <header className="space-y-8">
          <div className="space-y-1">
            <h2 className="text-2xl font-black tracking-tighter text-ink">Vector DB</h2>
            <p className="text-[10px] text-ink/20 uppercase font-bold tracking-[0.2em]">
              Semantic Retrieval Engine
            </p>
          </div>

          {!loadingStats && stats && (
            <p className="text-[11px] text-ink/40 leading-relaxed">
              库内向量{" "}
              <span className="text-ink/70 font-mono">{stats.embedding_count}</span> 条 ·
              维度 <span className="text-ink/70 font-mono">{stats.dimension}</span> · 嵌入模型{" "}
              <span className="text-ink/70">{stats.embedding_model}</span>
              <span className="block mt-1 text-ink/25">{stats.fusion_metric}</span>
            </p>
          )}

          <div className="space-y-6">
            <div className="relative group">
              <Search
                size={18}
                className="absolute left-0 top-1/2 -translate-y-1/2 text-ink/10 group-focus-within:text-ink/40 transition-colors"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void runSearch();
                }}
                placeholder="输入查询，回车或点击检索（走与检索实验室相同的混合流水线）"
                className="w-full bg-transparent border-b border-border-ink/50 pl-8 py-4 text-sm focus:border-ink transition-all outline-none placeholder:text-ink/10"
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <button
                type="button"
                onClick={() => void runSearch()}
                disabled={loading}
                className="text-[10px] font-black uppercase tracking-widest text-ink bg-ink/5 hover:bg-ink/10 px-4 py-2 rounded-full border border-border-ink disabled:opacity-40"
              >
                {loading ? (
                  <span className="inline-flex items-center gap-2">
                    <Loader2 size={12} className="animate-spin" />
                    检索中
                  </span>
                ) : (
                  "检索"
                )}
              </button>
              <div className="flex items-center gap-2">
                <span className="text-[9px] font-black uppercase tracking-widest text-ink/10">
                  Limit
                </span>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={limit}
                  onChange={(e) => setLimit(Math.min(30, Math.max(1, parseInt(e.target.value, 10) || 12)))}
                  className="w-10 bg-transparent border-none text-[10px] font-mono text-ink/40 focus:ring-0 p-0 text-center"
                />
              </div>
            </div>
            {error && <p className="text-xs text-red-500/90">{error}</p>}
          </div>
        </header>

        <div className="space-y-12">
          {results.length === 0 && !loading && (
            <p className="text-sm text-ink/30">
              尚无结果：输入查询并检索后，此处展示与当前配置一致的向量/全文融合排序条目。
            </p>
          )}
          {results.map((res) => (
            <motion.div
              key={res.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className="group space-y-4"
            >
              <div className="flex items-start justify-between gap-6">
                <div className="flex-1 space-y-3">
                  <div className="flex items-center gap-3 flex-wrap">
                    <span className="text-[9px] font-black uppercase tracking-[0.2em] text-ink/20">
                      {res.type}
                    </span>
                    <div className="w-1 h-1 bg-ink/5 rounded-full shrink-0" />
                    <span className="text-[9px] font-mono text-ink/5 break-all">ID: {res.id}</span>
                    {res.excluded_by_scope && (
                      <span className="text-[8px] text-amber-600/90 uppercase font-bold">
                        已按策略排除当前会话
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-ink/60 leading-relaxed group-hover:text-ink transition-colors break-words">
                    {res.summary}
                  </p>
                </div>
                <div className="flex flex-col items-end shrink-0">
                  <span className="text-xl font-black text-ink/80 leading-none">
                    {(res.scores.final * 100).toFixed(0)}
                  </span>
                  <span className="text-[8px] font-black uppercase tracking-widest text-ink/10 mt-1">
                    Fusion
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-8 pt-4 border-t border-border-ink/5 opacity-40 group-hover:opacity-100 transition-opacity">
                <ScoreItem label="Vec N." value={res.scores.vector} />
                <ScoreItem label="Kind" value={res.scores.typeWeight} />
                <ScoreItem label="Decay" value={res.scores.timeDecay} />
                <ScoreItem label="FTS N." value={res.scores.keywordBonus} />
              </div>
            </motion.div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ScoreItem({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col">
      <span className="text-[9px] text-gray-400 uppercase font-bold mb-1.5">{label}</span>
      <div className="flex items-center gap-2">
        <div className="flex-1 h-1 bg-gray-200 rounded-full overflow-hidden">
          <motion.div
            initial={{ width: 0 }}
            animate={{ width: `${Math.min(100, value * 100)}%` }}
            className="h-full bg-ink"
          />
        </div>
        <span className="text-[9px] font-mono text-gray-500">{value.toFixed(2)}</span>
      </div>
    </div>
  );
}
