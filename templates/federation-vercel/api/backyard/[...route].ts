import { createUpstashRedisStores } from '@backyard-connect/adapter-redis';
import { createMemoryStores } from '@backyard-connect/adapter-memory';
import { createFederationServer } from 'backyard-connect/federation/server';

const stores =
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
    ? createUpstashRedisStores({
        url: process.env.UPSTASH_REDIS_REST_URL,
        token: process.env.UPSTASH_REDIS_REST_TOKEN,
      })
    : createMemoryStores();

const allowedOrigins = process.env.BACKYARD_ALLOWED_ORIGINS
  ? process.env.BACKYARD_ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
  : undefined;

const handler = createFederationServer({
  ...stores,
  ownerPassphrase: process.env.BACKYARD_OWNER_PASSPHRASE ?? '',
  sessionSecret: process.env.BACKYARD_SESSION_SECRET ?? '',
  appId: process.env.BACKYARD_APP_ID,
  appVersion: process.env.BACKYARD_APP_VERSION,
  allowedOrigins,
});

export default handler;
export const GET = handler;
export const POST = handler;
export const OPTIONS = handler;
