import React, { useCallback, useEffect, useState } from "react";
import { Settings, Folder, Database, Key, Globe, Layout, Save, Download, Upload, Merge, Activity, Zap, Info } from "lucide-react";
import { cn } from "@/src/lib/utils";

type FusionGetResponse = {
  weight_fts: number;
  weight_vector: number;
  env_defaults: { weight_fts: number; weight_vector: number };
  from_database: boolean;
};

export default function SettingsPanel() {
  const api_base_url = import.meta.env.VITE_API_BASE_URL || "/api";
  const [apiKey, setApiKey] = useState("sk-********************");
  const [apiUrl, setApiUrl] = useState("https://api.openai.com/v1");
  const [showThinking, setShowThinking] = useState(true);
  const [ollamaStatus, setOllamaStatus] = useState<"green" | "yellow" | "red">("green");

  const [fusion, setFusion] = useState<FusionGetResponse | null>(null);
  const [weightFts, setWeightFts] = useState(0.4);
  const [fusionStatus, setFusionStatus] = useState<string>("");
  const [fusionLoading, setFusionLoading] = useState(false);

  const loadFusion = useCallback(async () => {
    setFusionLoading(true);
    setFusionStatus("");
    try {
      const res = await fetch(`${api_base_url}/retrieval-fusion`);
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as FusionGetResponse;
      setFusion(data);
      setWeightFts(data.weight_fts);
    } catch {
      setFusionStatus("无法加载检索融合权重（请确认 v3 serve 已启动）");
      setFusion(null);
    } finally {
      setFusionLoading(false);
    }
  }, [api_base_url]);

  useEffect(() => {
    void loadFusion();
  }, [loadFusion]);

  const saveFusion = async () => {
    setFusionStatus("");
    try {
      const res = await fetch(`${api_base_url}/retrieval-fusion`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          weight_fts: weightFts,
          weight_vector: Math.max(0, 1 - weightFts),
        }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { weight_fts: number; weight_vector: number };
      setWeightFts(data.weight_fts);
      setFusionStatus("已保存到服务端数据库，对话检索将立即使用新比例。");
      void loadFusion();
    } catch {
      setFusionStatus("保存失败");
    }
  };

  const resetFusion = async () => {
    setFusionStatus("");
    try {
      const res = await fetch(`${api_base_url}/retrieval-fusion`, { method: "DELETE" });
      if (!res.ok) throw new Error(String(res.status));
      setFusionStatus("已恢复为 .env 默认权重。");
      void loadFusion();
    } catch {
      setFusionStatus("恢复默认失败");
    }
  };

  return (
    <div className="h-full bg-paper text-ink overflow-y-auto scrollbar-none pt-24 pb-12 px-6">
      <div className="max-w-2xl mx-auto space-y-20">
        {/* Header */}
        <header className="space-y-4">
          <h2 className="text-3xl font-black tracking-tighter text-ink">Settings</h2>
          <p className="text-sm text-ink/40 leading-relaxed max-w-md">
            记忆检索融合权重由服务端保存；其余项仍为界面示意（本地）。
          </p>
        </header>

        {/* 记忆检索：FTS5 + 向量融合 */}
        <section className="space-y-10">
          <div className="flex items-center gap-4">
            <div className="w-10 h-px bg-ink/10" />
            <h3 className="text-[10px] font-black uppercase tracking-[0.3em] text-ink/20">
              记忆检索融合（调试）
            </h3>
          </div>
          <p className="text-xs text-ink/50 leading-relaxed max-w-lg">
            最终分 = 归一化(向量) × 向量权重 + 归一化(FTS5) × FTS 权重。滑块表示 FTS 占比；向量占比为 1 − FTS。默认与环境变量一致为 0.4 / 0.6。
          </p>
          {fusionLoading && !fusion ? (
            <p className="text-xs text-ink/30">加载中…</p>
          ) : fusion ? (
            <div className="space-y-6 max-w-lg">
              <div className="space-y-2">
                <div className="flex justify-between text-[10px] font-bold uppercase tracking-widest text-ink/40">
                  <span>FTS5 权重</span>
                  <span>向量权重</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(weightFts * 100)}
                  onChange={(e) => setWeightFts(Number(e.target.value) / 100)}
                  className="w-full accent-ink"
                />
                <div className="flex justify-between text-sm font-mono text-ink/70">
                  <span>{weightFts.toFixed(2)}</span>
                  <span>{(1 - weightFts).toFixed(2)}</span>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold uppercase tracking-widest text-ink/40">FTS 精确值</label>
                  <input
                    type="number"
                    min={0}
                    max={1}
                    step={0.01}
                    value={weightFts}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) setWeightFts(Math.min(1, Math.max(0, v)));
                    }}
                    className="w-full bg-transparent border-b border-border-ink/50 py-2 text-sm outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold uppercase tracking-widest text-ink/40">向量精确值</label>
                  <input
                    type="number"
                    min={0}
                    max={1}
                    step={0.01}
                    value={Number((1 - weightFts).toFixed(4))}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) setWeightFts(Math.min(1, Math.max(0, 1 - v)));
                    }}
                    className="w-full bg-transparent border-b border-border-ink/50 py-2 text-sm outline-none"
                  />
                </div>
              </div>
              <p className="text-[10px] text-ink/35">
                环境默认：FTS {fusion.env_defaults.weight_fts.toFixed(2)} / 向量{" "}
                {fusion.env_defaults.weight_vector.toFixed(2)}
                {fusion.from_database ? " · 当前使用数据库覆盖值" : " · 当前使用环境默认"}
              </p>
              <div className="flex flex-wrap gap-4">
                <button
                  type="button"
                  onClick={() => void saveFusion()}
                  className="text-[10px] font-black uppercase tracking-widest text-ink border-b border-ink pb-1 hover:opacity-80"
                >
                  保存到服务端
                </button>
                <button
                  type="button"
                  onClick={() => void resetFusion()}
                  className="text-[10px] font-black uppercase tracking-widest text-ink/40 border-b border-transparent hover:border-ink/30 pb-1"
                >
                  恢复环境默认
                </button>
                <button
                  type="button"
                  onClick={() => void loadFusion()}
                  className="text-[10px] font-black uppercase tracking-widest text-ink/40 border-b border-transparent hover:border-ink/30 pb-1"
                >
                  重新加载
                </button>
              </div>
              {fusionStatus ? (
                <p className="text-xs text-ink/60">{fusionStatus}</p>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-ink/40">{fusionStatus || "未连接服务端"}</p>
          )}
        </section>

        {/* API Configuration */}
        <section className="space-y-10">
          <div className="flex items-center gap-4">
            <div className="w-10 h-px bg-ink/10" />
            <h3 className="text-[10px] font-black uppercase tracking-[0.3em] text-ink/20">API Configuration</h3>
          </div>
          
          <div className="space-y-8">
            <div className="space-y-3">
              <label className="text-[10px] font-bold uppercase tracking-widest text-ink/40">Gemini API Key</label>
              <input 
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Enter your key..."
                className="w-full bg-transparent border-b border-border-ink/50 py-3 text-sm focus:border-ink transition-all outline-none placeholder:text-ink/10"
              />
            </div>

            <div className="space-y-3">
              <label className="text-[10px] font-bold uppercase tracking-widest text-ink/40">Model Selection</label>
              <select 
                value="gemini-3-flash-preview"
                className="w-full bg-transparent border-b border-border-ink/50 py-3 text-sm focus:border-ink transition-all outline-none appearance-none cursor-pointer"
              >
                <option value="gemini-3-flash-preview">Gemini 3 Flash (Fast)</option>
                <option value="gemini-3.1-pro-preview">Gemini 3.1 Pro (Smart)</option>
              </select>
            </div>
          </div>
        </section>

        {/* UI Options */}
        <section className="space-y-10">
          <div className="flex items-center gap-4">
            <div className="w-10 h-px bg-ink/10" />
            <h3 className="text-[10px] font-black uppercase tracking-[0.3em] text-ink/20">Interface</h3>
          </div>

          <div className="space-y-8">
            <div className="flex items-center justify-between group">
              <div className="space-y-1">
                <span className="text-sm font-bold text-ink group-hover:text-ink/80 transition-colors">Ink Wash Theme</span>
                <p className="text-[10px] text-ink/30">Minimalist aesthetic with subtle textures.</p>
              </div>
              <div className="w-10 h-5 bg-ink rounded-full relative cursor-pointer">
                <div className="absolute right-1 top-1 w-3 h-3 bg-paper rounded-full" />
              </div>
            </div>

            <div className="flex items-center justify-between group">
              <div className="space-y-1">
                <span className="text-sm font-bold text-ink group-hover:text-ink/80 transition-colors">Thinking Process</span>
                <p className="text-[10px] text-ink/30">Show AI's internal reasoning steps.</p>
              </div>
              <div className="w-10 h-5 bg-ink/10 rounded-full relative cursor-pointer">
                <div className="absolute left-1 top-1 w-3 h-3 bg-paper rounded-full" />
              </div>
            </div>
          </div>
        </section>

        {/* Storage */}
        <section className="space-y-10">
          <div className="flex items-center gap-4">
            <div className="w-10 h-px bg-ink/10" />
            <h3 className="text-[10px] font-black uppercase tracking-[0.3em] text-ink/20">Storage</h3>
          </div>

          <div className="flex items-center gap-6">
            <button className="text-[10px] font-black uppercase tracking-widest text-ink/40 hover:text-ink transition-colors border-b border-transparent hover:border-ink pb-1">
              Export Data
            </button>
            <button className="text-[10px] font-black uppercase tracking-widest text-ink/40 hover:text-ink transition-colors border-b border-transparent hover:border-ink pb-1">
              Import Data
            </button>
            <button className="text-[10px] font-black uppercase tracking-widest text-red-400/60 hover:text-red-500 transition-colors border-b border-transparent hover:border-red-500 pb-1">
              Clear All
            </button>
          </div>
        </section>

        <footer className="pt-20 pb-10 text-center">
          <span className="text-[9px] font-black uppercase tracking-[0.4em] text-ink/5">
            Aris v2 • Version 2.0.4-Ink
          </span>
        </footer>
      </div>
    </div>
  );
}

function ActionButton({ icon, label, primary = false }: { icon: React.ReactNode; label: string; primary?: boolean }) {
  return (
    <button className={cn(
      "flex items-center justify-center gap-2 px-6 py-2.5 rounded-full text-[11px] font-bold uppercase tracking-widest transition-all border",
      primary 
        ? "bg-ink text-paper border-ink hover:bg-ink/90" 
        : "bg-transparent hover:bg-mist text-ink/40 border-border-ink/20"
    )}>
      {icon}
      {label}
    </button>
  );
}
