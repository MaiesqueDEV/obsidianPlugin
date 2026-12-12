import { hash, verify } from '@node-rs/argon2';

// Algorithm.Argon2id = 2 (valor numérico explícito para compatibilidade com isolatedModules)
const ARGON2ID_ALGORITHM = 2 as const;

const ARGON2_OPTIONS = {
  algorithm: ARGON2ID_ALGORITHM,
  memoryCost: 65536, // 64 MiB (RFC 9106)
  timeCost: 3,
  parallelism: 1,
  outputLen: 32,
} as const;

let cachedDummyHash: string | null = null;

export async function hashAccountPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

export async function verifyAccountPassword(
  passwordHash: string,
  plainPassword: string,
): Promise<boolean> {
  try {
    return await verify(passwordHash, plainPassword);
  } catch {
    return false;
  }
}

/**
 * Executa uma verificação Argon2id simulada quando o e-mail não existe,
 * reduzindo vazamento por tempo de resposta (timing attack / enumeração de usuários).
 */
export async function verifyDummyPassword(plainPassword: string): Promise<void> {
  if (!cachedDummyHash) {
    cachedDummyHash = await hash('vaultbridge-dummy-timing-guard', ARGON2_OPTIONS);
  }
  await verifyAccountPassword(cachedDummyHash, plainPassword);
}
