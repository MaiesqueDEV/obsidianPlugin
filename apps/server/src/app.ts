import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import { ERROR_CODES } from '@vaultbridge/shared';
import type { ServerConfig } from './config/env.js';
import type { ServerRepositories } from './database/repositories/types.js';
import { createAuthPreHandler } from './middleware/auth.js';
import { registerAuthRoutes } from './modules/auth/auth.routes.js';
import { registerDeviceRoutes } from './modules/devices/devices.routes.js';
import { registerFileRoutes } from './modules/files/files.routes.js';
import { registerHealthRoutes } from './modules/health/health.routes.js';
import { registerSyncRoutes } from './modules/sync/sync.routes.js';
import { registerVaultRoutes } from './modules/vaults/vaults.routes.js';
import { LoginThrottler } from './security/login-throttler.js';
import { InMemoryRevocationStore, type RevocationStore } from './security/revocation-store.js';
import { TokenService } from './security/tokens.js';
import type { BlobStorageAdapter } from './storage/blob-storage.js';
import { runStorageGarbageCollection } from './storage/gc.js';
import { WsHub } from './websocket/ws-hub.js';

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.accessToken',
  '*.refreshToken',
  '*.token',
  '*.inviteCode',
  '*.masterKey',
  '*.wrappedVmk',
  '*.wrappedVmkBase64',
  '*.recoveryWrappedVmk',
  '*.recoveryWrappedVmkBase64',
  '*.jwtSecret',
];

export interface AppDependencies {
  config: ServerConfig;
  storage: BlobStorageAdapter;
  checkDbHealth: () => Promise<boolean>;
  repos?: ServerRepositories;
  revocationStore?: RevocationStore;
  loginThrottler?: LoginThrottler;
  onDeviceRevoked?: (deviceId: string) => void;
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: deps.config.TRUST_PROXY,
    bodyLimit: deps.config.MAX_CHUNK_SIZE_BYTES + 65_536,
    logger:
      deps.config.NODE_ENV === 'test'
        ? false
        : {
            level: deps.config.LOG_LEVEL,
            redact: {
              paths: REDACT_PATHS,
              censor: '[REDACTED]',
            },
          },
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    hsts:
      deps.config.NODE_ENV === 'production'
        ? { maxAge: 31_536_000, includeSubDomains: true }
        : false,
  });

  await app.register(cors, {
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      if (deps.config.CORS_ORIGINS.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: false,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Chunk-Sha256', 'X-Idempotency-Key'],
  });

  await app.register(rateLimit, {
    max: deps.config.RATE_LIMIT_MAX_REQUESTS,
    timeWindow: deps.config.RATE_LIMIT_WINDOW_MS,
    errorResponseBuilder: () => ({
      error: {
        code: ERROR_CODES.RATE_LIMITED,
        message: 'Muitas requisições. Tente novamente em instantes.',
      },
    }),
  });

  await app.register(websocket, {
    options: {
      maxPayload: 64 * 1024,
    },
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.status(404).send({
      error: {
        code: ERROR_CODES.NOT_FOUND,
        message: 'Recurso não encontrado.',
      },
    });
  });

  app.setErrorHandler((err: FastifyError, request, reply) => {
    if (err.validation) {
      return reply.status(400).send({
        error: {
          code: ERROR_CODES.INVALID_INPUT,
          message: 'Dados de entrada inválidos.',
        },
      });
    }

    const statusCode =
      typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500
        ? err.statusCode
        : 500;

    if (statusCode >= 500) {
      request.log.error({ err }, 'Erro interno não tratado');
    }

    return reply.status(statusCode).send({
      error: {
        code: statusCode >= 500 ? ERROR_CODES.INTERNAL_ERROR : ERROR_CODES.INVALID_INPUT,
        message:
          statusCode >= 500
            ? 'Erro interno do servidor.'
            : err.message || 'Requisição inválida.',
      },
    });
  });

  await registerHealthRoutes(app, {
    checkDbHealth: deps.checkDbHealth,
    storage: deps.storage,
  });

  if (deps.repos) {
    const tokenService = new TokenService(
      deps.config.JWT_SECRET,
      deps.config.ACCESS_TOKEN_TTL_SECONDS,
    );
    const revocationStore = deps.revocationStore ?? new InMemoryRevocationStore();
    const loginThrottler = deps.loginThrottler ?? new LoginThrottler();

    const pruneInterval = setInterval(() => revocationStore.pruneExpired(), 60_000);
    pruneInterval.unref();
    app.addHook('onClose', async () => {
      clearInterval(pruneInterval);
    });

    const requireAuth = createAuthPreHandler({
      tokenService,
      revocationStore,
      repos: deps.repos,
    });

    const wsHub = new WsHub({
      repos: deps.repos,
      tokenService,
      revocationStore,
    });
    wsHub.registerRoute(app);
    if (deps.config.NODE_ENV !== 'test') {
      wsHub.startHeartbeat(30_000);
    }

    const gcInterval =
      deps.config.NODE_ENV !== 'test'
        ? setInterval(() => {
            void runStorageGarbageCollection(deps.repos!, deps.storage).catch((err) => {
              app.log.error({ err }, 'Falha ao executar Garbage Collector de storage');
            });
          }, 15 * 60_000)
        : null;
    gcInterval?.unref();

    app.addHook('onClose', async () => {
      wsHub.stop();
      if (gcInterval) clearInterval(gcInterval);
    });

    await registerAuthRoutes(app, {
      config: deps.config,
      repos: deps.repos,
      tokenService,
      revocationStore,
      loginThrottler,
      requireAuth,
    });

    await registerDeviceRoutes(app, {
      repos: deps.repos,
      revocationStore,
      tokenService,
      requireAuth,
      onDeviceRevoked: (deviceId) => {
        wsHub.disconnectDevice(deviceId, 'device_revoked');
        deps.onDeviceRevoked?.(deviceId);
      },
    });

    await registerVaultRoutes(app, {
      config: deps.config,
      repos: deps.repos,
      requireAuth,
    });

    await registerSyncRoutes(app, {
      repos: deps.repos,
      requireAuth,
      wsHub,
    });

    await registerFileRoutes(app, {
      config: deps.config,
      repos: deps.repos,
      storage: deps.storage,
      requireAuth,
      wsHub,
    });
  }

  return app;
}
