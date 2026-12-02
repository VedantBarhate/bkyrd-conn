import {
  createBackyardHttpHandler,
  toNodeHttpListener,
  type BackyardHttpHandlerConfig,
} from '@backyard-connect/adapter-vercel';

export type RoomsServerConfig = Omit<BackyardHttpHandlerConfig, 'mode'>;

export function createRoomsServer(config: RoomsServerConfig) {
  return createBackyardHttpHandler({
    ...config,
    mode: 'rooms',
  });
}

export { toNodeHttpListener };
