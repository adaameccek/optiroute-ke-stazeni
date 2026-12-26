/**
 * Obrazovka appky: odkud, kam, kdy → spojení nad skutečným jízdním řádem,
 * popis cesty a mapa. Žádný framework; stav je tady, kreslí se překreslením.
 */
import type { MetroData, PlatformLandmark } from '../core/boarding';
import { haversineKm } from '../core/geo';
import { sharedAxis } from '../core/ribbon';
import { tagJourneys } from '../core/search';
import type { StopPlace } from '../core/stopsearch';
import type { LatLng } from '../core/types';
import type { JourneyView, PlaceRef, RideView } from '../core/view';
import { msFromPragueLocal, pragueParts } from '../core/time';
import { refineAccess } from '../data/access';
import { fetchAlerts, type Alert } from '../data/alerts';
import { Planner } from '../data/client';
import { loadLandmarks, loadMetro, rideGeometry } from '../data/extras';
import { describePoint } from '../data/geocode';
import { boardingStops, fetchDelays, fetchVehicle, liveOf, mergeLive, type LiveDeparture } from '../data/live';
import { route, walkDistances, type Profile, type Route } from '../data/osrm';
import { loadPrefs, remember, samePlace, savePrefs, togglePinned } from '../state/prefs';
import type { AccessCandidate, DataMeta, NearbyStop, PlanResult, SearchSettings } from '../worker/protocol';
import { clear, el } from './dom';
import { clock, countdown, dayLabel, duration, toLocalInput } from './format';
import { icon, type IconName } from './icons';
import { MapView } from './mapView';
import { createPlaceInput } from './placeInput';
import { boardingFor, journeyCard, type ResultsContext } from './results';
import { openSettings } from './settingsDialog';

type TimeMode = 'now' | 'dep' | 'arr';

const nowSec = (): number => Math.floor(Date.now() / 1000);
const DATA_BASE = new URL('/data/', location.origin).href;
/** Jak dlouho hledání počká na skutečné pěší vzdálenosti, než vezme odhad (ms). */
const REFINE_WAIT_MS = 1200;
/** Jak často se ptát, jestli server nemá novější jízdní řád (s). */
const RELOAD_AFTER_SEC = 3600;
/** Jak často obnovit mimořádnosti a polohu vozu (s). */
const ALERTS_EVERY_SEC = 120;
const VEHICLE_EVERY_SEC = 15;

export function startApp(root: HTMLElement): void {
  const prefs = loadPrefs();
  const planner = new Planner();

  let meta: DataMeta | null = null;
  let places: StopPlace[] = [];
  let loadedAt = 0;
  let loadError = '';
  let metro: MetroData | null = null;
  let landmarks: PlatformLandmark[] = [];

  let from: PlaceRef | null = null;
  let to: PlaceRef | null = null;
  let mode: TimeMode = 'now';
  let time = nowSec();

  let journeys: JourneyView[] = [];
  /** Chůze k zastávkám, se kterou se počítala zobrazená spojení. */
  let walks: [AccessCandidate[], AccessCandidate[]] | null = null;
  let selected: string | null = null;
  let expanded: string | null = null;
  let nearby: NearbyStop[] | 'loading' | null = null;
  let delays: LiveDeparture[] = [];
  let delaysAt = 0;
  let alerts: Alert[] = [];
  let alertsAt = 0;
  let alertsFailed = false;
  let vehicleAt = 0;
  let searching = false;
  let message = '';
  let alternatives: Partial<Record<Profile, Route>> = {};
  let searchedAt = 0;
  let searchSeq = 0;
  let mapSeq = 0;

  const applyTheme = (): void => {
    const dark = prefs.theme === 'dark' || (prefs.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0b0c0e' : '#f5f6f7');
  };
  applyTheme();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

  /* ---------------------------------------------------------------- kostra */

  const fromInput = createPlaceInput({
    id: 'from', label: 'Odkud', placeholder: 'Odkud',
    places: () => places, prefs: () => prefs,
    onPick: (p) => setPlace('from', p),
    onLocate: () => locate('from'),
    onTogglePin: (p) => pin(p),
  });
  const toInput = createPlaceInput({
    id: 'to', label: 'Kam', placeholder: 'Kam',
    places: () => places, prefs: () => prefs,
    onPick: (p) => setPlace('to', p),
    onLocate: () => locate('to'),
    onTogglePin: (p) => pin(p),
  });

  const whenInput = el('input', { type: 'datetime-local', 'aria-label': 'Datum a čas', hidden: true });
  const modeButtons = (
    [['now', 'Teď'], ['dep', 'Odjezd'], ['arr', 'Příjezd do']] as Array<[TimeMode, string]>
  ).map(([value, label]) =>
    el('button', { type: 'button', 'data-mode': value, 'aria-pressed': 'false', onclick: () => setMode(value) }, label),
  );
  const pinnedRow = el('div', { className: 'pinned' });
  const notice = el('div', { className: 'notice', role: 'status', 'aria-live': 'polite' });
  const alternativesRow = el('div', { className: 'alternatives' });
  const list = el('div', { className: 'results' });
  const footer = el('footer', { className: 'data-note' });

  const mapContainer = el('div', { className: 'map', 'aria-label': 'Mapa' });
  const viewToggle = el('button', { type: 'button', className: 'view-toggle', onclick: () => showMap(!root.classList.contains('show-map')) });

  const header = el(
    'header',
    { className: 'brand' },
    el('span', { className: 'mark', 'aria-hidden': 'true' }, el('i', {}), el('i', {}), el('i', {})),
    el('h1', {}, 'OptiRoute'),
    el(
      'button',
      { type: 'button', className: 'icon-button', 'aria-label': 'Nastavení', title: 'Nastavení', onclick: () => openSettings(prefs, onSettings) },
      icon('settings', 19),
    ),
  );

  root.append(
    el(
      'main',
      { className: 'layout' },
      el(
        'section',
        { className: 'panel' },
        header,
        el(
          'form',
          { className: 'query', onsubmit: (e: Event) => e.preventDefault() },
          el(
            'div',
            { className: 'ends' },
            el('span', { className: 'ends-rail', 'aria-hidden': 'true' }),
            fromInput.element,
            toInput.element,
            el('button', { type: 'button', className: 'swap', 'aria-label': 'Prohodit odkud a kam', title: 'Prohodit', onclick: swap }, icon('swap', 18)),
          ),
          el('div', { className: 'when' }, el('div', { className: 'segmented', role: 'group', 'aria-label': 'Kdy' }, ...modeButtons), whenInput),
          pinnedRow,
        ),
        notice,
        alternativesRow,
        list,
        footer,
      ),
      el('section', { className: 'map-pane' }, mapContainer),
    ),
    viewToggle,
  );

  const map = new MapView(mapContainer, { onPick: pickOnMap });

  /* ------------------------------------------------------------------ akce */

  function showMap(show: boolean): void {
    root.classList.toggle('show-map', show);
    clear(viewToggle);
    viewToggle.append(icon(show ? 'list' : 'map', 17), show ? ' Spojení' : ' Mapa');
    if (show) requestAnimationFrame(() => map.invalidate());
  }

  function setPlace(which: 'from' | 'to', place: PlaceRef): void {
    if (which === 'from') from = place;
    else to = place;
    (which === 'from' ? fromInput : toInput).set(place);
    if (place.name !== 'Moje poloha') {
      remember(prefs, place);
      savePrefs(prefs);
    }
    map.setEnds(from, to, true);
    renderPinned();
    void search();
    // Po vyplnění jednoho pole rovnou do druhého.
    if (which === 'from' && !to && matchMedia('(min-width: 900px)').matches) toInput.focus();
  }

  function swap(): void {
    [from, to] = [to, from];
    fromInput.set(from);
    toInput.set(to);
    map.setEnds(from, to, true);
    void search();
  }

  function pin(place: PlaceRef): void {
    togglePinned(prefs, place);
    savePrefs(prefs);
    renderPinned();
  }

  async function pickOnMap(which: 'from' | 'to', at: LatLng): Promise<void> {
    const fallback = { ...at, name: `${at.lat.toFixed(5)}, ${at.lng.toFixed(5)}` };
    setPlace(which, fallback);
    // Na mobilu se ke spojením přepne, až když jsou oba konce.
    if (from && to) showMap(false);
    const name = await describePoint(at);
    const current = which === 'from' ? from : to;
    if (name && current && samePlace(current, fallback)) {
      current.name = name;
      (which === 'from' ? fromInput : toInput).set(current);
      remember(prefs, current);
      savePrefs(prefs);
      void search();
    }
  }

  function locate(which: 'from' | 'to'): void {
    if (!navigator.geolocation) {
      say('Tenhle prohlížeč polohu neumí.');
      return;
    }
    say('Zjišťuju polohu…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        say('');
        setPlace(which, { lat: pos.coords.latitude, lng: pos.coords.longitude, name: 'Moje poloha' });
      },
      (err) => say(err.code === err.PERMISSION_DENIED ? 'Polohu nemám povolenou. Povol ji v prohlížeči, nebo napiš zastávku.' : 'Polohu se nepodařilo zjistit.'),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  }

  function setMode(next: TimeMode): void {
    if (mode === 'now' && next !== 'now') {
      // Předvyplní se nejbližší celá pětiminuta.
      time = Math.ceil((nowSec() + (next === 'arr' ? 1800 : 0)) / 300) * 300;
    }
    mode = next;
    renderWhen();
    void search();
  }

  function renderWhen(): void {
    for (const b of modeButtons) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    whenInput.hidden = mode === 'now';
    if (mode !== 'now') whenInput.value = toLocalInput(time);
    if (meta) {
      whenInput.min = `${meta.feedStart}T00:00`;
      whenInput.max = `${meta.lastDay}T23:59`;
    }
  }

  whenInput.addEventListener('change', () => {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(whenInput.value);
    if (!m) return;
    time = Math.round(msFromPragueLocal(+m[1], +m[2], +m[3], +m[4], +m[5]) / 1000);
    void search();
  });

  function onSettings(affectsSearch: boolean): void {
    savePrefs(prefs);
    applyTheme();
    if (affectsSearch) {
      accessCache.clear();
      void search();
    }
  }

  /* ------------------------------------------------------------------ data */

  async function loadData(): Promise<void> {
    try {
      const previous = meta?.version;
      const res = await planner.call('load', { base: DATA_BASE });
      meta = res.meta;
      places = res.places;
      loadedAt = nowSec();
      loadError = '';
      renderWhen();
      if (previous !== meta.version) {
        metro = null;
        accessCache.clear();
        void loadMetro(DATA_BASE + meta.metro).then((data) => {
          metro = data;
          renderResults();
          void drawSelected(false);
        });
        void search();
      }
    } catch (e) {
      loadError = e instanceof Error ? e.message : 'Jízdní řád se nestáhl.';
    }
    renderFooter();
    renderNotice();
  }
  planner.onRestart = () => {
    meta = null;
    accessCache.clear();
    void loadData();
  };

  /* --------------------------------------------------------------- hledání */

  interface Walks {
    estimate: Promise<AccessCandidate[]>;
    /** Skutečné pěší vzdálenosti; dorazí později, nebo vrátí odhad. */
    refined: Promise<AccessCandidate[]>;
  }
  const accessCache = new Map<string, Walks>();

  const settingsOf = (): SearchSettings => ({
    speed: prefs.speed,
    maxMeters: prefs.maxMeters,
    wheelchair: prefs.wheelchair,
    slackSec: prefs.slackSec,
    banned: prefs.banned,
  });

  async function accessFor(place: PlaceRef): Promise<AccessCandidate[]> {
    const key = `${place.lat.toFixed(5)},${place.lng.toFixed(5)},${place.node ?? ''}`;
    let hit = accessCache.get(key);
    if (!hit) {
      const settings = settingsOf();
      const estimate = planner.call('access', { place, settings });
      const refined = estimate.then((list) => refineAccess(place, list, settings.speed, settings.maxMeters, walkDistances));
      hit = { estimate, refined };
      accessCache.set(key, hit);
      void estimate.catch(() => accessCache.delete(key));
    }
    const late = new Promise<null>((done) => setTimeout(() => done(null), REFINE_WAIT_MS));
    return (await Promise.race([hit.refined, late])) ?? hit.estimate;
  }

  async function runPlan(at: number, direction: 'dep' | 'arr', same = false): Promise<PlanResult> {
    const [a, b] = [from!, to!];
    // Dřívější a pozdější spojení se počítají se stejnou chůzí jako ta zobrazená.
    const [access, egress] = same && walks ? walks : await Promise.all([accessFor(a), accessFor(b)]);
    walks = [access, egress];
    return planner.call('plan', { from: a, to: b, access, egress, time: at, mode: direction, settings: settingsOf(), count: 5 });
  }

  async function search(): Promise<void> {
    const seq = ++searchSeq;
    expanded = null;
    nearby = null;
    message = '';
    if (!from || !to) {
      journeys = [];
      searching = false;
      alternatives = {};
      renderAll();
      return;
    }
    writeHash();
    alternatives = {};
    if (haversineKm(from, to) < 0.03) {
      journeys = [];
      message = 'Odkud a kam je to samé místo.';
      renderAll();
      return;
    }
    if (!meta) {
      searching = true;
      renderAll();
      return;
    }
    searching = true;
    renderAll();
    try {
      const at = mode === 'now' ? nowSec() : time;
      const res = await runPlan(at, mode === 'arr' ? 'arr' : 'dep');
      if (seq !== searchSeq) return;
      journeys = ordered(res.journeys);
      searchedAt = nowSec();
      if (res.outOfRange) {
        message = `Jízdní řád mám od ${dateText(meta.feedStart)} do ${dateText(meta.lastDay).replace(/\.$/, '')}. Vyber čas v tomhle rozmezí.`;
      } else if (!journeys.length) {
        message = 'Tudy mi nic nejede. Zkus jiný čas, delší chůzi nebo víc druhů dopravy v nastavení.';
      }
      selected = journeys[0]?.key ?? null;
    } catch (e) {
      if (seq !== searchSeq) return;
      journeys = [];
      message = e instanceof Error ? e.message : 'Hledání se nepovedlo.';
    }
    searching = false;
    renderAll();
    void findAlternatives(seq);
    void drawSelected(true);
    void refreshDelays(true);
  }

  /** U „Příjezd do“ je nahoře nejpozdější odchod, jinak nejdřívější. */
  function ordered(found: JourneyView[]): JourneyView[] {
    const latestFirst = mode === 'arr';
    const sorted = [...found].sort((a, b) =>
      latestFirst ? b.depart - a.depart || a.arrive - b.arrive : a.depart - b.depart || a.arrive - b.arrive,
    );
    return tagJourneys(sorted, latestFirst ? time : undefined);
  }

  /** „Dřívější“ a „Pozdější“ přidají další spojení k těm, co už jsou vidět. */
  async function more(direction: 'earlier' | 'later'): Promise<void> {
    if (!journeys.length) return;
    const seq = searchSeq;
    searching = true;
    renderResults();
    try {
      const res =
        direction === 'earlier'
          ? await runPlan(Math.min(...journeys.map((j) => j.arrive)) - 60, 'arr', true)
          : await runPlan(Math.max(...journeys.map((j) => j.depart)) + 60, 'dep', true);
      if (seq !== searchSeq) return;
      const known = new Set(journeys.map((j) => j.key));
      const added = res.journeys.filter((j) => !known.has(j.key));
      journeys = ordered([...journeys, ...added]);
      if (!added.length) say(direction === 'earlier' ? 'Dřív už nic lepšího nejede.' : 'Později už nic nevidím.');
    } catch {
      say('Další spojení se nenačetla.');
    }
    searching = false;
    renderResults();
    void refreshDelays(true);
  }

  async function findAlternatives(seq: number): Promise<void> {
    const [a, b] = [from!, to!];
    const profiles: Profile[] = ['foot', 'bike', 'car'];
    await Promise.all(
      profiles.map(async (p) => {
        const r = await route(p, a, b);
        if (seq !== searchSeq || !r) return;
        alternatives[p] = r;
        renderAlternatives();
      }),
    );
  }

  async function refreshDelays(force: boolean): Promise<void> {
    if (!journeys.length || (!force && nowSec() - delaysAt < 30)) return;
    const stops = boardingStops(journeys, nowSec());
    if (!stops.length) return;
    delaysAt = nowSec();
    const seq = searchSeq;
    const fresh = await fetchDelays(stops);
    if (seq !== searchSeq) return;
    delays = mergeLive(delays, fresh, nowSec());
    renderResults();
    void refreshVehicle();
  }

  async function refreshAlerts(force: boolean): Promise<void> {
    if (!force && nowSec() - alertsAt < ALERTS_EVERY_SEC) return;
    alertsAt = nowSec();
    const fresh = await fetchAlerts();
    const failed = fresh === null;
    const changed = failed !== alertsFailed || (!failed && JSON.stringify(fresh) !== JSON.stringify(alerts));
    alertsFailed = failed;
    if (fresh) alerts = fresh;
    if (!changed) return;
    renderResults();
    renderFooter();
  }

  /** Vůz, na který se u vybraného spojení čeká nebo ve kterém se jede. Metro polohu nehlásí. */
  function trackedRide(): { ride: RideView; tripId: string } | null {
    const now = nowSec();
    const journey = journeys.find((j) => j.key === selected);
    const ride = journey?.legs.find((l): l is RideView => l.kind === 'ride' && l.arr > now);
    if (!ride || ride.vehicle === 'metro' || ride.dep - now > 30 * 60) return null;
    const tripId = liveOf(delays, ride)?.tripId;
    return tripId ? { ride, tripId } : null;
  }

  async function refreshVehicle(): Promise<void> {
    const target = trackedRide();
    if (!target) {
      map.showVehicle(null, null);
      return;
    }
    if (nowSec() - vehicleAt < VEHICLE_EVERY_SEC) return;
    vehicleAt = nowSec();
    const seq = mapSeq;
    const position = await fetchVehicle(target.tripId);
    if (seq !== mapSeq) return;
    // Starší poloha než tři minuty by jen mátla.
    map.showVehicle(target.ride, position && nowSec() - position.at < 180 ? position : null);
  }

  /* ------------------------------------------------------------------ mapa */

  async function drawSelected(refit: boolean): Promise<void> {
    const seq = ++mapSeq;
    const journey = journeys.find((j) => j.key === selected);
    vehicleAt = 0;
    if (!journey || !meta) {
      map.clearPath();
      map.showVehicle(null, null);
      return;
    }
    const shapes = DATA_BASE + meta.shapes;
    const boarding = [...boardingFor(journey, metro, prefs.wheelchair).values()];
    const rideLines = await Promise.all(
      journey.legs.map((leg) => (leg.kind === 'ride' ? rideGeometry(shapes, leg) : Promise.resolve([leg.from, leg.to]))),
    );
    if (seq !== mapSeq) return;
    map.showJourney(journey, rideLines, boarding, refit);
    // Pěší úseky se hned kreslí rovně; skutečná trasa dorazí ze serveru později.
    const walked = await Promise.all(
      journey.legs.map(async (leg, i) => {
        if (leg.kind === 'ride') return rideLines[i];
        const r = await route('foot', leg.from, leg.to);
        return r ? [leg.from, ...r.geometry, leg.to] : rideLines[i];
      }),
    );
    if (seq === mapSeq) map.showJourney(journey, walked, boarding, false);
  }

  /* -------------------------------------------------------------- kreslení */

  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let toast = '';
  function say(text: string): void {
    toast = text;
    clearTimeout(toastTimer);
    if (text) {
      toastTimer = setTimeout(() => {
        toast = '';
        renderNotice();
      }, 6000);
    }
    renderNotice();
  }

  const dateText = (iso: string): string => {
    const [, m, d] = iso.split('-').map(Number);
    return `${d}. ${m}.`;
  };

  function renderNotice(): void {
    clear(notice);
    const add = (text: string, kind = ''): void => {
      notice.append(el('p', { className: kind }, text));
    };
    if (loadError) {
      notice.append(
        el('p', { className: 'error' }, `${loadError} `, el('button', { type: 'button', className: 'ghost', onclick: () => void loadData() }, 'Zkusit znovu')),
      );
    } else if (!meta) {
      add('Stahuju jízdní řád, chvilku…', 'busy');
    }
    if (toast) add(toast);
    if (message) add(message, 'warn');
    if (searching && meta) add('Hledám spojení…', 'busy');
    if (meta && !from && !to && !searching) {
      notice.append(
        el(
          'div',
          { className: 'intro' },
          el('p', {}, 'Napiš, odkud a kam. Najdu spojení po Praze a okolí podle skutečného jízdního řádu: kam dojít na zastávku, ať nečekáš, a do kterého vozu metra si stoupnout.'),
          el('button', { type: 'button', className: 'primary', onclick: () => locate('from') }, icon('locate', 16), ' Začít od mé polohy'),
        ),
      );
    }
    const walk = alternatives.foot;
    const best = journeys.length ? Math.min(...journeys.map((j) => j.arrive - j.depart)) : null;
    if (walk && best !== null && walk.meters / prefs.speed <= best) {
      add(`Pěšky to máš nejrychlejší: ${duration(walk.meters / prefs.speed)}.`, 'walk-wins');
    }
  }

  function renderAlternatives(): void {
    clear(alternativesRow);
    const items: Array<[Profile, IconName, string, string]> = [
      ['foot', 'walk', 'Pěšky', 'Čistě pěšky'],
      ['bike', 'bike', 'Kolo', 'Na kole'],
      ['car', 'car', 'Auto', 'Autem bez dopravní situace a parkování'],
    ];
    for (const [profile, symbol, label, title] of items) {
      const r = alternatives[profile];
      if (!r) continue;
      const sec = profile === 'foot' ? r.meters / prefs.speed : r.seconds;
      alternativesRow.append(
        el(
          'button',
          {
            type: 'button',
            title,
            onclick: () => {
              mapSeq++;
              selected = null;
              expanded = null;
              renderResults();
              map.showVehicle(null, null);
              showMap(true);
              map.showRoute(r.geometry, profile === 'foot');
            },
          },
          icon(symbol, 15),
          ` ${label} ${duration(sec)}`,
        ),
      );
    }
    renderNotice();
  }

  function renderResults(): void {
    const open = new Set([...list.querySelectorAll('details[open]')].map((d) => d.id));
    clear(list);
    if (!journeys.length) return;
    const ctx: ResultsContext = {
      now: nowSec(),
      delays,
      alerts,
      metro,
      landmarks,
      wheelchair: prefs.wheelchair,
      expanded,
      selected,
      axis: sharedAxis(journeys),
      nearby,
      onToggle: (key) => {
        expanded = expanded === key ? null : key;
        nearby = null;
        const changed = selected !== key;
        selected = key;
        renderResults();
        if (changed || expanded) void drawSelected(true);
      },
      onNearby: (j) => void findNearby(j),
      onShare: (j) => void share(j),
      onShowMap: () => {
        showMap(true);
        void drawSelected(true);
      },
    };
    const moreButton = (direction: 'earlier' | 'later', above: boolean): HTMLElement =>
      el(
        'button',
        { type: 'button', className: 'more', disabled: searching, onclick: () => void more(direction) },
        icon(above ? 'chevron-up' : 'chevron-down', 15),
        direction === 'earlier' ? ' Dřívější spojení' : ' Pozdější spojení',
      );
    // Tlačítko sedí na tom konci seznamu, kam nová spojení přibudou.
    const latestFirst = mode === 'arr';
    list.append(moreButton(latestFirst ? 'later' : 'earlier', true));
    for (const j of journeys) list.append(journeyCard(j, ctx));
    list.append(moreButton(latestFirst ? 'earlier' : 'later', false));
    for (const id of open) {
      const d = document.getElementById(id);
      if (d instanceof HTMLDetailsElement) d.open = true;
    }
  }

  async function findNearby(j: JourneyView): Promise<void> {
    nearby = 'loading';
    renderResults();
    try {
      const [access, egress] = walks!;
      const rows = await planner.call('nearby', { access, egress, arriveBy: j.arrive, settings: settingsOf() });
      if (expanded !== j.key) return;
      // Při hledání „teď“ nemá smysl radit odchod, který už uplynul.
      nearby = mode === 'now' ? rows.filter((r) => r.leaveBy >= nowSec() - 60) : rows;
    } catch {
      nearby = null;
      say('Okolní zastávky se nepodařilo spočítat.');
    }
    renderResults();
  }

  function renderPinned(): void {
    clear(pinnedRow);
    for (const place of prefs.pinned) {
      pinnedRow.append(
        el('button', { type: 'button', onclick: () => setPlace(from ? 'to' : 'from', place) }, icon('star', 13), ` ${place.name}`),
      );
    }
  }

  function renderFooter(): void {
    clear(footer);
    if (!meta) return;
    const built = new Date(meta.built);
    const b = pragueParts(built.getTime());
    const stale = Date.now() - built.getTime() > 3 * 86_400_000;
    footer.append(
      el(
        'p',
        { className: stale ? 'warn' : '' },
        stale ? icon('warning', 14) : '',
        ` Jízdní řád PID z ${b.day}. ${b.month}. ${b.hour}:${String(b.minute).padStart(2, '0')}, platí do ${dateText(meta.lastDay).replace(/\.$/, '')}.`,
        stale ? ' Delší dobu se neobnovil, ověř si spoj i jinde.' : '',
      ),
      alertsFailed ? el('p', { className: 'warn' }, 'Mimořádnosti PID se teď nepodařilo stáhnout.') : '',
      el('p', {}, 'Data: PID (CC BY 4.0), Golemio, pid.cz, OpenStreetMap. Poloha a hledaná místa zůstávají v prohlížeči; adresy a pěší trasy se ptají služeb OpenStreetMap.'),
    );
  }

  function renderAll(): void {
    renderNotice();
    renderAlternatives();
    renderResults();
  }

  /* ----------------------------------------------------------------- odkaz */

  const encodePlace = (p: PlaceRef): string =>
    `${p.lat.toFixed(5)},${p.lng.toFixed(5)},${p.node ?? ''},${encodeURIComponent(p.name)}`;

  function decodePlace(value: string | null): PlaceRef | null {
    const [lat, lng, node, ...name] = (value ?? '').split(',');
    const place = { lat: Number(lat), lng: Number(lng), node: Number(node) || undefined, name: '' };
    if (!Number.isFinite(place.lat) || !Number.isFinite(place.lng) || !lat) return null;
    try {
      place.name = decodeURIComponent(name.join(',')) || `${lat}, ${lng}`;
    } catch {
      place.name = `${lat}, ${lng}`;
    }
    return place;
  }

  function linkFor(at?: number): string {
    const parts = [`od=${encodePlace(from!)}`, `do=${encodePlace(to!)}`];
    if (at !== undefined) parts.push('rezim=dep', `cas=${at}`);
    else if (mode !== 'now') parts.push(`rezim=${mode}`, `cas=${time}`);
    return `${location.origin}${location.pathname}#${parts.join('&')}`;
  }

  function writeHash(): void {
    history.replaceState(null, '', linkFor());
  }

  function readHash(): void {
    const params = new Map(
      location.hash.slice(1).split('&').map((kv) => {
        const i = kv.indexOf('=');
        return [kv.slice(0, i), kv.slice(i + 1)] as [string, string];
      }),
    );
    const a = decodePlace(params.get('od') ?? null);
    const b = decodePlace(params.get('do') ?? null);
    const rezim = params.get('rezim');
    const cas = Number(params.get('cas'));
    if ((rezim === 'dep' || rezim === 'arr') && cas > 0) {
      mode = rezim;
      time = cas;
    }
    if (a) {
      from = a;
      fromInput.set(a);
    }
    if (b) {
      to = b;
      toInput.set(b);
    }
  }

  async function share(j: JourneyView): Promise<void> {
    // Odkaz míří na čas tohohle spojení, ať příjemce vidí totéž.
    const url = linkFor(j.depart - 60);
    const text = `${from!.name} → ${to!.name}, odjezd ${clock(j.depart)}, v cíli ${clock(j.arrive)} ${dayLabel(j.depart, nowSec())}`.trim();
    try {
      if (navigator.share) await navigator.share({ title: 'OptiRoute', text, url });
      else {
        await navigator.clipboard.writeText(url);
        say('Odkaz na spojení je zkopírovaný.');
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') say('Sdílení se nepovedlo.');
    }
  }

  /* ----------------------------------------------------------------- takty */

  function tick(): void {
    const now = nowSec();
    for (const node of list.querySelectorAll<HTMLElement>('.countdown')) {
      node.textContent = countdown(Number(node.dataset.depart), now);
    }
    if (document.visibilityState !== 'visible') return;
    // „Teď“ nesmí ukazovat spoje, které už odjely.
    if (mode === 'now' && journeys.length && !searching && !expanded && journeys[0].depart < now - 90 && now - searchedAt > 45) {
      void search();
      return;
    }
    void refreshDelays(false);
    void refreshAlerts(false);
    void refreshVehicle();
  }

  setInterval(tick, 5_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (!meta || nowSec() - loadedAt > RELOAD_AFTER_SEC) void loadData();
    tick();
  });
  window.addEventListener('hashchange', () => {
    readHash();
    map.setEnds(from, to, true);
    void search();
  });

  readHash();
  showMap(false);
  renderWhen();
  renderPinned();
  map.setEnds(from, to, true);
  tick();
  renderAll();
  void loadLandmarks().then((records) => (landmarks = records));
  void refreshAlerts(true);
  void loadData();
  if (from && to) void search();
}
