import { randomUUID } from 'node:crypto';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import {
  ERROR_CODES,
  loginRequestSchema,
  refreshRequestSchema,
  registerRequestSchema,
} from '@vaultbridge/shared';
import type { ServerConfig } from '../../config/env.js';
import type { ServerRepositories } from '../../database/repositories/types.js';
import type { LoginThrottler } from '../../security/login-throttler.js';
import {
  hashAccountPassword,
  verifyAccountPassword,
  verifyDummyPassword,
} from '../../security/password.js';
import type { RevocationStore } from '../../security/revocation-store.js';
import type { TokenService } from '../../security/tokens.js';

export interface AuthRoutesDeps {
  config: ServerConfig;
  repos: ServerRepositories;
  tokenService: TokenService;
  revocationStore: RevocationStore;
  loginThrottler: LoginThrottler;
  requireAuth: preHandlerHookHandler;
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  deps: AuthRoutesDeps,
): Promise<void> {
  const authRateLimit = {
    config: {
      rateLimit: {
        max: deps.config.AUTH_RATE_LIMIT_MAX_REQUESTS,
        timeWindow: deps.config.AUTH_RATE_LIMIT_WINDOW_MS,
      },
    },
  };

  async function issueSessionTokens(user: {
    id: string;
    email: string;
    role: 'admin' | 'user';
    storageQuotaBytes: number;
  }, device: {
    id: string;
    name: string;
    platform: string;
    appVersion: string;
    createdAt: Date;
    lastSeenAt: Date;
  }) {
    const familyId = randomUUID();
    const rawRefresh = deps.tokenService.generateOpaqueToken();
    const refreshHash = deps.tokenService.hashToken(rawRefresh);
    const expiresAt = new Date(
      Date.now() + deps.config.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    );

    await deps.repos.refreshTokens.create({
      userId: user.id,
      deviceId: device.id,
      tokenHash: refreshHash,
      familyId,
      expiresAt,
    });

    const accessToken = await deps.tokenService.signAccessToken({
      userId: user.id,
      deviceId: device.id,
      familyId,
      role: user.role,
    });

    return {
      accessToken,
      accessTokenExpiresIn: deps.tokenService.accessTokenTtlSeconds,
      refreshToken: rawRefresh,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        storageQuotaBytes: user.storageQuotaBytes,
      },
      device: {
        id: device.id,
        name: device.name,
        platform: device.platform,
        appVersion: device.appVersion,
        createdAt: device.createdAt.toISOString(),
        lastSeenAt: device.lastSeenAt.toISOString(),
      },
    };
  }

  app.post('/api/v1/auth/register', authRateLimit, async (request, reply) => {
    if (deps.config.REGISTRATION_MODE === 'disabled') {
      return reply.status(403).send({
        error: {
          code: ERROR_CODES.REGISTRATION_DISABLED,
          message: 'O cadastro público está desabilitado neste servidor.',
        },
      });
    }

    const parsed = registerRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: {
          code: ERROR_CODES.INVALID_INPUT,
          message: 'Dados de cadastro inválidos.',
        },
      });
    }

    const body = parsed.data;
    let validInviteId: string | null = null;

    if (deps.config.REGISTRATION_MODE === 'invite_only') {
      if (!body.inviteCode) {
        return reply.status(403).send({
          error: {
            code: ERROR_CODES.INVALID_INVITE,
            message: 'Um código de convite válido é obrigatório para cadastro.',
          },
        });
      }
      const inviteHash = deps.tokenService.hashToken(body.inviteCode);
      const invite = await deps.repos.invites.findValidByHash(inviteHash, new Date());
      if (!invite) {
        await deps.repos.auditLogs.record({
          eventType: 'register_invalid_invite',
          ipAddress: request.ip,
        });
        return reply.status(403).send({
          error: {
            code: ERROR_CODES.INVALID_INVITE,
            message: 'Código de convite inválido, expirado ou já utilizado.',
          },
        });
      }
      validInviteId = invite.id;
    }

    const existing = await deps.repos.users.findByEmail(body.email);
    if (existing) {
      return reply.status(409).send({
        error: {
          code: ERROR_CODES.CONFLICT,
          message: 'Não foi possível concluir o cadastro com este e-mail.',
        },
      });
    }

    const totalUsers = await deps.repos.users.countAll();
    const passwordHash = await hashAccountPassword(body.password);

    const user = await deps.repos.users.create({
      email: body.email,
      passwordHash,
      role: totalUsers === 0 ? 'admin' : 'user',
      storageQuotaBytes: deps.config.DEFAULT_USER_QUOTA_BYTES,
    });

    if (validInviteId) {
      await deps.repos.invites.markUsed(validInviteId, user.id);
    }

    const device = await deps.repos.devices.create({
      userId: user.id,
      name: body.deviceName,
      platform: body.platform,
      appVersion: body.appVersion,
    });

    await deps.repos.auditLogs.record({
      userId: user.id,
      deviceId: device.id,
      eventType: 'user_registered',
      ipAddress: request.ip,
      metadata: { platform: device.platform },
    });

    const session = await issueSessionTokens(user, device);
    return reply.status(201).send(session);
  });

  app.post('/api/v1/auth/login', authRateLimit, async (request, reply) => {
    const parsed = loginRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: {
          code: ERROR_CODES.INVALID_INPUT,
          message: 'Dados de login inválidos.',
        },
      });
    }

    const body = parsed.data;
    const throttle = deps.loginThrottler.checkBlocked(body.email, request.ip);
    if (throttle.blocked) {
      reply.header('Retry-After', String(throttle.retryAfterSeconds));
      return reply.status(429).send({
        error: {
          code: ERROR_CODES.RATE_LIMITED,
          message: 'Muitas tentativas de login. Aguarde antes de tentar novamente.',
        },
      });
    }

    const user = await deps.repos.users.findByEmail(body.email);
    if (!user || !user.isActive) {
      await verifyDummyPassword(body.password);
      deps.loginThrottler.recordFailure(body.email, request.ip);
      await deps.repos.auditLogs.record({
        eventType: 'login_failed',
        ipAddress: request.ip,
      });
      return reply.status(401).send({
        error: {
          code: ERROR_CODES.UNAUTHORIZED,
          message: 'Credenciais inválidas.',
        },
      });
    }

    const passwordOk = await verifyAccountPassword(user.passwordHash, body.password);
    if (!passwordOk) {
      deps.loginThrottler.recordFailure(body.email, request.ip);
      await deps.repos.auditLogs.record({
        userId: user.id,
        eventType: 'login_failed',
        ipAddress: request.ip,
      });
      return reply.status(401).send({
        error: {
          code: ERROR_CODES.UNAUTHORIZED,
          message: 'Credenciais inválidas.',
        },
      });
    }

    deps.loginThrottler.recordSuccess(body.email, request.ip);

    let device = body.deviceId
      ? await deps.repos.devices.findByIdForUser(body.deviceId, user.id)
      : null;

    if (device && device.revokedAt !== null) {
      // Dispositivo anteriormente revogado precisa criar nova identidade de dispositivo
      device = null;
    }

    if (device) {
      device =
        (await deps.repos.devices.touch(device.id, {
          name: body.deviceName,
          appVersion: body.appVersion,
        })) ?? device;
    } else {
      device = await deps.repos.devices.create({
        userId: user.id,
        name: body.deviceName,
        platform: body.platform,
        appVersion: body.appVersion,
      });
    }

    await deps.repos.auditLogs.record({
      userId: user.id,
      deviceId: device.id,
      eventType: 'login_succeeded',
      ipAddress: request.ip,
      metadata: { platform: device.platform },
    });

    const session = await issueSessionTokens(user, device);
    return reply.status(200).send(session);
  });

  app.post('/api/v1/auth/refresh', authRateLimit, async (request, reply) => {
    const parsed = refreshRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: {
          code: ERROR_CODES.INVALID_INPUT,
          message: 'Refresh token inválido.',
        },
      });
    }

    const tokenHash = deps.tokenService.hashToken(parsed.data.refreshToken);
    const existing = await deps.repos.refreshTokens.findByHash(tokenHash);
    if (!existing) {
      return reply.status(401).send({
        error: {
          code: ERROR_CODES.UNAUTHORIZED,
          message: 'Sessão inválida ou expirada.',
        },
      });
    }

    // Detecção de reutilização (Token Reuse Detection)
    if (existing.replacedById !== null || existing.revokedAt !== null) {
      await deps.repos.refreshTokens.revokeFamily(existing.familyId);
      deps.revocationStore.revokeFamily(
        existing.familyId,
        deps.tokenService.accessTokenTtlSeconds,
      );
      await deps.repos.auditLogs.record({
        userId: existing.userId,
        deviceId: existing.deviceId,
        eventType: 'token_reuse_detected',
        ipAddress: request.ip,
        metadata: { familyId: existing.familyId },
      });
      return reply.status(401).send({
        error: {
          code: ERROR_CODES.TOKEN_REUSE_DETECTED,
          message: 'Reutilização de token detectada. Sessão revogada por segurança.',
        },
      });
    }

    if (existing.expiresAt.getTime() <= Date.now()) {
      await deps.repos.refreshTokens.revokeFamily(existing.familyId);
      return reply.status(401).send({
        error: {
          code: ERROR_CODES.UNAUTHORIZED,
          message: 'Refresh token expirado. Faça login novamente.',
        },
      });
    }

    const device = await deps.repos.devices.findByIdForUser(existing.deviceId, existing.userId);
    if (!device || device.revokedAt !== null) {
      await deps.repos.refreshTokens.revokeFamily(existing.familyId);
      deps.revocationStore.revokeDevice(
        existing.deviceId,
        deps.tokenService.accessTokenTtlSeconds,
      );
      return reply.status(403).send({
        error: {
          code: ERROR_CODES.DEVICE_REVOKED,
          message: 'Este dispositivo foi revogado.',
        },
      });
    }

    const user = await deps.repos.users.findById(existing.userId);
    if (!user || !user.isActive) {
      await deps.repos.refreshTokens.revokeFamily(existing.familyId);
      return reply.status(403).send({
        error: {
          code: ERROR_CODES.FORBIDDEN,
          message: 'Conta inativa.',
        },
      });
    }

    const nextRawRefresh = deps.tokenService.generateOpaqueToken();
    const nextRefreshHash = deps.tokenService.hashToken(nextRawRefresh);
    const nextExpiresAt = new Date(
      Date.now() + deps.config.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    );

    await deps.repos.refreshTokens.rotate(existing.id, {
      userId: user.id,
      deviceId: device.id,
      tokenHash: nextRefreshHash,
      familyId: existing.familyId,
      expiresAt: nextExpiresAt,
    });

    const touchedDevice = (await deps.repos.devices.touch(device.id)) ?? device;

    const accessToken = await deps.tokenService.signAccessToken({
      userId: user.id,
      deviceId: device.id,
      familyId: existing.familyId,
      role: user.role,
    });

    return reply.status(200).send({
      accessToken,
      accessTokenExpiresIn: deps.tokenService.accessTokenTtlSeconds,
      refreshToken: nextRawRefresh,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        storageQuotaBytes: user.storageQuotaBytes,
      },
      device: {
        id: touchedDevice.id,
        name: touchedDevice.name,
        platform: touchedDevice.platform,
        appVersion: touchedDevice.appVersion,
        createdAt: touchedDevice.createdAt.toISOString(),
        lastSeenAt: touchedDevice.lastSeenAt.toISOString(),
      },
    });
  });

  app.post(
    '/api/v1/auth/logout',
    { preHandler: deps.requireAuth },
    async (request, reply) => {
      const auth = request.auth!;
      await deps.repos.refreshTokens.revokeFamily(auth.familyId);
      deps.revocationStore.revokeFamily(auth.familyId, deps.tokenService.accessTokenTtlSeconds);
      await deps.repos.auditLogs.record({
        userId: auth.userId,
        deviceId: auth.deviceId,
        eventType: 'logout',
        ipAddress: request.ip,
      });
      return reply.status(204).send();
    },
  );

  app.get('/api/v1/auth/me', { preHandler: deps.requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    const [user, device] = await Promise.all([
      deps.repos.users.findById(auth.userId),
      deps.repos.devices.findByIdForUser(auth.deviceId, auth.userId),
    ]);
    if (!user || !device) {
      return reply.status(401).send({
        error: { code: ERROR_CODES.UNAUTHORIZED, message: 'Sessão inválida.' },
      });
    }

    return reply.status(200).send({
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        storageQuotaBytes: user.storageQuotaBytes,
      },
      device: {
        id: device.id,
        name: device.name,
        platform: device.platform,
        appVersion: device.appVersion,
        createdAt: device.createdAt.toISOString(),
        lastSeenAt: device.lastSeenAt.toISOString(),
      },
    });
  });
}
