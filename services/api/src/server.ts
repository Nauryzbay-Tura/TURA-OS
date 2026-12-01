import { buildApp } from './app.js';
import { migrate } from './db/migrate.js';

const port = Number(process.env.PORT ?? 8080);
await migrate();
const app = await buildApp({ logger: true });
await app.listen({ port, host: process.env.HOST ?? '127.0.0.1' });
