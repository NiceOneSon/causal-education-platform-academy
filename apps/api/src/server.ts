import pg from 'pg';
import { buildApp } from './app.ts';
import { type Config, loadConfig } from './config.ts';

let config: Config;
try {
  config = loadConfig(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const db = new pg.Pool({ connectionString: config.databaseUrl });
const app = buildApp({ db, logger: true, auth: config.auth });

const shutdown = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ host: '0.0.0.0', port: config.port });
