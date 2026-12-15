import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import {
  createVaultRequestSchema,
  ERROR_CODES,
  linkVaultDeviceRequestSchema,
  updateVaultRequestSchema,
  uuidSchema,
} from '@vaultbridge/shared';
import type { ServerConfig } from '../../config/env.js';
import type { ServerRepositories, VaultRecord } from '../../database/repositories/types.js';

export interface VaultRoutesDeps {
  config: ServerConfig;
  repos: ServerRepositories;
  requireAuth: preHandlerHookHandler;
}

function serializeVault(v: VaultRecord) {
  return {
    id: v.id,
    displayName: v.displayName,
    encryptedNameBase64: v.encryptedName.toString('base64'),
    vaultSaltBase64: v.vaultSalt.toString('base64'),
    kdfParams: v.kdfParams,
    wrappedVmkBase64: v.wrappedVmk.toString('base64'),
    recoveryWrappedVmkBase64: v.recoveryWrappedVmk
      ? v.recoveryWrappedVmk.toString('base64')
      : null,
    keyVersion: v.keyVersion,
    currentSeq: v.currentSeq,
    retentionDays: v.retentionDays,
    maxRevisionsPerFile: v.maxRevisionsPerFile,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
  };
}

export async function registerVaultRoutes(
  app: FastifyInstance,
  deps: VaultRoutesDeps,
): Promise<void> {
  app.get('/api/v1/vaults', { preHandler: deps.requireAuth }, async (request) => {
    const auth = request.auth!;
    const rows = await deps.repos.vaults.listByOwner(auth.userId);
    return {
      vaults: rows.map((row) => ({
        ...serializeVault(row),
        stats: row.stats,
      })),
    };
  });

  app.post('/api/v1/vaults', { preHandler: deps.requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = createVaultRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: { code: ERROR_CODES.INVALID_INPUT, message: 'Dados inválidos para criação do cofre.' },
      });
    }

    const body = parsed.data;
    const vaultSalt = Buffer.from(body.vaultSaltBase64, 'base64');
    if (vaultSalt.byteLength < 16 || vaultSalt.byteLength > 64) {
      return reply.status(400).send({
        error: { code: ERROR_CODES.INVALID_INPUT, message: 'Salt do cofre com tamanho inválido.' },
      });
    }

    const created = await deps.repos.vaults.create({
      id: body.vaultId,
      ownerUserId: auth.userId,
      displayName: body.displayName ?? null,
      encryptedName: Buffer.from(body.encryptedNameBase64, 'base64'),
      vaultSalt,
      kdfParams: body.kdfParams,
      wrappedVmk: Buffer.from(body.wrappedVmkBase64, 'base64'),
      recoveryWrappedVmk: body.recoveryWrappedVmkBase64
        ? Buffer.from(body.recoveryWrappedVmkBase64, 'base64')
        : null,
      retentionDays: body.retentionDays ?? deps.config.DEFAULT_RETENTION_DAYS,
      maxRevisionsPerFile: body.maxRevisionsPerFile ?? deps.config.DEFAULT_MAX_REVISIONS_PER_FILE,
    });

    await deps.repos.vaults.linkDevice(created.id, auth.deviceId);

    await deps.repos.auditLogs.record({
      userId: auth.userId,
      deviceId: auth.deviceId,
      eventType: 'vault_created',
      ipAddress: request.ip,
      metadata: { vaultId: created.id },
    });

    return reply.status(201).send({
      vault: {
        ...serializeVault(created),
        stats: await deps.repos.vaults.getStats(created.id),
      },
    });
  });

  app.get('/api/v1/vaults/:vaultId', { preHandler: deps.requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    const params = request.params as { vaultId?: string };
    const idCheck = uuidSchema.safeParse(params.vaultId);
    if (!idCheck.success) {
      return reply.status(400).send({
        error: { code: ERROR_CODES.INVALID_INPUT, message: 'ID de cofre inválido.' },
      });
    }

    // Isolamento estrito: filtra sempre por ownerUserId; retorna 404 para cofres de terceiros
    const vault = await deps.repos.vaults.findByIdForOwner(idCheck.data, auth.userId);
    if (!vault) {
      return reply.status(404).send({
        error: { code: ERROR_CODES.NOT_FOUND, message: 'Cofre não encontrado.' },
      });
    }

    const [stats, linkedDevices] = await Promise.all([
      deps.repos.vaults.getStats(vault.id),
      deps.repos.vaults.listDevicesForVault(vault.id),
    ]);

    return {
      vault: {
        ...serializeVault(vault),
        stats,
      },
      devices: linkedDevices.map((d) => ({
        id: d.id,
        name: d.name,
        platform: d.platform,
        appVersion: d.appVersion,
        status: d.revokedAt ? 'revoked' : 'active',
        lastSyncedSeq: d.lastSyncedSeq,
        linkedAt: d.linkedAt.toISOString(),
        lastSyncedAt: d.lastSyncedAt ? d.lastSyncedAt.toISOString() : null,
      })),
    };
  });

  app.patch('/api/v1/vaults/:vaultId', { preHandler: deps.requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    const params = request.params as { vaultId?: string };
    const idCheck = uuidSchema.safeParse(params.vaultId);
    if (!idCheck.success) {
      return reply.status(400).send({
        error: { code: ERROR_CODES.INVALID_INPUT, message: 'ID de cofre inválido.' },
      });
    }

    const bodyCheck = updateVaultRequestSchema.safeParse(request.body);
    if (!bodyCheck.success) {
      return reply.status(400).send({
        error: { code: ERROR_CODES.INVALID_INPUT, message: 'Parâmetros de atualização inválidos.' },
      });
    }

    const updated = await deps.repos.vaults.updateForOwner(idCheck.data, auth.userId, {
      ...(bodyCheck.data.displayName !== undefined
        ? { displayName: bodyCheck.data.displayName }
        : {}),
      ...(bodyCheck.data.encryptedNameBase64
        ? { encryptedName: Buffer.from(bodyCheck.data.encryptedNameBase64, 'base64') }
        : {}),
      ...(bodyCheck.data.retentionDays !== undefined
        ? { retentionDays: bodyCheck.data.retentionDays }
        : {}),
      ...(bodyCheck.data.maxRevisionsPerFile !== undefined
        ? { maxRevisionsPerFile: bodyCheck.data.maxRevisionsPerFile }
        : {}),
    });

    if (!updated) {
      return reply.status(404).send({
        error: { code: ERROR_CODES.NOT_FOUND, message: 'Cofre não encontrado.' },
      });
    }

    return { vault: serializeVault(updated) };
  });

  app.delete('/api/v1/vaults/:vaultId', { preHandler: deps.requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    const params = request.params as { vaultId?: string };
    const idCheck = uuidSchema.safeParse(params.vaultId);
    if (!idCheck.success) {
      return reply.status(400).send({
        error: { code: ERROR_CODES.INVALID_INPUT, message: 'ID de cofre inválido.' },
      });
    }

    const deleted = await deps.repos.vaults.softDeleteForOwner(idCheck.data, auth.userId);
    if (!deleted) {
      return reply.status(404).send({
        error: { code: ERROR_CODES.NOT_FOUND, message: 'Cofre não encontrado.' },
      });
    }

    await deps.repos.auditLogs.record({
      userId: auth.userId,
      deviceId: auth.deviceId,
      eventType: 'vault_deleted',
      ipAddress: request.ip,
      metadata: { vaultId: idCheck.data },
    });

    return reply.status(204).send();
  });

  app.post(
    '/api/v1/vaults/:vaultId/devices',
    { preHandler: deps.requireAuth },
    async (request, reply) => {
      const auth = request.auth!;
      const params = request.params as { vaultId?: string };
      const idCheck = uuidSchema.safeParse(params.vaultId);
      if (!idCheck.success) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'ID de cofre inválido.' },
        });
      }

      const bodyCheck = linkVaultDeviceRequestSchema.safeParse(request.body ?? {});
      if (!bodyCheck.success) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'Parâmetros inválidos.' },
        });
      }

      const targetDeviceId = bodyCheck.data.deviceId ?? auth.deviceId;

      // Valida propriedade tanto do cofre quanto do dispositivo
      const [vault, device] = await Promise.all([
        deps.repos.vaults.findByIdForOwner(idCheck.data, auth.userId),
        deps.repos.devices.findByIdForUser(targetDeviceId, auth.userId),
      ]);

      if (!vault) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Cofre não encontrado.' },
        });
      }
      if (!device || device.revokedAt !== null) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Dispositivo não encontrado ou revogado.' },
        });
      }

      const link = await deps.repos.vaults.linkDevice(vault.id, device.id);
      return reply.status(200).send({
        link: {
          vaultId: link.vaultId,
          deviceId: link.deviceId,
          linkedAt: link.linkedAt.toISOString(),
          lastSyncedSeq: link.lastSyncedSeq,
        },
      });
    },
  );

  app.delete(
    '/api/v1/vaults/:vaultId/devices/:deviceId',
    { preHandler: deps.requireAuth },
    async (request, reply) => {
      const auth = request.auth!;
      const params = request.params as { vaultId?: string; deviceId?: string };
      const vaultIdCheck = uuidSchema.safeParse(params.vaultId);
      const deviceIdCheck = uuidSchema.safeParse(params.deviceId);

      if (!vaultIdCheck.success || !deviceIdCheck.success) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'Identificadores inválidos.' },
        });
      }

      const vault = await deps.repos.vaults.findByIdForOwner(vaultIdCheck.data, auth.userId);
      if (!vault) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Cofre não encontrado.' },
        });
      }

      await deps.repos.vaults.unlinkDevice(vault.id, deviceIdCheck.data);
      return reply.status(204).send();
    },
  );
}
