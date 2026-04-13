import React, { useCallback, useEffect, useState } from "react";
import { Save, Loader2 } from "lucide-react";
type StudioEvent = {
  id: string;
  created_at: string;
  event_type: string;
  content: string;
  conversation_id: string | null;
};

export default function UserArisPanel(props: { apiBaseUrl: string }) {
  const { apiBaseUrl } = props;
  const [userName, setUserName] = useState("");
  const [userNotes, setUserNotes] = useState("");
  const [identityUpdated, setIdentityUpdated] = useState<string | null>(null);
  const [lastMessageAt, setLastMessageAt] = useState<string | null>(null);
  const [events, setEvents] = useState<StudioEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadErr, setLoadErr] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadErr("");
    try {
      const res = await fetch(`${apiBaseUrl}/studio/profile`);
      if (!res.ok) throw new Error(await res.text());
      const j = (await res.json()) as {
        identity: { name: string; notes: string; updated_at?: string | null };
        last_message_at: string | null;
        recent_events: StudioEvent[];
      };
      setUserName(j.identity?.name ?? "");
      setUserNotes(j.identity?.notes ?? "");
      setIdentityUpdated(j.identity?.updated_at ?? null);
      setLastMessageAt(j.last_message_at);
      setEvents(j.recent_events ?? []);
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveProfile = async () => {
    setSaving(true);
    try {
      const res = await fetch(`${apiBaseUrl}/studio/profile`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: userName, notes: userNotes }),
      });
      if (!res.ok) throw new Error(await res.text());
      await load();
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const formatTime = (iso: string) => {
    try {
      return new Date(iso).toLocaleString();
    } catch {
      return iso;
    }
  };

  const recordEvents = events.filter((e) => e.event_type.startsWith("record_"));

  return (
    <div className="h-full bg-paper text-ink overflow-y-auto scrollbar-none pt-24 pb-12 px-6">
      <div className="max-w-2xl mx-auto space-y-20">
        {loadErr && (
          <p className="text-xs text-red-500/90 border border-red-500/20 rounded-xl px-4 py-3">{loadErr}</p>
        )}

        <section className="space-y-12">
          <div className="space-y-1">
            <h2 className="text-2xl font-black tracking-tighter text-ink">User Profile</h2>
            <p className="text-[10px] text-ink/20 uppercase font-bold tracking-[0.2em]">
              Personal Identity & Preferences
            </p>
          </div>

          <div className="space-y-8">
            {loading ? (
              <p className="text-sm text-ink/30 inline-flex items-center gap-2">
                <Loader2 size={14} className="animate-spin" />
                加载档案…
              </p>
            ) : (
              <>
                <div className="space-y-2">
                  <label className="text-[9px] font-black uppercase tracking-widest text-ink/10">
                    Identity
                  </label>
                  <input
                    type="text"
                    value={userName}
                    onChange={(e) => setUserName(e.target.value)}
                    className="w-full bg-transparent border-b border-border-ink/50 py-3 text-sm focus:border-ink transition-all outline-none placeholder:text-ink/10"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-[9px] font-black uppercase tracking-widest text-ink/10">
                    Notes
                  </label>
                  <textarea
                    value={userNotes}
                    onChange={(e) => setUserNotes(e.target.value)}
                    className="w-full bg-transparent border-b border-border-ink/50 py-3 text-sm focus:border-ink transition-all outline-none min-h-[80px] resize-none placeholder:text-ink/10"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void saveProfile()}
                  disabled={saving}
                  className="text-[10px] font-black uppercase tracking-widest text-ink/40 hover:text-ink transition-colors flex items-center gap-2 disabled:opacity-40"
                >
                  {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                  Update Profile
                </button>
              </>
            )}
          </div>
        </section>

        <section className="space-y-12">
          <div className="space-y-1">
            <h2 className="text-2xl font-black tracking-tighter text-ink">Activity</h2>
            <p className="text-[10px] text-ink/20 uppercase font-bold tracking-[0.2em]">
              来自数据库的最近状态
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-12">
            <div className="space-y-6">
              <div className="flex items-center justify-between border-b border-border-ink/5 pb-4">
                <span className="text-[10px] font-black uppercase tracking-widest text-ink/20">
                  最近一条消息
                </span>
                <span className="text-xs font-mono text-ink/60 text-right max-w-[60%] break-all">
                  {lastMessageAt ? formatTime(lastMessageAt) : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between border-b border-border-ink/5 pb-4">
                <span className="text-[10px] font-black uppercase tracking-widest text-ink/20">
                  档案最近更新
                </span>
                <span className="text-xs font-mono text-ink/60 text-right max-w-[60%] break-all">
                  {identityUpdated ? formatTime(identityUpdated) : "—"}
                </span>
              </div>
            </div>

            <div className="space-y-4">
              <h3 className="text-[9px] font-black uppercase tracking-widest text-ink/10">
                记录类事件（节选）
              </h3>
              <div className="space-y-3 max-h-48 overflow-y-auto scrollbar-thin">
                {recordEvents.length === 0 ? (
                  <p className="text-[11px] text-ink/25">暂无 record_* 时间线事件</p>
                ) : (
                  recordEvents.slice(0, 12).map((e) => (
                    <div key={e.id} className="flex items-start justify-between gap-3 text-[11px]">
                      <span className="text-ink/50 break-all flex-1">{e.content}</span>
                      <span className="text-[9px] font-mono text-ink/15 shrink-0">
                        {formatTime(e.created_at)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </section>

        <section className="space-y-12">
          <div className="space-y-1">
            <h2 className="text-2xl font-black tracking-tighter text-ink">Recent Events</h2>
            <p className="text-[10px] text-ink/20 uppercase font-bold tracking-[0.2em]">
              events 表 · 最近 24 条
            </p>
          </div>

          <div className="space-y-6">
            {events.length === 0 ? (
              <p className="text-sm text-ink/25">暂无事件</p>
            ) : (
              events.map((e) => (
                <div key={e.id} className="flex items-start gap-4 border-b border-border-ink/5 pb-4 last:border-0">
                  <span className="text-[9px] font-mono text-ink/15 mt-0.5 shrink-0">
                    {formatTime(e.created_at)}
                  </span>
                  <div className="space-y-1">
                    <span className="text-[9px] font-black uppercase tracking-widest text-ink/25">
                      {e.event_type}
                    </span>
                    <span className="text-xs text-ink/55 leading-relaxed break-words">{e.content}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
