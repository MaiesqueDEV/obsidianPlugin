import type { FastifyReply, FastifyRequest } from 'fastify';
import { ERROR_CODES } from '@vaultbridge/shared';
import type { ServerRepositories } from '../database/repositories/types.js';
import type { RevocationStore } from '../security/revocation-store.js';
import type { AccessTokenClaims, TokenService } from '../security/tokens.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AccessTokenClaims;
  }
}

export interface AuthGuardDeps {
  tokenService: TokenService;
  revocationStore: RevocationStore;
  repos: ServerRepositories;
}

export function createAuthPreHandler(deps: AuthGuardDeps) {
  return async function authPreHandler(request: FastifyRequest, reply: FastifyReply) {
    const header = request.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return reply.status(401).send({
        error: {
          code: ERROR_CODES.UNAUTHORIZED,
          message: 'Autenticação obrigatória.',
        },
      });
    }

    const token = header.slice('Bearer '.length).trim();
    const claims = await deps.tokenService.verifyAccessToken(token);
    if (!claims) {
      return reply.status(401).send({
        error: {
          code: ERROR_CODES.UNAUTHORIZED,
          message: 'Token de acesso inválido ou expirado.',
        },
      });
    }

    if (
      deps.revocationStore.isDeviceRevoked(claims.deviceId) ||
      deps.revocationStore.isFamilyRevoked(claims.familyId)
    ) {
      return reply.status(403).send({
        error: {
          code: ERROR_CODES.DEVICE_REVOKED,
          message: 'Este dispositivo ou sessão foi revogado.',
        },
      });
    }

    // Validação definitiva contra o estado persistido do dispositivo e do usuário
    const device = await deps.repos.devices.findByIdForUser(claims.deviceId, claims.userId);
    if (!device || device.revokedAt !== null) {
      deps.revocationStore.revokeDevice(claims.deviceId, deps.tokenService.accessTokenTtlSeconds);
      return reply.status(403).send({
        error: {
          code: ERROR_CODES.DEVICE_REVOKED,
          message: 'Dispositivo revogado ou inexistente.',
        },
      });
    }

    const user = await deps.repos.users.findById(claims.userId);
    if (!user || !user.isActive) {
      return reply.status(403).send({
        error: {
          code: ERROR_CODES.FORBIDDEN,
          message: 'Conta inativa ou sem permissão.',
        },
      });
    }

    request.auth = claims;
  };
}
