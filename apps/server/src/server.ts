import { loadConfig } from './config/env.js';
import { createDatabase } from './database/client.js';
import { createDrizzleRepositories } from './database/repositories/drizzle-repositories.js';
import { LocalFsBlobStorageAdapter } from './storage/blob-storage.js';
import { buildApp } from './app.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const dbConn = createDatabase(config.DATABASE_URL);
  const repos = createDrizzleRepositories(dbConn.db);
  const storage = new LocalFsBlobStorageAdapter(config.STORAGE_LOCAL_PATH);

  const app = await buildApp({
    config,
    storage,
    repos,
    checkDbHealth: dbConn.checkHealth,
  });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'Encerrando servidor VaultBridge com segurança...');
    try {
      await app.close();
      await dbConn.close();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'Erro durante encerramento do servidor');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: config.HOST, port: config.PORT });
}

main().catch((err) => {
  console.error('Falha crítica ao inicializar VaultBridge Server:', err);
  process.exit(1);
});
