/**
 * 将 v2 SQLite `conversations` 表中的 user/assistant 消息导入 v3 `messages`（按 v2 session_id 拆成多个 v3 会话）。
 * - 会触发 FTS5 触发器，历史对话可被全文检索。
 * - 不写入 embeddings；这些行仅 FTS / 字面去重等路径可见，向量需另行回填。
 *
 * 环境：
 * - 与 serve 相同：默认读取 cwd 下 `.env`，`ARIS_V2_DATA_DIR` / `ARIS_DATA_DIR` 决定 v3 库路径。
 * - `ARIS_V2_SQLITE_IMPORT`：v2 的 aris.db 绝对或相对路径（默认尝试仓库内 `../../v2/data/aris.db`）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { config } from '../src/config.js';
import { getDatabase } from '../src/infra/database.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface V2Row {
  session_id: string;
  role: string;
  content: string;
  created_at: number;
}

function defaultV2DbPath(): string {
  const envPath = process.env.ARIS_V2_SQLITE_IMPORT?.trim();
  if (envPath) return path.resolve(process.cwd(), envPath);
  return path.resolve(__dirname, '../../..', 'v2', 'data', 'aris.db');
}

function isoFromV2Unix(sec: number): string {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return new Date().toISOString();
  return new Date(n * 1000).toISOString();
}

function main() {
  const v2Path = defaultV2DbPath();
  if (!fs.existsSync(v2Path)) {
    console.error(
      JSON.stringify(
        {
          ok: false,
          error: 'v2 sqlite not found',
          tried: v2Path,
          hint: '设置 ARIS_V2_SQLITE_IMPORT 指向本机 v2 的 aris.db（与 v2 ARIS_V2_DATA_DIR/aris.db 一致）',
        },
        null,
        2,
      ),
    );
    process.exit(1);
  }

  const v2 = new Database(v2Path, { readonly: true });
  const rows = v2
    .prepare(
      `SELECT session_id, role, content, created_at
       FROM conversations
       WHERE role IN ('user','assistant') AND length(trim(content)) > 0
       ORDER BY created_at ASC, id ASC`,
    )
    .all() as V2Row[];

  v2.close();

  if (rows.length === 0) {
    console.log(
      JSON.stringify(
        { ok: true, imported_messages: 0, note: 'v2 conversations 表无可用行' },
        null,
        2,
      ),
    );
    return;
  }

  const v3 = getDatabase();
  const insConv = v3.prepare(
    `INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)`,
  );
  const insMsg = v3.prepare(
    `INSERT INTO messages (id, conversation_id, role, content, created_at, token_count, metadata_json)
     VALUES (?, ?, ?, ?, ?, NULL, ?)`,
  );

  const bySession = new Map<string, V2Row[]>();
  for (const r of rows) {
    const sid = String(r.session_id || '').trim() || '_unknown';
    const list = bySession.get(sid);
    if (list) list.push(r);
    else bySession.set(sid, [r]);
  }

  let msgCount = 0;
  const convSummaries: { conversation_id: string; session_id: string; messages: number }[] = [];

  v3.transaction(() => {
    for (const [sessionId, list] of bySession) {
      const convId = crypto.randomUUID();
      const firstAt = isoFromV2Unix(list[0]!.created_at);
      const lastAt = isoFromV2Unix(list[list.length - 1]!.created_at);
      const title = `v2 导入 · ${sessionId.slice(0, 48)}`;
      insConv.run(convId, title, firstAt, lastAt);

      const meta = JSON.stringify({ import_source: 'v2_sqlite', v2_session_id: sessionId });

      for (const r of list) {
        const role = r.role === 'assistant' ? 'assistant' : 'user';
        const id = crypto.randomUUID();
        insMsg.run(id, convId, role, r.content, isoFromV2Unix(r.created_at), meta);
        msgCount += 1;
      }

      convSummaries.push({ conversation_id: convId, session_id: sessionId, messages: list.length });
    }
  })();

  console.log(
    JSON.stringify(
      {
        ok: true,
        v3_data_dir: config.data_dir,
        v2_source: v2Path,
        conversations_created: bySession.size,
        imported_messages: msgCount,
        conversations: convSummaries.slice(0, 20),
        conversations_truncated: convSummaries.length > 20,
      },
      null,
      2,
    ),
  );
}

main();
