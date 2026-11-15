/**
 * Detail vybrané trasy: časová osa po segmentech, zvýrazněná čekání,
 * instrukce krok za krokem, rozpad nákladů, nejistota a ovládání mapy.
 */
import { arrivalOrigin, metroBoardingHint, positionLabel, stepText, getStationSchema, surfaceExitHint, landmarkFor } from '../core/boarding';
import { dayOffsetSuffix, formatDuration, formatTime } from '../core/time';
import type { Itinerary } from '../core/types';
import { fetchLiveDepartures } from '../data/golemio';
import { el, clear, fmtCzk, fmtKm, fmtCo2, fmtComfort } from './dom';
import { icon, iconMarkup, iconOrEmoji, type IconName } from './icons';
import { BOARDING_COLOR } from './boardingColors';
import { stationDiagramSvg } from './stationDiagram';

export interface DetailCallbacks {
  onClose(): void;
  onSoloToggle(solo: boolean): void;
  onFocusMap(): void;
}

/** Konfigurace živých odjezdů (Golemio, PID) pro vybranou trasu. */
export interface LiveConfig {
  /** GTFS id nástupních zastávek vybrané trasy. */
  stopIds: string[];
  apiKey: string;
  stopName: string;
}

export function renderDetail(
  container: HTMLElement,
  it: Itinerary | null,
  solo: boolean,
  cb: DetailCallbacks,
  live?: LiveConfig | null,
  /** Id linek metra v aktivní síti - jen u nich se počítá doporučení vozu/dveří (featura #2). */
  metroLineIds?: Set<string>,
  /** Název metro linky podle jejího id (pro přestup metro↔metro). */
  metroLineName?: (id: string) => string | undefined,
  /** Uživatel má zapnuté Jen bezbariérové trasy - pak i cesta ven musí být bez schodů. */
  bezSchodu?: boolean,
): void {
  clear(container);
  if (!it) {
    container.style.display = 'none';
    return;
  }
  container.style.display = '';

  const header = el(
    'div',
    { className: 'detail__header' },
    el('span', { 'aria-hidden': 'true' }, iconOrEmoji(it.icon, { size: 20 })),
    el('span', { className: 'detail__title' }, it.name),
    el(
      'button',
      { className: 'btn btn--small', onclick: () => cb.onFocusMap(), title: 'Přiblížit trasu na mapě' },
      icon('map', { size: 13 }),
      ' Na mapě',
    ),
    el(
      'button',
      {
        className: 'btn btn--small',
        'aria-pressed': String(solo),
        onclick: () => cb.onSoloToggle(!solo),
        title: 'Skrýt ostatní trasy na mapě',
      },
      icon(solo ? 'eye' : 'eye-off', { size: 13 }),
      solo ? ' Zobrazit vše' : ' Jen tuto',
    ),
    el(
      'button',
      { className: 'btn btn--small btn--ghost', 'aria-label': 'Zavřít detail', onclick: () => cb.onClose() },
      icon('close', { size: 14 }),
    ),
  );

  const stats = el(
    'div',
    { className: 'detail__stats' },
    stat('Celkem', formatDuration(it.totalMin)),
    stat('Odjezd', formatTime(it.departureMs)),
    stat('Příjezd', formatTime(it.arrivalMs) + dayOffsetSuffix(it.departureMs, it.arrivalMs)),
    stat('Délka', fmtKm(it.distanceKm)),
    stat('Čekání', it.waitMin > 0.4 ? formatDuration(it.waitMin) : 'žádné'),
    stat('Přestupy', String(it.transfers)),
    stat('Cena', fmtCzk(it.cost)),
    stat('Emise', fmtCo2(it.emissions)),
    // Komfort se při zeštíhlení seznamu přesunul „do detailu", jenže v něm
    // nikdy nebyl - v souhrnu chyběl. Bez tohohle by hodnocení pohodlí
    // z appky zmizelo úplně.
    stat('Komfort', fmtComfort(it.comfort)),
    stat('Spolehlivost', `${Math.round(it.reliability * 100)} % · ±${Math.round(it.uncertaintyMin)} min`),
  );

  // Časová osa.
  const timeline = el('div', { className: 'timeline', role: 'list', 'aria-label': 'Průběh trasy' });
  const segs = it.segments;
  const finalDest = segs.length ? segs[segs.length - 1].to : null;
  segs.forEach((seg, i) => {
    const durMin = seg.endMin - seg.startMin;
    if (durMin < 0.05 && seg.kind !== 'wait') return;
    const isWait = seg.kind === 'wait' || seg.kind === 'setup' || seg.kind === 'teardown';
    const sub: string[] = [formatDuration(durMin)];
    if (seg.distanceKm > 0.005) sub.push(fmtKm(seg.distanceKm));
    if (seg.kind === 'ride' || seg.kind === 'transit' || seg.kind === 'walk') {
      sub.push(seg.realGeometry ? 'reálná geometrie' : 'odhad trasy');
    }
    if (seg.note) sub.push(seg.note);

    const body: HTMLElement[] = [
      el('div', { className: 'tl-item__label' }, iconOrEmoji(seg.icon, { size: 14 }), ` ${seg.label}`),
      el('div', { className: 'tl-item__sub' }, sub.join(' · ')),
    ];

    // Featura #2: u výstupního úseku metra doporuč vůz nejblíž cíli/přestupu.
    if (seg.kind === 'transit' && metroLineIds && metroLineIds.has(seg.refId) && finalDest) {
      const nextTransit = segs.slice(i + 1).find((s) => s.kind === 'transit');
      const target = nextTransit ? nextTransit.from : finalDest;
      // Přestup metro↔metro = další úsek je taky metro; pak se cílí na přestup, ne výstup.
      const isMetroTransfer = !!(nextTransit && metroLineIds.has(nextTransit.refId));
      const transferLine = isMetroTransfer
        ? (nextTransit && metroLineName?.(nextTransit.refId)) || 'jinou linku'
        : undefined;
      // Směr příjezdu z geometrie úseku - spojnice nástup→výstup se u oblouků otáčí.
      const hint = metroBoardingHint(seg.to, arrivalOrigin(seg.geometry, seg.from), target, transferLine, { bezSchodu });
      if (hint) {
        const targetTxt =
          hint.targetKind === 'transfer'
            ? `přestupu na linku ${hint.exitLabel}`
            : `výstupu „${hint.exitLabel}“`;
        const title =
          hint.targetKind === 'exit'
            ? `Odhad chůze uvnitř stanice ~${Math.round(hint.walkSec / 5) * 5} s · zdroj: PID data`
            : hint.walkSec > 0
              ? `Odhad chůze na přestup ~${Math.round(hint.walkSec / 5) * 5} s · zdroj: PID data`
              : 'Doporučený vůz nejblíž přestupní chodbě · zdroj: PID data';
        body.push(
          el(
            'div',
            { className: 'tl-item__board', title },
            icon('door', { size: 14, className: 'inline-ic' }),
            `Nastupte do ${hint.car}. vozu z ${hint.carOf}${hint.position ? ` (${positionLabel(hint.position)})` : ''} - vystoupíte nejblíž ${targetTxt}.`,
          ),
        );
        if (hint.steps.length > 0) {
          body.push(
            el(
              'div',
              { className: 'tl-item__steps' },
              `${hint.targetKind === 'transfer' ? 'Kudy na přestup' : 'Kudy ven'}: ${hint.steps.map(stepText).join(' → ')}`,
            ),
          );
        }
        // Bezbariérovost. Uživatel si vyžádal trasy bez schodů, takže i cesta
        // ven musí být bez schodů - a když taková není, musí to zaznít. Tiše
        // poradit eskalátor člověku na vozíku je horší než přiznat, že to nejde.
        if (hint.stepFree === 'neni') {
          body.push(
            el(
              'div',
              { className: 'tl-item__steps', title: 'Podle dat PID (pathways) tu žádná cesta bez schodů a eskalátorů nevede' },
              icon('warning', { size: 14, className: 'inline-ic' }),
              'Bezbariérová cesta ven tu podle dat není - popsaná cesta vede po schodech nebo eskalátoru.',
            ),
          );
        } else if (hint.stepFree === 'ano') {
          body.push(
            el(
              'div',
              { className: 'tl-item__steps', title: 'Vybrán výstup, ke kterému vede cesta bez schodů a eskalátorů' },
              icon('check', { size: 14, className: 'inline-ic' }),
              'Tahle cesta ven je bez schodů (výtahem a chodbami).',
            ),
          );
        }
        // Ručně sbíraná orientace na peronu (sloupy/koše) - jen když existuje záznam.
        const lm = landmarkFor(hint.platformId, seg.to, hint.car, hint.targetKind);
        if (lm) {
          const suffix = lm.confidence === 'guess' ? ' (odhad)' : '';
          body.push(
            el(
              'div',
              { className: 'tl-item__steps', title: 'Ručně ověřená orientace na nástupišti' },
              icon('map-pin', { size: 14, className: 'inline-ic' }),
              `Kde stát: ${lm.note || lm.landmarkRef}${suffix}`,
            ),
          );
        }
        // Schéma nástupiště z OpenStreetMap (jen stanice, co mají OSM data).
        const schema = getStationSchema(hint.stationId, hint.platformId);
        if (schema) {
          const svgWrap = el('div', { className: 'station-diagram' });
          svgWrap.innerHTML = stationDiagramSvg(schema, hint.carOf, hint.car, hint.exitLabel);
          const note = el('div', { className: 'muted', style: 'font-size:10px;margin-top:2px' }, 'Schéma z OpenStreetMap · sloupy v OSM nejsou.');
          body.push(el('details', { className: 'tl-item__diagram' }, el('summary', {}, icon('map', { size: 14, className: 'inline-ic' }), 'Schéma stanice'), svgWrap, note));
        }
        // Pomocník ručního sběru orientace na peronu (docs/DATA-SBER-PERON.md):
        // stop_id koleje + tlačítko zkopíruje předvyplněný záznam - na peronu
        // se pak doplní jen směr, sloup/koš a věta pro uživatele.
        const lineName = metroLineName?.(seg.refId);
        const copyBtn = el(
          'button',
          {
            className: 'btn btn--small btn--ghost',
            title: 'Zkopíruje předvyplněný JSON záznam pro ruční sběr sloupů/košů (docs/DATA-SBER-PERON.md) - doplníš jen směr, orientační bod a větu.',
            onclick: () => {
              const record = {
                // NFD + odstranění diakritiky, ať „Můstek" → „mustek" (ne „m-stek").
                id: `${lineName ?? 'x'}-SMER-${hint.station}-v${hint.car}`
                  .normalize('NFD')
                  .replace(/[̀-ͯ]/g, '')
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, '-'),
                line: lineName ?? 'DOPLŇ',
                vehicleType: 'metro',
                directionHeadsign: 'DOPLŇ: cílová stanice na čele soupravy',
                station: hint.station,
                stationId: hint.platformId,
                targetExit: hint.exitLabel,
                targetType: hint.targetKind,
                transferLine: hint.targetKind === 'transfer' ? hint.exitLabel : null,
                carNumber: hint.car,
                carCount: hint.carOf,
                doorInCar: null,
                landmarkType: 'sloup',
                landmarkRef: 'DOPLŇ: např. 4.-5. sloup od čela (čelo = směr jízdy)',
                landmarkSide: 'mezi-body',
                platformSide: 'ostrovni',
                note: 'DOPLŇ: věta pro uživatele',
                photoUrl: null,
                confidence: 'single',
                capturedAt: new Date().toISOString().slice(0, 10),
                capturedBy: 'AH',
              };
              const json = JSON.stringify(record, null, 2);
              const done = (ic: IconName, txt: string): void => {
                copyBtn.innerHTML = `${iconMarkup(ic, { size: 13 })} ${txt}`;
                window.setTimeout(() => { copyBtn.innerHTML = `${iconMarkup('clipboard', { size: 13 })} šablona sběru`; }, 1500);
              };
              // Bez clipboardu (ne-secure kontext, LAN z mobilu) i při odepření
              // oprávnění nabídni ruční zkopírování - žádné tiché selhání.
              if (!navigator.clipboard) {
                window.prompt('Zkopírujte záznam ručně:', json);
                return;
              }
              navigator.clipboard.writeText(json).then(
                () => done('check', 'zkopírováno'),
                () => { done('close', 'nelze kopírovat'); window.prompt('Zkopírujte záznam ručně:', json); },
              );
            },
          },
        );
        copyBtn.innerHTML = `${iconMarkup('clipboard', { size: 13 })} šablona sběru`;
        body.push(
          el(
            'div',
            { className: 'muted', style: 'font-size:10px;margin-top:2px;display:flex;gap:6px;align-items:center' },
            el('span', {}, `kolej ${hint.platformId}`),
            copyBtn,
          ),
        );
      }
    }

    // Stanoviště v uzlu (GTFS platform_code). Na velkých uzlech je samotný název
    // zastávky nejednoznačný - Černý Most má 20 sloupků, Smíchovské nádraží 18 -
    // takže bez tohohle uživatel stojí v terminálu a neví, kam jít. U metra se
    // vynechává: tam je „nástupiště 1/2" méně srozumitelné než featura #2 výš.
    const isMetroSeg = !!(metroLineIds && metroLineIds.has(seg.refId));

    // Chůze na zastávku / přestup mezi sloupky: podstatné je, KAM dojít.
    // „Přestup pěšky: Karlovo náměstí → Karlovo náměstí" bez tohohle nedává smysl.
    if (seg.kind === 'walk' && seg.to.platform) {
      const nextTransit = segs.slice(i + 1).find((s) => s.kind === 'transit');
      const toMetro = !!(nextTransit && metroLineIds && metroLineIds.has(nextTransit.refId));
      if (!toMetro) {
        body.push(
          el(
            'div',
            { className: 'tl-item__board', title: 'Označení stanoviště z jízdního řádu' },
            icon('door', { size: 14, className: 'inline-ic' }),
            `Jděte na stanoviště ${seg.to.platform}.`,
          ),
        );
      }
    }

    if (seg.kind === 'transit' && !isMetroSeg && (seg.from.platform || seg.to.platform)) {
      const word = seg.vehicle === 'train' ? 'nástupiště' : 'stanoviště';
      const bits: string[] = [];
      if (seg.from.platform) bits.push(`nástup ${word} ${seg.from.platform}`);
      if (seg.to.platform) bits.push(`výstup ${word} ${seg.to.platform}`);
      body.push(
        el(
          'div',
          { className: 'tl-item__board', title: 'Označení stanoviště z jízdního řádu' },
          icon('door', { size: 14, className: 'inline-ic' }),
          bits.join(' · '),
        ),
      );
    }

    // Zastávka na znamení. V PID je tak obsluhováno ~66 % všech zastavení, takže
    // bez téhle věty může uživateli vůz prostě projet kolem.
    if (seg.kind === 'transit' && (seg.boardRequest || seg.exitRequest)) {
      // U vlaku dává „znamení rukou" a „tlačítko STOP" nesmysl - tam se zastavení
      // na znamení řeší úplně jinak, tak řekneme jen holý fakt bez návodu.
      const jeVlak = seg.vehicle === 'train';
      const say: string[] = [];
      if (seg.boardRequest === 'signal')
        say.push(jeVlak ? 'nástupní zastávka je na znamení' : 'nástupní zastávka je na znamení - dej řidiči znamení rukou');
      if (seg.boardRequest === 'phone') say.push('nástupní zastávka je jen na telefonickou objednávku');
      if (seg.exitRequest === 'signal')
        say.push(jeVlak ? 'výstupní zastávka je na znamení' : 'výstupní zastávka je na znamení - zmáčkni tlačítko STOP');
      if (seg.exitRequest === 'phone') say.push('výstup jen po předchozí objednávce');
      if (say.length) {
        const txt = say.join(', ');
        body.push(
          el(
            'div',
            { className: 'tl-item__board', title: 'Z jízdního řádu (pickup_type / drop_off_type)' },
            icon('warning', { size: 14, className: 'inline-ic' }),
            txt.charAt(0).toUpperCase() + txt.slice(1) + '.',
          ),
        );
      }
    }

    // Featura #2 (povrch): tramvaj/trolejbus/bus - vepředu/vzadu podle pokračování trasy.
    // Vlak (3-8 vozů) ani přívoz (jedna lávka) takovou radu nesnesou - u nich by
    // věta „vystupte v přední části vozu" byla nepravdivá, tak radši mlčíme.
    const surfaceHintOk = seg.vehicle === 'bus' || seg.vehicle === 'tram' || seg.vehicle === undefined;
    if (seg.kind === 'transit' && finalDest && !isMetroSeg && surfaceHintOk) {
      const nextTransit = segs.slice(i + 1).find((s) => s.kind === 'transit');
      const target = nextTransit ? nextTransit.from : finalDest;
      const end = surfaceExitHint(arrivalOrigin(seg.geometry, seg.from), seg.to, target);
      if (end) {
        const txt =
          end === 'front'
            ? 'Vystupte v přední části vozu (pokračujete ve směru jízdy).'
            : 'Vystupte v zadní části vozu (pokračujete proti směru jízdy).';
        body.push(
          el('div', { className: 'tl-item__board', title: 'Podle pokračování trasy vůči směru jízdy' }, icon(seg.vehicle === 'tram' ? 'tram' : 'bus', { size: 14, className: 'inline-ic' }), txt),
        );
      }
    }

    timeline.append(
      el(
        'div',
        { className: `tl-item${isWait ? ' tl-item--wait' : ''}`, role: 'listitem', style: `--seg-color:${isWait ? 'var(--wait)' : seg.color}` },
        el('div', { className: 'tl-item__time' }, formatTime(it.departureMs + seg.startMin * 60_000)),
        el(
          'div',
          { className: 'tl-item__rail', 'aria-hidden': 'true' },
          el('div', { className: 'tl-item__dot' }),
          el('div', { className: 'tl-item__line' }),
        ),
        el('div', { className: 'tl-item__body' }, ...body),
      ),
    );
  });
  // Cílový bod.
  timeline.append(
    el(
      'div',
      { className: 'tl-item', role: 'listitem', style: `--seg-color:${BOARDING_COLOR.exit}` },
      el('div', { className: 'tl-item__time' }, formatTime(it.arrivalMs) + dayOffsetSuffix(it.departureMs, it.arrivalMs)),
      el('div', { className: 'tl-item__rail', 'aria-hidden': 'true' }, el('div', { className: 'tl-item__dot' })),
      el('div', { className: 'tl-item__body' }, el('div', { className: 'tl-item__label' }, icon('flag', { size: 14 }), ' Cíl')),
    ),
  );

  // Rozpad nákladů.
  const costRows: Array<[string, number]> = [];
  for (const seg of it.segments) {
    if (seg.cost > 0.01) costRows.push([seg.label, seg.cost]);
  }
  const segCostSum = costRows.reduce((s, [, c]) => s + c, 0);
  if (it.cost - segCostSum > 0.5) costRows.push(['Jízdenka / poplatky', it.cost - segCostSum]);

  const costTable =
    it.cost > 0.01
      ? el(
          'table',
          { className: 'cost-breakdown', 'aria-label': 'Rozpad nákladů' },
          ...costRows.map(([label, c]) =>
            el('tr', {}, el('td', {}, label), el('td', {}, fmtCzk(c))),
          ),
          el('tr', {}, el('td', {}, 'Celkem'), el('td', {}, fmtCzk(it.cost))),
        )
      : el('div', { className: 'muted' }, 'Tato varianta je zdarma.');

  const why = el('div', { className: 'detail__why' }, icon('bulb', { size: 14, className: 'inline-ic' }), it.why);

  // „Mimo okno": důvod dřív žil jen v atributu title na štítku (na dotyku
  // neviditelný) - v detailu ho ukážeme viditelně.
  const windowNote = it.windowNote
    ? el('div', { className: 'alert alert--warn', role: 'note' }, `Mimo časové okno: ${it.windowNote}`)
    : null;

  const recommend = it.recommendReason
    ? el('div', { className: 'detail__why' }, icon('award', { size: 14, className: 'inline-ic' }), `Proč doporučujeme: ${it.recommendReason}`)
    : null;

  const uncertainty = el(
    'div',
    { className: 'muted' },
    `Nejistota odhadu: příjezd ${formatTime(it.arrivalMs)}${dayOffsetSuffix(it.departureMs, it.arrivalMs)} ± ${Math.round(it.uncertaintyMin)} min `,
    `(spolehlivost ${Math.round(it.reliability * 100)} %). `,
    it.dataSource === 'estimate'
      ? 'Výpočet vychází z odhadového modelu (vzdušná vzdálenost × nepřímost), ne z reálných dat.'
      : 'Geometrie trasy pochází z reálného routování; časy jsou modelové.',
  );

  // Živé odjezdy (Golemio) - best effort, načítají se asynchronně.
  let liveBox: HTMLElement | null = null;
  if (live && live.stopIds.length > 0 && it.segments.some((s) => s.kind === 'transit')) {
    liveBox = el('div', { className: 'live-box', role: 'status' }, el('div', { className: 'muted' }, 'Načítám živé odjezdy…'));
    void fetchLiveDepartures(live.stopIds, live.apiKey).then((deps) => {
      if (!liveBox || !liveBox.isConnected) return;
      clear(liveBox);
      if (deps.length === 0) {
        liveBox.append(el('div', { className: 'muted' }, 'Živé odjezdy se nepodařilo načíst (klíč, síť, nebo zastávka mimo PID).'));
        return;
      }
      liveBox.append(el('div', { className: 'card__title', style: 'margin:0 0 6px' }, `Živé odjezdy · ${live.stopName}`));
      for (const d of deps.slice(0, 5)) {
        liveBox.append(
          el(
            'div',
            { className: 'live-row' },
            el('strong', { className: 'live-row__route' }, d.route),
            el('span', { className: 'grow' }, d.headsign),
            el(
              'span',
              { className: 'live-row__time' },
              formatTime(d.predictedMs),
              d.delayMin > 0 ? el('span', { className: 'live-row__delay' }, ` +${Math.round(d.delayMin)} min`) : null,
            ),
          ),
        );
      }
      liveBox.append(el('div', { className: 'muted', style: 'margin-top:4px' }, 'Zdroj: Golemio API (PID), živá data se zpožděními.'));
    });
  }

  container.append(
    header,
    stats,
    el('div', { className: 'card__title', style: 'margin-top:4px' }, 'Časová osa'),
    timeline,
    ...(liveBox ? [liveBox] : []),
    el('div', { className: 'card__title' }, 'Náklady'),
    costTable,
    ...(recommend ? [recommend] : []),
    why,
    ...(windowNote ? [windowNote] : []),
    uncertainty,
  );
}

function stat(label: string, value: string): HTMLElement {
  return el(
    'div',
    { className: 'stat' },
    el('div', { className: 'stat__label' }, label),
    el('div', { className: 'stat__value' }, value),
  );
}

export { fmtComfort };
