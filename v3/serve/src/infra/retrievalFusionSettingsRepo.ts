import { getDatabase } from './database.js';
import { config } from '../config.js';

const KEY = 'retrieval_fusion_weights_json';

export interface RetrievalFusionWeights {
  weight_fts: number;
  weight_vector: number;
}

function normalizePair(wf: number, wv: number): RetrievalFusionWeights {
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

/** 环境变量默认；若 settings 中有合法 JSON 则覆盖并归一化 */
export function getRetrievalFusionWeightsEffective(): RetrievalFusionWeights {
  const fallback = normalizePair(
    config.prompt.retrieval.fusion_weight_fts,
    config.prompt.retrieval.fusion_weight_vector,
  );
  const row = getDatabase()
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(KEY) as { value: string } | undefined;
  if (!row?.value?.trim()) return fallback;
  try {
    const j = JSON.parse(row.value) as { weight_fts?: unknown; weight_vector?: unknown };
    const wf = Number(j.weight_fts);
    const wv = Number(j.weight_vector);
    if (
      Number.isFinite(wf) &&
      Number.isFinite(wv) &&
      wf >= 0 &&
      wv >= 0 &&
      wf + wv > 1e-9
    ) {
      return normalizePair(wf, wv);
    }
  } catch {
    /* ignore */
  }
  return fallback;
}

export function getRetrievalFusionWeightsRawFromDb():
  | RetrievalFusionWeights
  | null {
  const row = getDatabase()
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(KEY) as { value: string } | undefined;
  if (!row?.value?.trim()) return null;
  try {
    const j = JSON.parse(row.value) as { weight_fts?: unknown; weight_vector?: unknown };
    const wf = Number(j.weight_fts);
    const wv = Number(j.weight_vector);
    if (
      Number.isFinite(wf) &&
      Number.isFinite(wv) &&
      wf >= 0 &&
      wv >= 0 &&
      wf + wv > 1e-9
    ) {
      return normalizePair(wf, wv);
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function setRetrievalFusionWeights(input: {
  weight_fts: number;
  weight_vector: number;
}): RetrievalFusionWeights {
  const n = normalizePair(input.weight_fts, input.weight_vector);
  getDatabase()
    .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
    .run(KEY, JSON.stringify(n));
  return n;
}

export function clearRetrievalFusionWeights(): void {
  getDatabase().prepare('DELETE FROM settings WHERE key = ?').run(KEY);
}
