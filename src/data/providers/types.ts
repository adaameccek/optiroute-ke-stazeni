/**
 * Abstrakce routovacího provideru.
 *
 * Produkční provideři vracejí reálnou síťovou trasu (geometrii po ulicích,
 * délku a volitelně i dobu jízdy). Odhadový model (vzdušná čára × nepřímost)
 * NENÍ provider - je to explicitní fallback v plánovači, vždy označený
 * „Odhad" v UI, aby se odhad nikdy nevydával za skutečný routing.
 */
import type { LatLng, RoutingProfile } from '../../core/types';

export interface ProviderConfig {
  timeoutMs?: number;
  /** Vlastní OSRM základ (jen lokálně uložený). */
  osrmEndpoint?: string;
  /** API klíč OpenRouteService (env VITE_ORS_API_KEY nebo lokální nastavení). */
  orsApiKey?: string;
}

export interface ProviderRoute {
  geometry: LatLng[];
  distanceKm: number;
  /** Doba jízdy dle služby (minuty); null = služba ji neposkytla. */
  durationMin: number | null;
}

export type ProviderId = 'osrm' | 'ors';

export interface RoutingProvider {
  id: ProviderId;
  name: string;
  /** Popis zdroje dat - zobrazuje se ve vysvětlivkách. */
  description: string;
  /** Vyžaduje API klíč? */
  requiresKey: boolean;
  isConfigured(cfg: ProviderConfig): boolean;
  /** Vyhodí výjimku při selhání - řetězení a breaker řeší registr. */
  route(
    profile: RoutingProfile,
    from: LatLng,
    to: LatLng,
    cfg: ProviderConfig,
  ): Promise<ProviderRoute>;
}
