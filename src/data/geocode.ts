/**
 * Adresy a místa: Photon (geokodér nad OpenStreetMap, bez klíče, smí se
 * používat k našeptávání). Zastávky hledá appka sama v jízdním řádu, takže
 * tohle je jen doplněk a jeho výpadek hledání spojení nezastaví.
 */
import { haversineKm } from '../core/geo';
import { normalizeName } from '../core/stopsearch';
import type { LatLng } from '../core/types';

export interface GeocodeHit extends LatLng {
  name: string;
  detail: string;
}

const PHOTON = 'https://photon.komoot.io';
/** Výsledky jen z Česka, blíž Praze napřed. */
const BIAS = '&lang=default&lat=50.08&lon=14.43&bbox=12.09,48.55,18.87,51.06';

/** Souřadnice zadané textem: „50.08, 14.43“. */
export function parseCoordinates(text: string): LatLng | null {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

interface PhotonFeature {
  properties: {
    name?: string;
    street?: string;
    housenumber?: string;
    district?: string;
    locality?: string;
    city?: string;
    county?: string;
    osm_key?: string;
    osm_value?: string;
  };
  geometry: { coordinates: [number, number] };
}

export function hitFromFeature(f: PhotonFeature): GeocodeHit | null {
  const p = f.properties;
  const [lng, lat] = f.geometry.coordinates;
  const street = p.street ? `${p.street}${p.housenumber ? ` ${p.housenumber}` : ''}` : '';
  // Adresa bez vlastního jména: jménem je ulice s číslem.
  const address = !p.name && p.housenumber ? `${street || p.locality || p.city} ${street ? '' : p.housenumber}`.trim() : '';
  const name = p.name ?? address;
  if (!name) return null;
  const parts = [name === street ? '' : street, p.district ?? p.locality, p.city ?? p.county];
  const detail = [...new Set(parts.filter((x): x is string => !!x && x !== name))].join(', ');
  return { name, detail, lat, lng };
}

async function photon(path: string, signal?: AbortSignal): Promise<GeocodeHit[]> {
  const res = await fetch(`${PHOTON}${path}`, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { features?: PhotonFeature[] };
  const out: GeocodeHit[] = [];
  const seen = new Set<string>();
  for (const f of data.features ?? []) {
    // Zastávky nabízí jízdní řád; z mapy by jen přibyly duplicity.
    if (f.properties.osm_key === 'public_transport' || f.properties.osm_value === 'bus_stop') continue;
    if (f.properties.osm_value === 'tram_stop' || f.properties.osm_value === 'platform') continue;
    const hit = hitFromFeature(f);
    if (!hit) continue;
    const key = `${hit.name}|${hit.detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit);
  }
  return out;
}

/** Totéž jméno do 500 m už v nabídce je (zastávka, nádraží, vchod do budovy): druhý řádek nic nepřidá. */
export function distinctHits(hits: GeocodeHit[], taken: Array<LatLng & { name: string }>): GeocodeHit[] {
  const seen = taken.map((t) => ({ name: normalizeName(t.name), lat: t.lat, lng: t.lng }));
  return hits.filter((hit) => {
    const name = normalizeName(hit.name);
    if (seen.some((t) => t.name === name && haversineKm(t, hit) < 0.5)) return false;
    seen.push({ name, lat: hit.lat, lng: hit.lng });
    return true;
  });
}

export function searchAddress(query: string, signal?: AbortSignal): Promise<GeocodeHit[]> {
  return photon(`/api/?q=${encodeURIComponent(query)}&limit=8${BIAS}`, signal);
}

/** Popisek bodu z mapy nebo z GPS; když služba mlčí, null. */
export async function describePoint(p: LatLng): Promise<string | null> {
  try {
    const hits = await photon(`/reverse?lat=${p.lat.toFixed(5)}&lon=${p.lng.toFixed(5)}&lang=default&limit=1`, AbortSignal.timeout(4000));
    const hit = hits[0];
    if (!hit) return null;
    return hit.detail && !/\d/.test(hit.name) ? `${hit.name}, ${hit.detail.split(', ')[0]}` : hit.name;
  } catch {
    return null;
  }
}
