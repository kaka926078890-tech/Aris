import { getDatabase } from './database.js';

import { logger } from '../logger.js';



export interface FtsHit {

  message_id: string;

  conversation_id: string;

  content: string;

  created_at: string;

  /** SQLite bm25；越小越相关 */

  bm25: number;

}



/** 构造 FTS5 MATCH 短语，避免注入特殊符号 */

export function buildFtsMatchQuery(raw: string): string | null {

  const cleaned = raw.replace(/["*]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400);

  if (!cleaned) return null;

  const escaped = cleaned.replace(/"/g, ' ');

  return `"${escaped}"`;

}



export function searchMessagesFts(rawQuery: string, limit: number): FtsHit[] {

  const phrase = buildFtsMatchQuery(rawQuery);

  if (!phrase) return [];

  const lim = Math.max(1, Math.min(200, limit));

  const db = getDatabase();

  try {

    const rows = db

      .prepare(

        `SELECT

           message_id,

           conversation_id,

           content,

           created_at,

           bm25(messages_fts) AS b

         FROM messages_fts

         WHERE messages_fts MATCH ?

         ORDER BY b ASC

         LIMIT ?`,

      )

      .all(phrase, lim) as Array<{

        message_id: string;

        conversation_id: string;

        content: string;

        created_at: string;

        b: number;

      }>;

    return rows.map((r) => ({

      message_id: r.message_id,

      conversation_id: r.conversation_id,

      content: r.content ?? '',

      created_at: r.created_at ?? '',

      bm25: Number(r.b) || 0,

    }));

  } catch (err) {

    logger.warn({ err }, 'FTS5 检索失败，忽略 FTS 分支');

    return [];

  }

}

