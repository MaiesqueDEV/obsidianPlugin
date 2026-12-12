import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runMigrations(databaseUrl: string, migrationsDir?: string): Promise<string[]> {
  const dir = migrationsDir ?? path.resolve(__dirname, '../../migrations');
  const pool = new Pool({ connectionString: databaseUrl });
  const appliedNow: string[] = [];

  try {
    const client = await pool.connect();
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      const existing = await client.query<{ version: string }>(
        'SELECT version FROM schema_migrations',
      );
      const appliedSet = new Set(existing.rows.map((r) => r.version));

      const files = (await readdir(dir))
        .filter((f) => f.endsWith('.sql'))
        .sort((a, b) => a.localeCompare(b));

      for (const file of files) {
        if (appliedSet.has(file)) {
          continue;
        }
        const sqlContent = await readFile(path.join(dir, file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sqlContent);
          await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
          await client.query('COMMIT');
          appliedNow.push(file);
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }

  return appliedNow;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('Erro: DATABASE_URL não definida.');
    process.exit(1);
  }
  runMigrations(url)
    .then((applied) => {
      console.log(
        applied.length > 0
          ? `Migrações aplicadas: ${applied.join(', ')}`
          : 'Nenhuma migração pendente.',
      );
    })
    .catch((err) => {
      console.error('Falha ao executar migrações:', err);
      process.exit(1);
    });
}
