import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { ZodError } from 'zod';
import { migrate, pool } from './lib/db.js';
import { HttpError, loadUser } from './lib/auth.js';
import authRoutes from './routes/auth.js';
import tenantRoutes from './routes/tenants.js';
import profileRoutes from './routes/profiles.js';
import deviceRoutes from './routes/devices.js';
import agentRoutes from './routes/agent.js';
import adminRoutes, { registerBundledAgent } from './routes/admin.js';

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL || 'info' },
  bodyLimit: 40 * 1024 * 1024, // ppkg + agent uploads are sent base64 encoded
  trustProxy: true,
});

await app.register(cookie, { secret: process.env.APP_SECRET || 'dev-insecure-secret-change-me' });

app.addHook('onRequest', async (req) => {
  if (req.url.startsWith('/api/') && !req.url.startsWith('/api/agent/')) req.user = await loadUser(req);
});

// Basic CSRF protection for the cookie-authenticated portal API: state-changing requests must be JSON
// (browsers cannot send cross-site JSON without a CORS preflight, which this server never grants).
app.addHook('preHandler', async (req, reply) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.url.startsWith('/api/') && !req.url.startsWith('/api/agent/')) {
    const ct = req.headers['content-type'] || '';
    if (!ct.includes('application/json') && req.url !== '/api/auth/logout') return reply.status(415).send({ error: 'JSON required' });
  }
});

app.setErrorHandler((err: any, req, reply) => {
  if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message });
  if (err instanceof ZodError) {
    const msg = err.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
    return reply.status(400).send({ error: msg });
  }
  const status = (err as any).statusCode;
  if (status && status < 500) return reply.status(status).send({ error: err.message });
  req.log.error(err);
  return reply.status(500).send({ error: 'Internal server error' });
});

app.get('/healthz', async () => {
  await pool.query('SELECT 1');
  return { ok: true };
});

await app.register(authRoutes);
await app.register(tenantRoutes);
await app.register(profileRoutes);
await app.register(deviceRoutes);
await app.register(agentRoutes);
await app.register(adminRoutes);

// Serve the React dashboard
const webDir = process.env.WEB_DIR || path.resolve(process.cwd(), '../web/dist');
if (fs.existsSync(webDir)) {
  await app.register(fastifyStatic, { root: webDir, prefix: '/', wildcard: false });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || req.url.startsWith('/assets/') || req.method !== 'GET') return reply.status(404).send({ error: 'Not found' });
    return reply.type('text/html').sendFile('index.html');
  });
} else {
  app.log.warn(`web build not found at ${webDir} - dashboard will not be served`);
}

await migrate();
await registerBundledAgent();

const port = Number(process.env.PORT || 3000);
await app.listen({ port, host: '0.0.0.0' });
