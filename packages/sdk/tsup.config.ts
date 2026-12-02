import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: {
      index: 'src/index.ts',
      core: 'src/core.ts',
      rooms: 'src/rooms.ts',
      federation: 'src/federation.ts',
    },
    format: ['esm', 'cjs'],
    dts: true,
    clean: true,
    sourcemap: true,
    target: 'es2022',
    platform: 'browser',
  },
  {
    entry: {
      'core-server': 'src/core-server.ts',
      'rooms-server': 'src/rooms-server.ts',
      'federation-server': 'src/federation-server.ts',
    },
    format: ['esm', 'cjs'],
    dts: true,
    clean: false,
    sourcemap: true,
    target: 'node20',
    platform: 'node',
  },
]);
