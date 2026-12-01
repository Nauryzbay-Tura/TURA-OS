import { buildApp } from './app.js';
import { migrate } from './db/migrate.js';

if (process.env.NODE_ENV === 'production' && (process.env.TURA_SECRET_KEY ?? '').length < 32) {
  console.error('FATAL: TURA_SECRET_KEY (>=32 chars) is required in production');
  process.exit(1);
}
const port = Number(process.env.PORT ?? 8080);
await migrate();
const app = await buildApp({ logger: true });
await app.listen({ port, host: process.env.HOST ?? '127.0.0.1' });
