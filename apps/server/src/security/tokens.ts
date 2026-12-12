import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

export interface AccessTokenClaims {
  userId: string;
  deviceId: string;
  familyId: string;
  role: 'admin' | 'user';
  jti: string;
}

const JWT_ISSUER = 'vaultbridge-server';
const JWT_AUDIENCE = 'vaultbridge-client';

export class TokenService {
  private readonly secretKey: Uint8Array;
  readonly accessTokenTtlSeconds: number;

  constructor(jwtSecret: string, accessTokenTtlSeconds: number) {
    if (jwtSecret.length < 32) {
      throw new Error('JWT_SECRET deve ter pelo menos 32 caracteres.');
    }
    this.secretKey = new TextEncoder().encode(jwtSecret);
    this.accessTokenTtlSeconds = accessTokenTtlSeconds;
  }

  async signAccessToken(claims: Omit<AccessTokenClaims, 'jti'>): Promise<string> {
    const jti = randomUUID();
    return new SignJWT({
      dev: claims.deviceId,
      fid: claims.familyId,
      role: claims.role,
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(claims.userId)
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setJti(jti)
      .setIssuedAt()
      .setExpirationTime(`${this.accessTokenTtlSeconds}s`)
      .sign(this.secretKey);
  }

  async verifyAccessToken(token: string): Promise<AccessTokenClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.secretKey, {
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        algorithms: ['HS256'],
      });

      if (
        typeof payload.sub !== 'string' ||
        typeof payload.dev !== 'string' ||
        typeof payload.fid !== 'string' ||
        typeof payload.jti !== 'string' ||
        (payload.role !== 'admin' && payload.role !== 'user')
      ) {
        return null;
      }

      return {
        userId: payload.sub,
        deviceId: payload.dev,
        familyId: payload.fid,
        role: payload.role,
        jti: payload.jti,
      };
    } catch {
      return null;
    }
  }

  generateOpaqueToken(): string {
    return randomBytes(32).toString('base64url');
  }

  hashToken(rawToken: string): string {
    return createHash('sha256').update(rawToken, 'utf8').digest('hex');
  }
}
