/**
 * Mapa: body A a B, vybrané spojení v barvách linek, přestupní a nástupní
 * místa. Klepnutím do mapy se nastaví „odsud“ nebo „sem“.
 */
import L from 'leaflet';
import { haversineKm } from '../core/geo';
import type { LatLng } from '../core/types';
import type { JourneyView, PlaceRef, RideView } from '../core/view';
import { el, esc } from './dom';
import { clock } from './format';
import type { Boarding } from './results';

/** Šířka, od které je mapa na celé ploše a panel leží na ní (shodné se style.css). */
const WIDE = '(min-width: 900px)';
const PANEL = 456;
const NEAR_VEHICLE_KM = 2;

export interface MapCallbacks {
  onPick: (which: 'from' | 'via' | 'to', at: LatLng) => void;
}

/** Podklad bez API klíče; světlou i tmavou podobu dělá CSS filtr nad dlaždicemi. */
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION =
  '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · ' +
  'trasy <a href="https://project-osrm.org/">OSRM</a> · adresy <a href="https://photon.komoot.io/">Photon</a>';

export class MapView {
  private readonly map: L.Map;
  private readonly ends = L.layerGroup();
  private readonly path = L.layerGroup();
  private readonly vehicle = L.layerGroup();
  private bounds: L.LatLngBounds | null = null;
  /** Jízda, jejíž vůz už jsme jednou ukázali. */
  private shownVehicle = '';
  private readonly markers = new Map<string, L.Marker>();

  constructor(
    container: HTMLElement,
    private readonly callbacks: MapCallbacks,
  ) {
    this.map = L.map(container, { center: [50.08, 14.43], zoom: 12, zoomControl: false });
    this.map.attributionControl.setPrefix(false);
    L.control.zoom({ position: 'bottomright' }).addTo(this.map);
    L.tileLayer(TILE_URL, { attribution: ATTRIBUTION, maxZoom: 19 }).addTo(this.map);
    this.path.addTo(this.map);
    this.ends.addTo(this.map);
    this.vehicle.addTo(this.map);
    // Na širokém displeji leží vlevo panel, střed Prahy patří do volné části.
    if (matchMedia(WIDE).matches) this.map.panBy([-PANEL / 2, 0], { animate: false });
    this.map.on('click', (e: L.LeafletMouseEvent) => {
      const at = { lat: e.latlng.lat, lng: e.latlng.lng };
      const popup = L.popup({ closeButton: false, className: 'pick' }).setLatLng(e.latlng);
      const choose = (which: 'from' | 'via' | 'to') => () => {
        this.map.closePopup(popup);
        this.callbacks.onPick(which, at);
      };
      popup.setContent(
        el(
          'div',
          { className: 'pick-buttons' },
          el('button', { type: 'button', onclick: choose('from') }, 'Odsud'),
          el('button', { type: 'button', onclick: choose('via') }, 'Přes'),
          el('button', { type: 'button', onclick: choose('to') }, 'Sem'),
        ),
      );
      popup.openOn(this.map);
    });
  }

  /** Po zobrazení skryté mapy (mobil) si Leaflet musí přeměřit plochu. */
  invalidate(): void {
    this.map.invalidateSize();
    this.refit();
  }

  private refit(): void {
    if (!this.bounds || this.map.getContainer().offsetWidth === 0) return;
    const left = matchMedia(WIDE).matches ? PANEL : 0;
    this.map.fitBounds(this.bounds, { paddingTopLeft: [left + 40, 40], paddingBottomRight: [40, 40], maxZoom: 16 });
  }

  private fit(points: LatLng[]): void {
    if (!points.length) return;
    this.bounds = L.latLngBounds(points.map((p) => [p.lat, p.lng]));
    this.refit();
  }

  /** Živé polohy vozů vybraného spojení; první je ten, na který se čeká. */
  showVehicles(vehicles: Array<{ ride: RideView; at: LatLng & { at?: number } }>): void {
    const now = Date.now() / 1000;
    const seen = new Set<string>();
    for (const { ride, at } of vehicles) {
      seen.add(ride.trip);
      // Starší poloha se ukáže bledě a s popiskem, kdy tam vůz byl naposledy.
      const age = at.at ? Math.max(0, now - at.at) : 0;
      const old = age > 120;
      const title = old ? `Linka ${ride.line}: naposledy tady před ${Math.round(age / 60)} min` : `Linka ${ride.line} teď`;
      const badge =
        `<span class="vehicle-pin${old ? ' old' : ''}" style="background:${ride.color};color:${ride.textColor}">${esc(ride.line)}</span>` +
        (old ? `<span class="vehicle-age">před ${Math.round(age / 60)} min</span>` : '');
      const icon = L.divIcon({ className: 'vehicle-marker', html: badge, iconSize: [36, 36], iconAnchor: [18, 18] });
      const known = this.markers.get(ride.trip);
      if (!known) {
        this.markers.set(ride.trip, L.marker([at.lat, at.lng], { title, zIndexOffset: 1000, icon }).addTo(this.vehicle));
        continue;
      }
      // Vůz se po mapě posune plynule, ne skokem.
      const element = known.getElement();
      element?.classList.add('gliding');
      known.setLatLng([at.lat, at.lng]);
      known.setIcon(icon);
      known.getElement()?.classList.add('gliding');
      setTimeout(() => known.getElement()?.classList.remove('gliding'), 1500);
    }
    for (const [trip, marker] of this.markers) {
      if (seen.has(trip)) continue;
      this.vehicle.removeLayer(marker);
      this.markers.delete(trip);
    }
    const next = vehicles[0];
    // Poprvé se mapa oddálí, aby byl blízký vůz vidět; pak už se s ní nehýbe.
    // Vzdálený vůz by výřez roztáhl přes půl Prahy, o něm stačí text v popisu.
    if (!next || next.ride.trip === this.shownVehicle || !this.bounds || this.visible(next.at)) return;
    if (haversineKm(next.at, next.ride.stops[0]) > NEAR_VEHICLE_KM) return;
    this.shownVehicle = next.ride.trip;
    this.bounds.extend([next.at.lat, next.at.lng]);
    this.refit();
  }

  private visible(at: LatLng): boolean {
    const box = this.map.getContainer();
    if (!box.offsetWidth) return false;
    const point = this.map.latLngToContainerPoint([at.lat, at.lng]);
    const left = matchMedia(WIDE).matches ? PANEL : 0;
    // Vůz nalepený na okraji (půlka kolečka venku) se za viditelný nepočítá.
    const edge = 30;
    return point.x > left + edge && point.x < box.offsetWidth - edge && point.y > edge && point.y < box.offsetHeight - edge;
  }

  setEnds(from: PlaceRef | null, to: PlaceRef | null, refit: boolean, via: PlaceRef | null = null): void {
    this.ends.clearLayers();
    for (const [which, place] of [['from', from], ['via', via], ['to', to]] as const) {
      if (!place) continue;
      const marker = L.marker([place.lat, place.lng], {
        draggable: true,
        title: place.name,
        icon: L.divIcon({ className: '', html: `<span class="end-pin ${which}"></span>`, iconSize: [22, 22], iconAnchor: [11, 11] }),
      });
      marker.on('dragend', () => {
        const at = marker.getLatLng();
        this.callbacks.onPick(which, { lat: at.lat, lng: at.lng });
      });
      this.ends.addLayer(marker);
    }
    if (refit) {
      this.path.clearLayers();
      this.fit([from, via, to].filter((p): p is PlaceRef => !!p));
    }
  }

  clearPath(): void {
    this.path.clearLayers();
  }

  private line(points: LatLng[], color: string, walk: boolean): void {
    const latlngs = points.map((p) => [p.lat, p.lng] as [number, number]);
    if (walk) {
      // Barvu pěší čáry určuje styl (tmavá na světlé mapě, světlá na noční).
      L.polyline(latlngs, { color, weight: 4, dashArray: '1 9', lineCap: 'round', className: 'path-walk' }).addTo(this.path);
      return;
    }
    L.polyline(latlngs, { color: '#fff', weight: 9, opacity: 0.85 }).addTo(this.path);
    L.polyline(latlngs, { color, weight: 5 }).addTo(this.path);
  }

  private dot(at: LatLng, color: string, label: string, radius = 5): void {
    L.circleMarker([at.lat, at.lng], { radius, color, weight: 3, fillColor: '#fff', fillOpacity: 1 })
      .bindTooltip(esc(label))
      .addTo(this.path);
  }

  /** `geometry` odpovídá úsekům spojení jeden k jednomu. */
  showJourney(journey: JourneyView, geometry: LatLng[][], boarding: Boarding[], refit: boolean): void {
    this.path.clearLayers();
    const all: LatLng[] = [];
    journey.legs.forEach((leg, i) => {
      const points = geometry[i];
      all.push(...points);
      if (leg.kind === 'walk') {
        this.line(points, '#4b515b', true);
        return;
      }
      this.line(points, leg.color, false);
      for (const s of leg.stops.slice(1, -1)) this.dot(s, leg.color, `${s.name} ${clock(s.arr)}`, 3);
      const first = leg.stops[0];
      const last = leg.stops[leg.stops.length - 1];
      this.dot(first, leg.color, `${clock(leg.dep)} ${first.name}, linka ${leg.line}`, 7);
      this.dot(last, leg.color, `${clock(leg.arr)} ${last.name}`, 7);
    });
    for (const b of boarding) {
      if (b.boardAt) this.dot(b.boardAt, '#1f8a4c', `Nastup sem: ${b.hint.car}. vůz`, 6);
      if (b.hint.exitAt) {
        this.dot(b.hint.exitAt, b.hint.targetKind === 'exit' ? '#c2333f' : '#7a4fb0', b.hint.targetKind === 'exit' ? `Výstup ${b.hint.exitLabel}` : `Přestup na ${b.hint.exitLabel}`, 6);
      }
    }
    if (refit) {
      // Nový výřez: vůz se do něj bude muset přidat znovu.
      this.shownVehicle = '';
      this.fit(all);
    }
  }

  /** Pěší, cyklistická nebo silniční trasa mimo MHD. */
  showRoute(points: LatLng[], walk: boolean): void {
    this.path.clearLayers();
    if (walk) this.line(points, '#4b515b', true);
    else L.polyline(points.map((p) => [p.lat, p.lng] as [number, number]), { weight: 5, className: 'path-road' }).addTo(this.path);
    this.fit(points);
  }
}
