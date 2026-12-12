import type { FastifyInstance } from 'fastify';
import type { BlobStorageAdapter } from '../../storage/blob-storage.js';

export interface HealthRouteDeps {
  checkDbHealth: () => Promise<boolean>;
  storage: BlobStorageAdapter;
}

export async function registerHealthRoutes(
  app: FastifyInstance,
  deps: HealthRouteDeps,
): Promise<void> {
  app.get('/', async () => {
    return {
      service: 'vaultbridge-server',
      status: 'ok',
      health: '/health',
    };
  });

  app.get('/health', async () => {
    return {
      status: 'ok',
      service: 'vaultbridge-server',
      timestamp: new Date().toISOString(),
    };
  });

  app.get('/health/ready', async (_request, reply) => {
    const [dbOk, storageOk] = await Promise.all([
      deps.checkDbHealth(),
      deps.storage.checkHealth(),
    ]);

    const ready = dbOk && storageOk;
    return reply.status(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'degraded',
      checks: {
        database: dbOk ? 'ok' : 'error',
        storage: storageOk ? 'ok' : 'error',
      },
      timestamp: new Date().toISOString(),
    });
  });
}
