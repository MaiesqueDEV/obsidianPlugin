import type { FastifyInstance } from 'fastify';
import type { WsClientMessage, WsServerMessage } from '@vaultbridge/sync-protocol';

interface WsSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'close', listener: () => void): unknown;
  on(event: 'message', listener: (data: Buffer | string) => void): unknown;
}
import { ERROR_CODES, uuidSchema } from '@vaultbridge/shared';
import type { ServerRepositories } from '../database/repositories/types.js';
import type { RevocationStore } from '../security/revocation-store.js';
import type { TokenService } from '../security/tokens.js';

interface ConnectedClient {
  socket: WsSocketLike;
  userId: string;
  deviceId: string;
  familyId: string;
  subscribedVaults: Set<string>;
  lastPongMs: number;
}

export interface WsHubDeps {
  repos: ServerRepositories;
  tokenService: TokenService;
  revocationStore: RevocationStore;
}

/**
 * Hub WebSocket para sinalização em tempo real de alterações de cofre.
 * Segurança:
 * - Nenhum token trafega na URL (evita vazamento em logs de proxy/Traefik).
 * - Autenticação obrigatória via primeiro frame JSON em até 5 segundos.
 * - Valida propriedade do cofre antes de aceitar subscrição.
 * - Encerra conexões imediatamente com código 4001 ao revogar dispositivo.
 */
export class WsHub {
  private readonly clients = new Set<ConnectedClient>();
  private readonly deps: WsHubDeps;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(deps: WsHubDeps) {
    this.deps = deps;
  }

  startHeartbeat(intervalMs = 30_000): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const client of this.clients) {
        if (now - client.lastPongMs > intervalMs * 3) {
          client.socket.close(4002, 'Heartbeat timeout');
          this.clients.delete(client);
          continue;
        }
        this.send(client.socket, { type: 'ping', ts: now });
      }
    }, intervalMs);
    this.heartbeatTimer.unref();
  }

  stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const client of this.clients) {
      client.socket.close(1001, 'Server shutting down');
    }
    this.clients.clear();
  }

  private send(socket: WsSocketLike, message: WsServerMessage): void {
    if (socket.readyState === 1) {
      socket.send(JSON.stringify(message));
    }
  }

  broadcastVaultChanged(vaultId: string, latestSeq: number, originDeviceId: string): void {
    for (const client of this.clients) {
      if (client.subscribedVaults.has(vaultId) && client.deviceId !== originDeviceId) {
        this.send(client.socket, {
          type: 'vault_changed',
          vaultId,
          latestSeq,
          originDeviceId,
        });
      }
    }
  }

  disconnectDevice(deviceId: string, reason: 'device_revoked' | 'session_expired' = 'device_revoked'): void {
    for (const client of Array.from(this.clients)) {
      if (client.deviceId === deviceId) {
        this.send(client.socket, { type: 'revoked', reason });
        client.socket.close(4001, 'Device revoked');
        this.clients.delete(client);
      }
    }
  }

  registerRoute(app: FastifyInstance): void {
    app.get('/api/v1/ws', { websocket: true }, (socket) => {
      let authenticatedClient: ConnectedClient | null = null;

      const authTimeout = setTimeout(() => {
        if (!authenticatedClient) {
          this.send(socket, {
            type: 'error',
            code: ERROR_CODES.UNAUTHORIZED,
            message: 'Tempo limite de autenticação excedido.',
          });
          socket.close(4000, 'Auth timeout');
        }
      }, 5_000);
      authTimeout.unref();

      socket.on('close', () => {
        clearTimeout(authTimeout);
        if (authenticatedClient) {
          this.clients.delete(authenticatedClient);
        }
      });

      socket.on('message', async (rawData: Buffer | string) => {
        let msg: WsClientMessage;
        try {
          msg = JSON.parse(rawData.toString()) as WsClientMessage;
        } catch {
          this.send(socket, {
            type: 'error',
            code: ERROR_CODES.INVALID_INPUT,
            message: 'Frame WebSocket inválido.',
          });
          return;
        }

        if (!authenticatedClient) {
          if (msg.type !== 'auth' || typeof msg.accessToken !== 'string') {
            this.send(socket, {
              type: 'error',
              code: ERROR_CODES.UNAUTHORIZED,
              message: 'O primeiro frame deve ser de autenticação.',
            });
            socket.close(4000, 'Auth required');
            return;
          }

          const claims = await this.deps.tokenService.verifyAccessToken(msg.accessToken);
          if (
            !claims ||
            this.deps.revocationStore.isDeviceRevoked(claims.deviceId) ||
            this.deps.revocationStore.isFamilyRevoked(claims.familyId)
          ) {
            this.send(socket, { type: 'revoked', reason: 'device_revoked' });
            socket.close(4001, 'Unauthorized');
            return;
          }

          const device = await this.deps.repos.devices.findByIdForUser(
            claims.deviceId,
            claims.userId,
          );
          if (!device || device.revokedAt !== null) {
            this.send(socket, { type: 'revoked', reason: 'device_revoked' });
            socket.close(4001, 'Device revoked');
            return;
          }

          clearTimeout(authTimeout);
          authenticatedClient = {
            socket,
            userId: claims.userId,
            deviceId: claims.deviceId,
            familyId: claims.familyId,
            subscribedVaults: new Set(),
            lastPongMs: Date.now(),
          };
          this.clients.add(authenticatedClient);
          this.send(socket, { type: 'authenticated', deviceId: claims.deviceId });
          return;
        }

        if (msg.type === 'pong') {
          authenticatedClient.lastPongMs = Date.now();
          return;
        }

        if (msg.type === 'subscribe') {
          const parsedId = uuidSchema.safeParse(msg.vaultId);
          if (!parsedId.success) {
            this.send(socket, {
              type: 'error',
              code: ERROR_CODES.INVALID_INPUT,
              message: 'vaultId inválido.',
            });
            return;
          }
          // Isolamento: só permite assinar cofres do próprio usuário
          const vault = await this.deps.repos.vaults.findByIdForOwner(
            parsedId.data,
            authenticatedClient.userId,
          );
          if (!vault) {
            this.send(socket, {
              type: 'error',
              code: ERROR_CODES.NOT_FOUND,
              message: 'Cofre não encontrado.',
            });
            return;
          }
          authenticatedClient.subscribedVaults.add(vault.id);
          this.send(socket, { type: 'subscribed', vaultId: vault.id });
          return;
        }

        if (msg.type === 'unsubscribe' && typeof msg.vaultId === 'string') {
          authenticatedClient.subscribedVaults.delete(msg.vaultId);
        }
      });
    });
  }
}
