import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import {
  changesQuerySchema,
  ERROR_CODES,
  manifestQuerySchema,
  restoreFileRequestSchema,
  uuidSchema,
} from '@vaultbridge/shared';
import type { FileRevisionRecord, ServerRepositories } from '../../database/repositories/types.js';
import type { WsHub } from '../../websocket/ws-hub.js';

export interface SyncRoutesDeps {
  repos: ServerRepositories;
  requireAuth: preHandlerHookHandler;
  wsHub?: WsHub;
}

function serializeRevisionChange(rev: FileRevisionRecord) {
  return {
    fileId: rev.fileId,
    entryType: rev.entryType,
    revision: rev.revision,
    seq: rev.seq,
    pathHmac: rev.pathHmac.toString('hex'),
    encryptedMetadataBase64: rev.encryptedMetadata.toString('base64'),
    chunks: rev.chunkManifest,
    isDeleted: rev.isDeleted,
    retentionUntil: null,
    deviceId: rev.deviceId,
    updatedAt: rev.createdAt.toISOString(),
  };
}

export async function registerSyncRoutes(
  app: FastifyInstance,
  deps: SyncRoutesDeps,
): Promise<void> {
  app.get(
    '/api/v1/vaults/:vaultId/manifest',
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

      const vault = await deps.repos.vaults.findByIdForOwner(idCheck.data, auth.userId);
      if (!vault) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Cofre não encontrado.' },
        });
      }

      const queryCheck = manifestQuerySchema.safeParse(request.query);
      if (!queryCheck.success) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'Parâmetros de paginação inválidos.' },
        });
      }

      const manifest = await deps.repos.sync.getManifest(
        vault.id,
        queryCheck.data.limit,
        queryCheck.data.offset,
      );

      await deps.repos.sync.updateDeviceSyncCursor(vault.id, auth.deviceId, manifest.latestSeq);

      return {
        latestSeq: manifest.latestSeq,
        hasMore: manifest.hasMore,
        entries: manifest.entries.map(({ file, chunks }) => ({
          fileId: file.id,
          entryType: file.entryType,
          revision: file.currentRevision,
          seq: file.currentSeq,
          pathHmac: file.pathHmac.toString('hex'),
          encryptedMetadataBase64: file.encryptedMetadata.toString('base64'),
          chunks,
          isDeleted: file.isDeleted,
          retentionUntil: file.retentionUntil ? file.retentionUntil.toISOString() : null,
          deviceId: file.updatedByDeviceId,
          updatedAt: file.updatedAt.toISOString(),
        })),
      };
    },
  );

  app.get(
    '/api/v1/vaults/:vaultId/changes',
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

      const vault = await deps.repos.vaults.findByIdForOwner(idCheck.data, auth.userId);
      if (!vault) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Cofre não encontrado.' },
        });
      }

      const queryCheck = changesQuerySchema.safeParse(request.query);
      if (!queryCheck.success) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'Parâmetros de consulta inválidos.' },
        });
      }

      const delta = await deps.repos.sync.getChangesSince(
        vault.id,
        queryCheck.data.sinceSeq,
        queryCheck.data.limit,
      );

      if (!delta.hasMore) {
        await deps.repos.sync.updateDeviceSyncCursor(vault.id, auth.deviceId, delta.latestSeq);
      }

      return {
        latestSeq: delta.latestSeq,
        hasMore: delta.hasMore,
        changes: delta.changes.map(serializeRevisionChange),
      };
    },
  );

  app.get(
    '/api/v1/vaults/:vaultId/trash',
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

      const vault = await deps.repos.vaults.findByIdForOwner(idCheck.data, auth.userId);
      if (!vault) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Cofre não encontrado.' },
        });
      }

      const items = await deps.repos.sync.listTrash(vault.id);
      return {
        items: items.map(({ file, lastNonDeletedRevision }) => ({
          fileId: file.id,
          entryType: file.entryType,
          currentRevision: file.currentRevision,
          deletedAt: file.deletedAt ? file.deletedAt.toISOString() : null,
          retentionUntil: file.retentionUntil ? file.retentionUntil.toISOString() : null,
          encryptedMetadataBase64: (
            lastNonDeletedRevision?.encryptedMetadata ?? file.encryptedMetadata
          ).toString('base64'),
          restorableRevision: lastNonDeletedRevision?.revision ?? null,
        })),
      };
    },
  );

  app.get(
    '/api/v1/vaults/:vaultId/files/:fileId/revisions',
    { preHandler: deps.requireAuth },
    async (request, reply) => {
      const auth = request.auth!;
      const params = request.params as { vaultId?: string; fileId?: string };
      const vaultIdCheck = uuidSchema.safeParse(params.vaultId);
      const fileIdCheck = uuidSchema.safeParse(params.fileId);
      if (!vaultIdCheck.success || !fileIdCheck.success) {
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

      const revisions = await deps.repos.sync.listFileRevisions(vault.id, fileIdCheck.data);
      return {
        revisions: revisions.map(serializeRevisionChange),
      };
    },
  );

  app.post(
    '/api/v1/vaults/:vaultId/files/:fileId/restore',
    { preHandler: deps.requireAuth },
    async (request, reply) => {
      const auth = request.auth!;
      const params = request.params as { vaultId?: string; fileId?: string };
      const vaultIdCheck = uuidSchema.safeParse(params.vaultId);
      const fileIdCheck = uuidSchema.safeParse(params.fileId);
      if (!vaultIdCheck.success || !fileIdCheck.success) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'Identificadores inválidos.' },
        });
      }

      const bodyCheck = restoreFileRequestSchema.safeParse(request.body);
      if (!bodyCheck.success) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'Dados de restauração inválidos.' },
        });
      }

      const vault = await deps.repos.vaults.findByIdForOwner(vaultIdCheck.data, auth.userId);
      if (!vault) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Cofre não encontrado.' },
        });
      }

      const currentFile = await deps.repos.sync.findFile(vault.id, fileIdCheck.data);
      if (!currentFile) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Arquivo não encontrado no histórico.' },
        });
      }

      const sourceRev =
        bodyCheck.data.targetRevision !== undefined
          ? await deps.repos.sync.findFileRevision(
              vault.id,
              fileIdCheck.data,
              bodyCheck.data.targetRevision,
            )
          : await deps.repos.sync.findLatestNonDeletedRevision(vault.id, fileIdCheck.data);

      if (!sourceRev || sourceRev.isDeleted) {
        return reply.status(404).send({
          error: {
            code: ERROR_CODES.NOT_FOUND,
            message: 'Nenhuma revisão válida encontrada para restauração.',
          },
        });
      }

      const result = await deps.repos.sync.commitFileRevision({
        vaultId: vault.id,
        fileId: fileIdCheck.data,
        deviceId: auth.deviceId,
        entryType: sourceRev.entryType,
        expectedBaseRevision: currentFile.currentRevision,
        idempotencyKey: bodyCheck.data.idempotencyKey,
        pathHmac: Buffer.from(bodyCheck.data.pathHmacHex, 'hex'),
        encryptedMetadata: Buffer.from(bodyCheck.data.encryptedMetadataBase64, 'base64'),
        chunks: sourceRev.chunkManifest,
        isDeleted: false,
        retentionUntil: null,
      });

      if (result.status === 'path_conflict') {
        return reply.status(409).send({
          error: {
            code: ERROR_CODES.PATH_CONFLICT,
            message: 'Já existe outro arquivo ativo neste mesmo caminho.',
            details: { conflictingFileId: result.conflictingFileId },
          },
        });
      }

      if (result.status === 'revision_conflict') {
        return reply.status(409).send({
          error: {
            code: ERROR_CODES.CONFLICT,
            message: 'O arquivo foi alterado concorrentemente durante a restauração.',
            details: {
              currentRevision: result.currentRevision,
              currentSeq: result.currentSeq,
            },
          },
        });
      }

      if (result.status === 'committed') {
        deps.wsHub?.broadcastVaultChanged(vault.id, result.revision.seq, auth.deviceId);
      }

      return reply.status(200).send({
        restored: serializeRevisionChange(result.revision),
      });
    },
  );
}
