import { createHash, randomUUID } from 'node:crypto';
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  preHandlerHookHandler,
} from 'fastify';
import {
  commitFileRequestSchema,
  deleteFileRequestSchema,
  ERROR_CODES,
  hexSha256Schema,
  initUploadRequestSchema,
  uuidSchema,
  type ChunkManifestEntry,
} from '@vaultbridge/shared';
import type { ServerConfig } from '../../config/env.js';
import type { ServerRepositories } from '../../database/repositories/types.js';
import type { BlobStorageAdapter } from '../../storage/blob-storage.js';
import type { WsHub } from '../../websocket/ws-hub.js';

export interface FilesRoutesDeps {
  config: ServerConfig;
  repos: ServerRepositories;
  storage: BlobStorageAdapter;
  requireAuth: preHandlerHookHandler;
  wsHub?: WsHub;
}

export async function registerFileRoutes(
  app: FastifyInstance,
  deps: FilesRoutesDeps,
): Promise<void> {
  // Parser binário dedicado para upload de chunks criptografados
  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer', bodyLimit: deps.config.MAX_CHUNK_SIZE_BYTES },
    (_req, body, done) => {
      done(null, body);
    },
  );

  app.post(
    '/api/v1/vaults/:vaultId/uploads/init',
    { preHandler: deps.requireAuth },
    async (request, reply) => {
      const auth = request.auth!;
      const params = request.params as { vaultId?: string };
      const vaultIdCheck = uuidSchema.safeParse(params.vaultId);
      if (!vaultIdCheck.success) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'ID de cofre inválido.' },
        });
      }

      const bodyCheck = initUploadRequestSchema.safeParse(request.body);
      if (!bodyCheck.success) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'Parâmetros de upload inválidos.' },
        });
      }

      const vault = await deps.repos.vaults.findByIdForOwner(vaultIdCheck.data, auth.userId);
      if (!vault) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Cofre não encontrado.' },
        });
      }

      if (bodyCheck.data.totalEncryptedSize > deps.config.MAX_FILE_SIZE_BYTES) {
        return reply.status(413).send({
          error: {
            code: ERROR_CODES.PAYLOAD_TOO_LARGE,
            message: 'Arquivo excede o tamanho máximo permitido pelo servidor.',
          },
        });
      }

      const user = await deps.repos.users.findById(auth.userId);
      if (user) {
        const usedBytes = await deps.repos.sync.getUserTotalEncryptedBytes(auth.userId);
        if (usedBytes + bodyCheck.data.totalEncryptedSize > user.storageQuotaBytes) {
          return reply.status(413).send({
            error: {
              code: ERROR_CODES.QUOTA_EXCEEDED,
              message: 'Cota de armazenamento da conta excedida.',
            },
          });
        }
      }

      const expiresAt = new Date(
        Date.now() + deps.config.UPLOAD_SESSION_TTL_MINUTES * 60 * 1000,
      );

      const session = await deps.repos.sync.createUploadSession({
        vaultId: vault.id,
        userId: auth.userId,
        deviceId: auth.deviceId,
        fileId: bodyCheck.data.fileId,
        totalChunks: bodyCheck.data.totalChunks,
        expiresAt,
      });

      return reply.status(201).send({
        uploadSessionId: session.id,
        fileId: session.fileId,
        totalChunks: session.totalChunks,
        expiresAt: session.expiresAt.toISOString(),
        receivedChunkIndices: [],
      });
    },
  );

  app.get(
    '/api/v1/vaults/:vaultId/uploads/:uploadId',
    { preHandler: deps.requireAuth },
    async (request, reply) => {
      const auth = request.auth!;
      const params = request.params as { vaultId?: string; uploadId?: string };
      const vaultIdCheck = uuidSchema.safeParse(params.vaultId);
      const uploadIdCheck = uuidSchema.safeParse(params.uploadId);
      if (!vaultIdCheck.success || !uploadIdCheck.success) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'Identificadores inválidos.' },
        });
      }

      const session = await deps.repos.sync.findUploadSessionForOwner(
        uploadIdCheck.data,
        vaultIdCheck.data,
        auth.userId,
      );
      if (!session || session.expiresAt.getTime() <= Date.now()) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Sessão de upload não encontrada ou expirada.' },
        });
      }

      return {
        uploadSessionId: session.id,
        fileId: session.fileId,
        totalChunks: session.totalChunks,
        expiresAt: session.expiresAt.toISOString(),
        receivedChunkIndices: Object.keys(session.receivedChunks)
          .map(Number)
          .sort((a, b) => a - b),
      };
    },
  );

  app.put(
    '/api/v1/vaults/:vaultId/uploads/:uploadId/chunks/:index',
    { preHandler: deps.requireAuth },
    async (request, reply) => {
      const auth = request.auth!;
      const params = request.params as { vaultId?: string; uploadId?: string; index?: string };
      const vaultIdCheck = uuidSchema.safeParse(params.vaultId);
      const uploadIdCheck = uuidSchema.safeParse(params.uploadId);
      const chunkIndex = Number.parseInt(params.index ?? '', 10);

      if (
        !vaultIdCheck.success ||
        !uploadIdCheck.success ||
        Number.isNaN(chunkIndex) ||
        chunkIndex < 0
      ) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'Parâmetros de chunk inválidos.' },
        });
      }

      const session = await deps.repos.sync.findUploadSessionForOwner(
        uploadIdCheck.data,
        vaultIdCheck.data,
        auth.userId,
      );
      if (!session || session.expiresAt.getTime() <= Date.now()) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Sessão de upload não encontrada ou expirada.' },
        });
      }

      if (chunkIndex >= session.totalChunks) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'Índice de chunk fora do intervalo.' },
        });
      }

      const rawBody = request.body;
      if (!Buffer.isBuffer(rawBody) || rawBody.byteLength === 0) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'Corpo binário do chunk obrigatório.' },
        });
      }

      if (rawBody.byteLength > deps.config.MAX_CHUNK_SIZE_BYTES) {
        return reply.status(413).send({
          error: { code: ERROR_CODES.PAYLOAD_TOO_LARGE, message: 'Chunk excede o tamanho máximo.' },
        });
      }

      const expectedHashHeader = request.headers['x-chunk-sha256'];
      const actualHash = createHash('sha256').update(rawBody).digest('hex');

      if (typeof expectedHashHeader === 'string') {
        const hashValid = hexSha256Schema.safeParse(expectedHashHeader);
        if (!hashValid.success || hashValid.data.toLowerCase() !== actualHash) {
          return reply.status(422).send({
            error: {
              code: ERROR_CODES.INTEGRITY_ERROR,
              message: 'Hash SHA-256 do bloco não confere (possível corrupção em trânsito).',
            },
          });
        }
      }

      const blobId = randomUUID();
      const storageKey = deps.storage.buildStorageKey(session.vaultId, blobId);
      await deps.storage.put(
        storageKey,
        new Uint8Array(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength),
      );

      const entry = await deps.repos.sync.recordUploadedChunk({
        uploadId: session.id,
        vaultId: session.vaultId,
        chunkIndex,
        blobId,
        storageKey,
        encryptedSize: rawBody.byteLength,
        ciphertextSha256: actualHash,
      });

      return reply.status(200).send({ chunk: entry });
    },
  );

  app.post(
    '/api/v1/vaults/:vaultId/files/:fileId/commit',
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

      const bodyCheck = commitFileRequestSchema.safeParse(request.body);
      if (!bodyCheck.success) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'Payload de commit inválido.' },
        });
      }

      const vault = await deps.repos.vaults.findByIdForOwner(vaultIdCheck.data, auth.userId);
      if (!vault) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Cofre não encontrado.' },
        });
      }

      const body = bodyCheck.data;
      let chunks: ChunkManifestEntry[] = [];

      if (body.entryType === 'file') {
        if (body.uploadSessionId) {
          const session = await deps.repos.sync.findUploadSessionForOwner(
            body.uploadSessionId,
            vault.id,
            auth.userId,
          );
          if (!session || session.fileId !== fileIdCheck.data) {
            return reply.status(404).send({
              error: { code: ERROR_CODES.NOT_FOUND, message: 'Sessão de upload inválida.' },
            });
          }

          for (let i = 0; i < session.totalChunks; i++) {
            const c = session.receivedChunks[String(i)];
            if (!c) {
              return reply.status(400).send({
                error: {
                  code: ERROR_CODES.INVALID_INPUT,
                  message: `Chunk ${i} ainda não foi enviado nesta sessão.`,
                },
              });
            }
            chunks.push(c);
          }
        } else if (body.reuseChunkManifest) {
          // Valida que todos os blobs reutilizados pertencem a este mesmo cofre (anti-IDOR!)
          for (const entry of body.reuseChunkManifest) {
            const blob = await deps.repos.sync.findBlobForVault(entry.blobId, vault.id);
            if (!blob || blob.ciphertextSha256 !== entry.ciphertextSha256) {
              return reply.status(400).send({
                error: {
                  code: ERROR_CODES.INTEGRITY_ERROR,
                  message: 'Manifesto de chunks reutilizados inválido ou não pertencente ao cofre.',
                },
              });
            }
          }
          chunks = body.reuseChunkManifest;
        }
      }

      const commitRes = await deps.repos.sync.commitFileRevision({
        vaultId: vault.id,
        fileId: fileIdCheck.data,
        deviceId: auth.deviceId,
        entryType: body.entryType,
        expectedBaseRevision: body.expectedBaseRevision,
        idempotencyKey: body.idempotencyKey,
        pathHmac: Buffer.from(body.pathHmacHex, 'hex'),
        encryptedMetadata: Buffer.from(body.encryptedMetadataBase64, 'base64'),
        chunks,
        isDeleted: false,
        retentionUntil: null,
      });

      if (commitRes.status === 'revision_conflict') {
        return reply.status(409).send({
          error: {
            code: ERROR_CODES.CONFLICT,
            message: 'Conflito de revisão detectado. Sincronize alterações remotas antes de enviar.',
            details: {
              currentRevision: commitRes.currentRevision,
              currentSeq: commitRes.currentSeq,
            },
          },
        });
      }

      if (commitRes.status === 'path_conflict') {
        return reply.status(409).send({
          error: {
            code: ERROR_CODES.PATH_CONFLICT,
            message: 'Já existe outro arquivo ativo com este caminho.',
            details: { conflictingFileId: commitRes.conflictingFileId },
          },
        });
      }

      if (body.uploadSessionId) {
        await deps.repos.sync.deleteUploadSession(body.uploadSessionId);
      }

      await deps.repos.sync.updateDeviceSyncCursor(vault.id, auth.deviceId, commitRes.revision.seq);

      if (commitRes.status === 'committed') {
        deps.wsHub?.broadcastVaultChanged(vault.id, commitRes.revision.seq, auth.deviceId);
      }

      return reply.status(200).send({
        fileId: commitRes.revision.fileId,
        revision: commitRes.revision.revision,
        seq: commitRes.revision.seq,
        idempotentReplay: commitRes.status === 'idempotent_replay',
        chunks: commitRes.revision.chunkManifest,
        updatedAt: commitRes.revision.createdAt.toISOString(),
      });
    },
  );

  const handleDeleteFile = async (request: FastifyRequest, reply: FastifyReply) => {
    const auth = request.auth!;
    const params = request.params as { vaultId?: string; fileId?: string };
    const vaultIdCheck = uuidSchema.safeParse(params.vaultId);
    const fileIdCheck = uuidSchema.safeParse(params.fileId);
    if (!vaultIdCheck.success || !fileIdCheck.success) {
      return reply.status(400).send({
        error: { code: ERROR_CODES.INVALID_INPUT, message: 'Identificadores inválidos.' },
      });
    }

    const bodyCheck = deleteFileRequestSchema.safeParse(request.body);
    if (!bodyCheck.success) {
      return reply.status(400).send({
        error: { code: ERROR_CODES.INVALID_INPUT, message: 'Dados de exclusão inválidos.' },
      });
    }

    const vault = await deps.repos.vaults.findByIdForOwner(vaultIdCheck.data, auth.userId);
    if (!vault) {
      return reply.status(404).send({
        error: { code: ERROR_CODES.NOT_FOUND, message: 'Cofre não encontrado.' },
      });
    }

    const existingFile = await deps.repos.sync.findFile(vault.id, fileIdCheck.data);
    if (!existingFile) {
      return reply.status(404).send({
        error: { code: ERROR_CODES.NOT_FOUND, message: 'Arquivo não encontrado.' },
      });
    }

    const retentionUntil = new Date(
      Date.now() + vault.retentionDays * 24 * 60 * 60 * 1000,
    );

    const commitRes = await deps.repos.sync.commitFileRevision({
      vaultId: vault.id,
      fileId: fileIdCheck.data,
      deviceId: auth.deviceId,
      entryType: existingFile.entryType,
      expectedBaseRevision: bodyCheck.data.expectedBaseRevision,
      idempotencyKey: bodyCheck.data.idempotencyKey,
      pathHmac: existingFile.pathHmac,
      encryptedMetadata: Buffer.from(bodyCheck.data.encryptedMetadataBase64, 'base64'),
      chunks: [],
      isDeleted: true,
      retentionUntil,
    });

    if (commitRes.status === 'revision_conflict') {
      return reply.status(409).send({
        error: {
          code: ERROR_CODES.CONFLICT,
          message: 'Arquivo foi modificado remotamente antes da exclusão.',
          details: {
            currentRevision: commitRes.currentRevision,
            currentSeq: commitRes.currentSeq,
          },
        },
      });
    }

    if (commitRes.status === 'path_conflict') {
      return reply.status(409).send({
        error: { code: ERROR_CODES.CONFLICT, message: 'Conflito ao registrar exclusão.' },
      });
    }

    await deps.repos.sync.updateDeviceSyncCursor(vault.id, auth.deviceId, commitRes.revision.seq);

    if (commitRes.status === 'committed') {
      deps.wsHub?.broadcastVaultChanged(vault.id, commitRes.revision.seq, auth.deviceId);
    }

    return reply.status(200).send({
      fileId: commitRes.revision.fileId,
      revision: commitRes.revision.revision,
      seq: commitRes.revision.seq,
      isDeleted: true,
      retentionUntil: retentionUntil.toISOString(),
    });
  };

  app.delete(
    '/api/v1/vaults/:vaultId/files/:fileId',
    { preHandler: deps.requireAuth },
    handleDeleteFile,
  );

  // Rota equivalente via POST para máxima compatibilidade com stacks HTTP móveis / proxies que descartam body em DELETE
  app.post(
    '/api/v1/vaults/:vaultId/files/:fileId/delete',
    { preHandler: deps.requireAuth },
    handleDeleteFile,
  );

  app.get(
    '/api/v1/vaults/:vaultId/blobs/:blobId',
    { preHandler: deps.requireAuth },
    async (request, reply) => {
      const auth = request.auth!;
      const params = request.params as { vaultId?: string; blobId?: string };
      const vaultIdCheck = uuidSchema.safeParse(params.vaultId);
      const blobIdCheck = uuidSchema.safeParse(params.blobId);
      if (!vaultIdCheck.success || !blobIdCheck.success) {
        return reply.status(400).send({
          error: { code: ERROR_CODES.INVALID_INPUT, message: 'Identificadores inválidos.' },
        });
      }

      // Autorização em duas camadas: 1) usuário é dono do cofre; 2) blob pertence a este cofre
      const vault = await deps.repos.vaults.findByIdForOwner(vaultIdCheck.data, auth.userId);
      if (!vault) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Cofre não encontrado.' },
        });
      }

      const blob = await deps.repos.sync.findBlobForVault(blobIdCheck.data, vault.id);
      if (!blob) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Bloco não encontrado.' },
        });
      }

      const data = await deps.storage.get(blob.storageKey);
      if (!data) {
        return reply.status(404).send({
          error: { code: ERROR_CODES.NOT_FOUND, message: 'Conteúdo do bloco indisponível.' },
        });
      }

      return reply
        .header('Content-Type', 'application/octet-stream')
        .header('X-Chunk-Sha256', blob.ciphertextSha256)
        .header('Cache-Control', 'private, max-age=31536000, immutable')
        .send(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    },
  );
}
