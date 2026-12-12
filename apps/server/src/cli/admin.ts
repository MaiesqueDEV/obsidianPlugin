import { accountPasswordSchema, emailSchema } from '@vaultbridge/shared';
import { loadConfig } from '../config/env.js';
import { createDatabase } from '../database/client.js';
import { createDrizzleRepositories } from '../database/repositories/drizzle-repositories.js';
import { hashAccountPassword } from '../security/password.js';
import { TokenService } from '../security/tokens.js';

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command || command === '--help' || command === '-h') {
    console.log(`VaultBridge Admin CLI

Comandos:
  create-user --email <email> --password <senha> [--admin]
  create-invite [--expires-hours <horas>]
`);
    process.exit(0);
  }

  const config = loadConfig();
  const dbConn = createDatabase(config.DATABASE_URL);
  const repos = createDrizzleRepositories(dbConn.db);
  const tokenService = new TokenService(config.JWT_SECRET, config.ACCESS_TOKEN_TTL_SECONDS);

  try {
    if (command === 'create-user') {
      const rawEmail = getArg(args, '--email');
      const rawPassword = getArg(args, '--password');
      const isAdmin = args.includes('--admin');

      const email = emailSchema.parse(rawEmail);
      const password = accountPasswordSchema.parse(rawPassword);

      const existing = await repos.users.findByEmail(email);
      if (existing) {
        console.error('Erro: já existe uma conta com este e-mail.');
        process.exitCode = 1;
        return;
      }

      const passwordHash = await hashAccountPassword(password);
      const created = await repos.users.create({
        email,
        passwordHash,
        role: isAdmin ? 'admin' : 'user',
        storageQuotaBytes: config.DEFAULT_USER_QUOTA_BYTES,
      });

      console.log(`Usuário criado com sucesso: id=${created.id} role=${created.role}`);
      return;
    }

    if (command === 'create-invite') {
      const hours = Number.parseInt(getArg(args, '--expires-hours') ?? '24', 10);
      if (Number.isNaN(hours) || hours < 1 || hours > 720) {
        console.error('Erro: --expires-hours deve estar entre 1 e 720.');
        process.exitCode = 1;
        return;
      }

      const rawCode = `VBI-${tokenService.generateOpaqueToken().slice(0, 24)}`;
      const codeHash = tokenService.hashToken(rawCode);
      const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);

      await repos.invites.create({ codeHash, expiresAt });
      console.log(`Código de convite gerado (exibido apenas uma vez): ${rawCode}`);
      console.log(`Válido até: ${expiresAt.toISOString()}`);
      return;
    }

    console.error(`Comando desconhecido: ${command}`);
    process.exitCode = 1;
  } finally {
    await dbConn.close();
  }
}

runCli().catch((err) => {
  console.error('Erro no CLI admin:', err instanceof Error ? err.message : err);
  process.exit(1);
});
