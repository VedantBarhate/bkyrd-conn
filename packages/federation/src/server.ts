import {
  createBackyardHttpHandler,
  toNodeHttpListener,
  type BackyardHttpHandlerConfig,
} from '@backyard-connect/adapter-vercel';

export type FederationServerConfig = Omit<BackyardHttpHandlerConfig, 'mode'>;

export function createFederationServer(config: FederationServerConfig) {
  return createBackyardHttpHandler({
    ...config,
    mode: 'federation',
  });
}

export { toNodeHttpListener };
