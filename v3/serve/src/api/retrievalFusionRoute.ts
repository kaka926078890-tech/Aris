import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import type { ChatService } from '../app/chatService.js';
import {
  getRetrievalFusionWeightsEffective,
  getRetrievalFusionWeightsRawFromDb,
  setRetrievalFusionWeights,
  clearRetrievalFusionWeights,
} from '../infra/retrievalFusionSettingsRepo.js';

export function registerRetrievalFusionRoutes(
  app: FastifyInstance,
  chatService: ChatService,
) {
  app.get('/retrieval-fusion', async () => {
    const effective = getRetrievalFusionWeightsEffective();
    const fromDb = getRetrievalFusionWeightsRawFromDb();
    return {
      weight_fts: effective.weight_fts,
      weight_vector: effective.weight_vector,
      env_defaults: {
        weight_fts: config.prompt.retrieval.fusion_weight_fts,
        weight_vector: config.prompt.retrieval.fusion_weight_vector,
      },
      from_database: fromDb !== null,
    };
  });

  app.put<{
    Body: { weight_fts?: number; weight_vector?: number };
  }>(
    '/retrieval-fusion',
    {
      schema: {
        body: {
          type: 'object',
          required: ['weight_fts', 'weight_vector'],
          properties: {
            weight_fts: { type: 'number' },
            weight_vector: { type: 'number' },
          },
        },
      },
    },
    async (request) => {
      const wf = Number(request.body.weight_fts);
      const wv = Number(request.body.weight_vector);
      const saved = setRetrievalFusionWeights({
        weight_fts: wf,
        weight_vector: wv,
      });
      return {
        weight_fts: saved.weight_fts,
        weight_vector: saved.weight_vector,
        from_database: true,
      };
    },
  );

  app.delete('/retrieval-fusion', async () => {
    clearRetrievalFusionWeights();
    const effective = getRetrievalFusionWeightsEffective();
    return {
      weight_fts: effective.weight_fts,
      weight_vector: effective.weight_vector,
      from_database: false,
      message: '已清除数据库覆盖，恢复为环境变量默认',
    };
  });

  app.post<{
    Body: {
      message: string;
      conversation_id?: string;
      reply_to_message_id?: string;
      weight_fts?: number;
      weight_vector?: number;
    };
  }>(
    '/retrieval/debug-preview',
    {
      schema: {
        body: {
          type: 'object',
          required: ['message'],
          properties: {
            message: { type: 'string' },
            conversation_id: { type: 'string' },
            reply_to_message_id: { type: 'string' },
            weight_fts: { type: 'number' },
            weight_vector: { type: 'number' },
          },
        },
      },
    },
    async (request) => chatService.retrievalDebugPreview(request.body),
  );
}
