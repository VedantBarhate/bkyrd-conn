import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@backyard-connect/protocol': path.join(root, 'packages/protocol/src/index.ts'),
      '@backyard-connect/core/server': path.join(root, 'packages/core/src/server.ts'),
      '@backyard-connect/core': path.join(root, 'packages/core/src/index.ts'),
      '@backyard-connect/adapter-memory': path.join(root, 'adapters/memory/src/index.ts'),
      '@backyard-connect/adapter-redis': path.join(root, 'adapters/redis/src/index.ts'),
      '@backyard-connect/adapter-vercel': path.join(root, 'adapters/vercel/src/index.ts'),
      '@backyard-connect/rooms/server': path.join(root, 'packages/rooms/src/server.ts'),
      '@backyard-connect/rooms': path.join(root, 'packages/rooms/src/index.ts'),
      '@backyard-connect/federation/server': path.join(root, 'packages/federation/src/server.ts'),
      '@backyard-connect/federation': path.join(root, 'packages/federation/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15000,
  },
});
