/**
 * Fasáda routovací vrstvy - zpětně kompatibilní vstupní bod.
 * Implementace žije v ./providers (registr, OSRM, OpenRouteService,
 * cache a circuit breaker). Odhadový model NENÍ součástí této vrstvy -
 * je to explicitní, označený fallback v plánovači.
 */
export {
  ALL_PROVIDERS,
  cachedRoute,
  eligibleProviders,
  envOrsKey,
  prefetchRoute,
  resetRouting,
  routingHealth,
} from './providers';
export type {
  ProviderConfig,
  ProviderId,
  ProviderPreference,
  RoutingHealth,
  RoutingOptions,
  RoutingProvider,
} from './providers';
