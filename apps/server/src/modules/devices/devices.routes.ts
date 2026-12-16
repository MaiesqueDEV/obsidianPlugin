import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { ERROR_CODES, updateDeviceRequestSchema, uuidSchema } from '@vaultbridge/shared';
import type { ServerRepositories } from '../../database/repositories/types.js';
import type { RevocationStore } from '../../security/revocation-store.js';
import type { TokenService } from '../../security/tokens.js';

export interface DevicesRoutesDeps {
  repos: ServerRepositories;
  revocationStore: RevocationStore;
  tokenService: TokenService;
  requireAuth: preHandlerHookHandler;
  onDeviceRevoked?: (deviceId: string) => void;
}

export async function registerDeviceRoutes(
  app: FastifyInstance,
  deps: DevicesRoutesDeps,
): Promise<void> {
  app.get('/api/v1/devices', { preHandler: deps.requireAuth }, async (request) => {
    const auth = request.auth!;
    const list = await deps.repos.devices.listByUser(auth.userId);
    return {
      devices: list.map((d) => ({
        id: d.id,
        name: d.name,
        platform: d.platform,
        appVersion: d.appVersion,
        isCurrent: d.id === auth.deviceId,
        status: d.revokedAt ? 'revoked' : 'active',
        createdAt: d.createdAt.toISOString(),
        lastSeenAt: d.lastSeenAt.toISOString(),
        revokedAt: d.revokedAt ? d.revokedAt.toISOString() : null,
      })),
    };
  });

  app.patch('/api/v1/devices/:deviceId', { preHandler: deps.requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    const params = request.params as { deviceId?: string };
    const idCheck = uuidSchema.safeParse(params.deviceId);
    if (!idCheck.success) {
      return reply.status(400).send({
        error: { code: ERROR_CODES.INVALID_INPUT, message: 'ID de dispositivo inválido.' },
      });
    }

    const bodyCheck = updateDeviceRequestSchema.safeParse(request.body);
    if (!bodyCheck.success) {
      return reply.status(400).send({
        error: { code: ERROR_CODES.INVALID_INPUT, message: 'Nome de dispositivo inválido.' },
      });
    }

    const updated = await deps.repos.devices.renameForUser(
      idCheck.data,
      auth.userId,
      bodyCheck.data.name,
    );
    if (!updated) {
      return reply.status(404).send({
        error: { code: ERROR_CODES.NOT_FOUND, message: 'Dispositivo não encontrado.' },
      });
    }

    return {
      device: {
        id: updated.id,
        name: updated.name,
        platform: updated.platform,
        appVersion: updated.appVersion,
        lastSeenAt: updated.lastSeenAt.toISOString(),
      },
    };
  });

  app.delete('/api/v1/devices/:deviceId', { preHandler: deps.requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    const params = request.params as { deviceId?: string };
    const query = (request.query ?? {}) as { permanent?: string };
    const idCheck = uuidSchema.safeParse(params.deviceId);
    if (!idCheck.success) {
      return reply.status(400).send({
        error: { code: ERROR_CODES.INVALID_INPUT, message: 'ID de dispositivo inválido.' },
      });
    }

    if (query.permanent === 'true') {
      if (idCheck.data === auth.deviceId) {
        return reply.status(400).send({
          error: {
            code: ERROR_CODES.INVALID_INPUT,
            message: 'Revogue o dispositivo antes de removê-lo do histórico.',
          },
        });
      }
      const deleted = await deps.repos.devices.deleteRevokedForUser(idCheck.data, auth.userId);
      if (!deleted) {
        return reply.status(404).send({
          error: {
            code: ERROR_CODES.NOT_FOUND,
            message: 'Dispositivo revogado não encontrado no histórico.',
          },
        });
      }
      await deps.repos.auditLogs.record({
        userId: auth.userId,
        deviceId: auth.deviceId,
        eventType: 'device_purged',
        ipAddress: request.ip,
        metadata: { targetDeviceId: idCheck.data },
      });
      return reply.status(204).send();
    }

    const revoked = await deps.repos.devices.revokeForUser(idCheck.data, auth.userId);
    if (!revoked) {
      return reply.status(404).send({
        error: { code: ERROR_CODES.NOT_FOUND, message: 'Dispositivo não encontrado.' },
      });
    }

    const revokedFamilies = await deps.repos.refreshTokens.revokeByDevice(revoked.id);
    deps.revocationStore.revokeDevice(revoked.id, deps.tokenService.accessTokenTtlSeconds);
    for (const familyId of revokedFamilies) {
      deps.revocationStore.revokeFamily(familyId, deps.tokenService.accessTokenTtlSeconds);
    }

    deps.onDeviceRevoked?.(revoked.id);

    await deps.repos.auditLogs.record({
      userId: auth.userId,
      deviceId: auth.deviceId,
      eventType: 'device_revoked',
      ipAddress: request.ip,
      metadata: { targetDeviceId: revoked.id },
    });

    return reply.status(200).send({
      revokedDeviceId: revoked.id,
      revokedAt: revoked.revokedAt?.toISOString() ?? new Date().toISOString(),
    });
  });
}
