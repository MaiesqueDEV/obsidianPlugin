import { z } from 'zod';
import { REGISTRATION_MODES } from '@vaultbridge/shared';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  TRUST_PROXY: z
    .string()
    .default('true')
    .transform((v) => v === 'true' || v === '1'),
  CORS_ORIGINS: z
    .string()
    .default('app://obsidian.md,capacitor://localhost')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL é obrigatória.'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET deve ter pelo menos 32 caracteres.'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(180).default(30),
  REGISTRATION_MODE: z.enum(REGISTRATION_MODES).default('invite_only'),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_PATH: z.string().default('./data/blobs'),
  MAX_CHUNK_SIZE_BYTES: z.coerce.number().int().min(65536).max(10_485_760).default(2_621_440),
  MAX_FILE_SIZE_BYTES: z.coerce.number().int().min(1_048_576).max(536_870_912).default(104_857_600),
  DEFAULT_USER_QUOTA_BYTES: z.coerce.number().int().min(10_485_760).default(5_368_709_120),
  UPLOAD_SESSION_TTL_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
  DEFAULT_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  DEFAULT_MAX_REVISIONS_PER_FILE: z.coerce.number().int().min(1).max(200).default(20),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(10).max(10000).default(300),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  AUTH_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(3).max(200).default(15),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
});

export type ServerConfig = z.infer<typeof envSchema>;

export function loadConfig(rawEnv: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Configuração de ambiente inválida: ${issues}`);
  }

  if (
    parsed.data.NODE_ENV === 'production' &&
    parsed.data.JWT_SECRET.includes('CHANGE_ME')
  ) {
    throw new Error('JWT_SECRET de exemplo não pode ser utilizado em produção.');
  }

  return parsed.data;
}
