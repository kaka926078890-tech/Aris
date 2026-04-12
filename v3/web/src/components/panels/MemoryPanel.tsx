import React, { useCallback, useEffect, useState } from "react";
import { Save, Info, FileText, AlertTriangle, Heart, Ban, Loader2 } from "lucide-react";
import { cn } from "@/src/lib/utils";

type Tab = "requirements" | "corrections" | "preferences" | "forbidden";

export default function MemoryPanel(props: { apiBaseUrl: string }) {
  const { apiBaseUrl } = props;
  const [activeTab, setActiveTab] = useState<Tab>("requirements");
  const [content, setContent] = useState({
    requirements: "",
    corrections: "",
    preferences: "",
    forbidden: "",
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`${apiBaseUrl}/studio/memory`);
      if (!res.ok) throw new Error(await res.text());
      const j = (await res.json()) as {
        requirements_text: string;
        corrections_text: string;
        preferences_text: string;
        forbidden_text: string;
      };
      setContent({
        requirements: j.requirements_text,
        corrections: j.corrections_text,
        preferences: j.preferences_text,
        forbidden: j.forbidden_text,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl]);

  useEffect(() => {
    void load();
  }, [load]);

  const tabs = [
    { id: "requirements" as const, label: "用户要求", icon: <FileText size={14} />, desc: "project_context / interaction_feedback / reference_pointer 等条目（活跃、未过期）。" },
    { id: "corrections" as const, label: "纠错记录", icon: <AlertTriangle size={14} />, desc: "corrections 表中的纠错（只读汇总）。" },
    { id: "preferences" as const, label: "用户喜好", icon: <Heart size={14} />, desc: "memory_kind=preference 的偏好（只读汇总）。" },
    { id: "forbidden" as const, label: "禁止用语", icon: <Ban size={14} />, desc: "忽略主题列表：每行一条，可保存到 settings。" },
  ];

  const handleSave = async () => {
    if (activeTab !== "forbidden") return;
    setSaving(true);
    setError("");
    try {
      const topics = content.forbidden
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch(`${apiBaseUrl}/studio/memory/ignored-topics`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topics }),
      });
      if (!res.ok) throw new Error(await res.text());
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="h-full bg-paper text-ink overflow-y-auto scrollbar-none pt-24 pb-12 px-6">
      <div className="max-w-2xl mx-auto space-y-16">
        <header className="space-y-8">
          <div className="space-y-1">
            <h2 className="text-2xl font-black tracking-tighter text-ink">Memory</h2>
            <p className="text-[10px] text-ink/20 uppercase font-bold tracking-[0.2em]">
              Long-term Context & Constraints
            </p>
          </div>

          <div className="flex items-center gap-6 overflow-x-auto scrollbar-none pb-2">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "text-[10px] font-black uppercase tracking-widest transition-all whitespace-nowrap",
                  activeTab === tab.id
                    ? "text-ink border-b-2 border-ink pb-1"
                    : "text-ink/20 hover:text-ink/40",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </header>

        <div className="space-y-12">
          {error && (
            <p className="text-xs text-amber-700/90 bg-amber-500/5 border border-amber-500/20 rounded-xl px-4 py-3">
              {error}
            </p>
          )}

          <div className="flex items-start gap-4 opacity-40 hover:opacity-100 transition-opacity">
            <Info size={14} className="text-ink mt-0.5 shrink-0" />
            <p className="text-[11px] text-ink leading-relaxed font-medium">
              {tabs.find((t) => t.id === activeTab)?.desc}
            </p>
          </div>

          <div className="space-y-8">
            {loading ? (
              <p className="text-sm text-ink/30 inline-flex items-center gap-2">
                <Loader2 size={14} className="animate-spin" />
                从数据库加载…
              </p>
            ) : (
              <textarea
                value={content[activeTab]}
                onChange={(e) => setContent({ ...content, [activeTab]: e.target.value })}
                readOnly={activeTab !== "forbidden"}
                className={cn(
                  "w-full bg-transparent border-none focus:ring-0 p-0 text-sm font-mono leading-relaxed resize-none min-h-[300px] outline-none placeholder:text-ink/5",
                  activeTab !== "forbidden" && "text-ink/70",
                )}
                placeholder={activeTab === "forbidden" ? "每行一条忽略主题…" : "（空）"}
              />
            )}

            <div className="flex items-center justify-between pt-8 border-t border-border-ink/5">
              <span className="text-[9px] font-black uppercase tracking-widest text-ink/10">
                {activeTab === "forbidden" ? "保存写入 user_ignored_topics" : "只读 · 数据来自 preferences / corrections"}
              </span>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving || loading || activeTab !== "forbidden"}
                className="text-[10px] font-black uppercase tracking-widest text-ink/40 hover:text-ink transition-colors flex items-center gap-2 disabled:opacity-25"
              >
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                Save Changes
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
