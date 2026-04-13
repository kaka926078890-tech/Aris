import React, { useCallback, useEffect, useState } from "react";
import { BarChart3, FileEdit, Search, Loader2 } from "lucide-react";
import { cn } from "@/src/lib/utils";
import { TokenStat } from "@/src/types";

type ConvActivity = {
  id: string;
  path: string;
  changes: number;
  lastModified: string;
};

type MonitoringPayload = {
  note: string;
  summary: {
    assistant_replies: number;
    user_messages: number;
    assistant_output_tokens: number;
    embeddings_count: number;
    conversations_count: number;
  };
  rows: Array<{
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
  }>;
};

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export default function MonitoringPanel(props: { apiBaseUrl: string }) {
  const [activeTab, setActiveTab] = useState<"tokens" | "files">("tokens");

  return (
    <div className="flex flex-col h-full bg-paper text-ink">
      <div className="flex items-center gap-1 p-3 bg-mist border-b border-border-ink">
        <button
          type="button"
          onClick={() => setActiveTab("tokens")}
          className={cn(
            "flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-bold uppercase tracking-tighter transition-all duration-200",
            activeTab === "tokens"
              ? "bg-ink text-white shadow-sm"
              : "text-gray-500 hover:text-ink hover:bg-paper border border-transparent hover:border-border-ink",
          )}
        >
          <BarChart3 size={14} />
          Token 统计
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("files")}
          className={cn(
            "flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-bold uppercase tracking-tighter transition-all duration-200",
            activeTab === "files"
              ? "bg-ink text-white shadow-sm"
              : "text-gray-500 hover:text-ink hover:bg-paper border border-transparent hover:border-border-ink",
          )}
        >
          <FileEdit size={14} />
          会话活动
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-8 scrollbar-thin">
        {activeTab === "tokens" ? (
          <TokenStats apiBaseUrl={props.apiBaseUrl} />
        ) : (
          <ConversationActivity apiBaseUrl={props.apiBaseUrl} />
        )}
      </div>
    </div>
  );
}

function TokenStats({ apiBaseUrl }: { apiBaseUrl: string }) {
  const [stats, setStats] = useState<TokenStat[]>([]);
  const [summary, setSummary] = useState<MonitoringPayload["summary"] | null>(null);
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [sessionFilter, setSessionFilter] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${apiBaseUrl}/studio/monitoring?limit=60`);
      if (!res.ok) return;
      const j = (await res.json()) as MonitoringPayload;
      setNote(j.note);
      setSummary(j.summary);
      setStats(
        j.rows.map((r) => ({
          id: r.id,
          time: r.time.length > 19 ? r.time.slice(0, 19).replace("T", " ") : r.time,
          session: r.session,
          type: r.type,
          input: r.input,
          output: r.output,
          hit: r.hit,
          miss: r.miss,
          hitRate: r.hitRate,
          inference: r.inference,
          estimated: r.estimated,
        })),
      );
    } catch {
      setStats([]);
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = sessionFilter.trim()
    ? stats.filter((r) => r.session.includes(sessionFilter.trim().toLowerCase()))
    : stats;

  const ratio =
    summary && summary.assistant_output_tokens + summary.user_messages > 0
      ? summary.assistant_output_tokens /
        Math.max(1, summary.assistant_output_tokens + summary.user_messages * 50)
      : 0;

  return (
    <div className="space-y-6">
      {note && (
        <p className="text-[10px] text-ink/40 leading-relaxed border border-border-ink/40 rounded-xl px-4 py-3 bg-mist/50">
          {note}
        </p>
      )}

      <div className="flex items-center gap-4 bg-mist p-4 rounded-2xl border border-border-ink shadow-sm">
        <div className="flex-1 relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={sessionFilter}
            onChange={(e) => setSessionFilter(e.target.value)}
            placeholder="按会话 ID 前缀筛选…"
            className="w-full bg-paper border border-border-ink rounded-xl pl-10 pr-4 py-2 text-sm focus:border-gray-400 transition-all outline-none"
          />
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="px-4 py-2 bg-paper hover:bg-mist border border-border-ink rounded-xl text-[10px] font-bold uppercase tracking-tighter transition-all"
        >
          刷新
        </button>
      </div>

      {loading ? (
        <p className="text-sm text-ink/30 inline-flex items-center gap-2">
          <Loader2 size={14} className="animate-spin" />
          加载统计…
        </p>
      ) : summary ? (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <SummaryCard
              label="助手回复条数"
              value={String(summary.assistant_replies)}
              icon={<BarChart3 size={14} className="text-ink" />}
            />
            <SummaryCard
              label="用户消息条数"
              value={String(summary.user_messages)}
              icon={<BarChart3 size={14} className="text-ink" />}
            />
            <SummaryCard
              label="助手 token_count 合计"
              value={formatCompact(summary.assistant_output_tokens)}
              icon={<BarChart3 size={14} className="text-ink" />}
            />
            <SummaryCard
              label="向量条数 / 会话数"
              value={`${summary.embeddings_count} / ${summary.conversations_count}`}
              icon={<BarChart3 size={14} className="text-ink" />}
            />
          </div>

          <div className="bg-mist p-6 rounded-2xl border border-border-ink shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-[9px] text-gray-400 uppercase font-bold tracking-widest">
                粗估：输出 / (输出+用户侧占位)
              </span>
              <span className="text-sm font-black text-ink">{(Math.min(0.99, ratio) * 100).toFixed(0)}%</span>
            </div>
            <div className="h-2 w-full bg-gray-200 rounded-full overflow-hidden flex">
              <div className="h-full bg-ink" style={{ width: `${Math.min(100, ratio * 100)}%` }} />
              <div className="h-full bg-gray-300" style={{ width: `${Math.max(0, 100 - ratio * 100)}%` }} />
            </div>
          </div>
        </>
      ) : null}

      <div className="bg-mist border border-border-ink rounded-2xl shadow-sm overflow-hidden">
        <div className="overflow-x-auto scrollbar-thin">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="bg-paper border-b border-border-ink">
                <th className="px-4 py-4 text-[9px] text-gray-400 uppercase font-bold tracking-widest">时间</th>
                <th className="px-4 py-4 text-[9px] text-gray-400 uppercase font-bold tracking-widest">会话</th>
                <th className="px-4 py-4 text-[9px] text-gray-400 uppercase font-bold tracking-widest">类型</th>
                <th className="px-4 py-4 text-[9px] text-gray-400 uppercase font-bold tracking-widest">输入(估)</th>
                <th className="px-4 py-4 text-[9px] text-gray-400 uppercase font-bold tracking-widest">输出</th>
                <th className="px-4 py-4 text-[9px] text-gray-400 uppercase font-bold tracking-widest">缓存</th>
                <th className="px-4 py-4 text-[9px] text-gray-400 uppercase font-bold tracking-widest">推理</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-ink">
              {filtered.map((row) => (
                <tr key={row.id} className="hover:bg-paper transition-colors">
                  <td className="px-4 py-4 text-gray-500 font-mono">{row.time}</td>
                  <td className="px-4 py-4 text-ink font-medium">{row.session}</td>
                  <td className="px-4 py-4">
                    <span className="px-2 py-0.5 rounded uppercase text-[9px] font-bold tracking-tighter bg-ink text-white">
                      {row.type}
                    </span>
                  </td>
                  <td className="px-4 py-4 text-ink">{row.input || "—"}</td>
                  <td className="px-4 py-4 text-ink">{row.output || "—"}</td>
                  <td className="px-4 py-4 text-ink/30">—</td>
                  <td className="px-4 py-4 text-ink/30">—</td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && !loading && (
            <p className="text-center text-sm text-ink/25 py-8">暂无助手消息记录</p>
          )}
        </div>
      </div>
    </div>
  );
}

function ConversationActivity({ apiBaseUrl }: { apiBaseUrl: string }) {
  const [rows, setRows] = useState<ConvActivity[]>([]);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${apiBaseUrl}/studio/conversations-activity?limit=40`);
        if (!res.ok) return;
        const j = (await res.json()) as ConvActivity[];
        if (!cancelled) setRows(Array.isArray(j) ? j : []);
      } catch {
        if (!cancelled) setRows([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl]);

  const filtered = q.trim()
    ? rows.filter((r) => r.path.toLowerCase().includes(q.trim().toLowerCase()) || r.id.includes(q.trim()))
    : rows;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4 bg-mist p-4 rounded-2xl border border-border-ink shadow-sm">
        <div className="flex-1 relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="标题或会话 ID 搜索…"
            className="w-full bg-paper border border-border-ink rounded-xl pl-10 pr-4 py-2 text-sm focus:border-gray-400 transition-all outline-none"
          />
        </div>
      </div>

      {loading ? (
        <p className="text-sm text-ink/30 inline-flex items-center gap-2">
          <Loader2 size={14} className="animate-spin" />
          加载会话…
        </p>
      ) : (
        <div className="bg-mist border border-border-ink rounded-2xl shadow-sm overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="bg-paper border-b border-border-ink">
                <th className="px-6 py-4 text-[9px] text-gray-400 uppercase font-bold tracking-widest">标题 / 预览</th>
                <th className="px-6 py-4 text-[9px] text-gray-400 uppercase font-bold tracking-widest">消息数</th>
                <th className="px-6 py-4 text-[9px] text-gray-400 uppercase font-bold tracking-widest">最近更新</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-ink">
              {filtered.map((row) => (
                <tr key={row.id} className="hover:bg-paper transition-colors">
                  <td className="px-6 py-4 text-ink font-medium max-w-md">
                    <div className="truncate">{row.path}</div>
                    <div className="text-[9px] font-mono text-ink/25 mt-1">{row.id}</div>
                  </td>
                  <td className="px-6 py-4">
                    <span className="px-3 py-1 bg-ink text-white rounded-lg text-[10px] font-bold uppercase tracking-tighter">
                      {row.changes}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-gray-500 font-mono">{row.lastModified}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && (
            <p className="text-center text-sm text-ink/25 py-8">暂无会话</p>
          )}
        </div>
      )}
    </div>
  );
}

function SummaryCard({ label, value, icon }: { label: string; value: string; icon: React.ReactNode }) {
  return (
    <div className="bg-mist p-6 rounded-2xl border border-border-ink shadow-sm space-y-3 hover:border-gray-400 transition-all group">
      <div className="flex items-center justify-between">
        <span className="text-[9px] text-gray-400 uppercase font-bold tracking-widest">{label}</span>
        {icon}
      </div>
      <div className="text-lg font-black text-ink">{value}</div>
    </div>
  );
}
