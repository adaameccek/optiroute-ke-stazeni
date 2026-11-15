// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  applyPayload,
  applyProfileToSession,
  buildShareUrl,
  defaultState,
  exportJson,
  importJson,
  loadState,
  parseLocalToMs,
  readShareUrl,
} from '../src/state/store';
import { pragueParts } from '../src/core/time';

/** Base64url kódování payloadu — stejné jako v aplikaci (pro testy URL). */
function encodeHash(obj: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeHash(hash: string): unknown {
  const b64 = hash.replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(
    new TextDecoder().decode(
      Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0)),
    ),
  );
}

describe('parseLocalToMs', () => {
  it('čte čas jako Europe/Prague bez ohledu na pásmo prohlížeče', () => {
    const ms = parseLocalToMs('2026-01-15T12:00');
    expect(ms).not.toBeNull();
    const p = pragueParts(ms!);
    expect([p.year, p.month, p.day, p.hour, p.minute]).toEqual([2026, 1, 15, 12, 0]);
  });

  it('neplatný vstup → null', () => {
    expect(parseLocalToMs('nesmysl')).toBeNull();
  });
});

describe('export / import konfigurace', () => {
  it('roundtrip zachová body, režimy i síť MHD', () => {
    const s = defaultState();
    s.origin = { lat: 50.1, lng: 14.5, name: 'Domov' };
    s.destination = { lat: 49.2, lng: 16.6 };
    s.modes = s.modes.map((m) => (m.id === 'walk' ? { ...m, speedKmh: 6 } : m));
    s.manualTransit = {
      stops: [{ id: 'x', name: 'X', lat: 50, lng: 14 }, { id: 'y', name: 'Y', lat: 50.01, lng: 14.02 }],
      lines: [
        {
          id: 'l',
          name: 'L',
          vehicle: 'bus',
          color: '#123456',
          stopIds: ['x', 'y'],
          headwayMin: 7,
          speedKmh: 20,
          dwellMin: 0.5,
          costFlat: 12,
          emissionsPerKm: 50,
          comfort: 3,
          accessible: true,
          bidirectional: true,
        },
      ],
      maxAccessKm: 1.2,
      transferMin: 3,
      source: 'manual',
    };

    const json = exportJson(s);
    const restored = importJson(defaultState(), json);
    expect(restored).not.toBeNull();
    expect(restored!.origin?.name).toBe('Domov');
    expect(restored!.modes.find((m) => m.id === 'walk')!.speedKmh).toBe(6);
    expect(restored!.manualTransit?.lines[0].headwayMin).toBe(7);
  });

  it('poškozený JSON → null, žádný pád', () => {
    expect(importJson(defaultState(), '{poškozeno')).toBeNull();
  });

  it('payload s nesmyslnými souřadnicemi se ignoruje', () => {
    const restored = applyPayload(defaultState(), { origin: { lat: 'x', lng: null } });
    expect(restored.origin).toBeNull();
  });
});

describe('sdílení přes URL', () => {
  it('odkaz obsahuje zakódovaný stav', () => {
    const s = defaultState();
    s.origin = { lat: 50.0875, lng: 14.4213, name: 'Praha' };
    const url = buildShareUrl(s);
    expect(url).toMatch(/#s=/);
    // Payload je base64url — dekódovatelný zpět.
    const hash = new URL(url).hash.slice(3);
    const b64 = hash.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = JSON.parse(
      new TextDecoder().decode(Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0))),
    );
    expect(decoded.origin.name).toBe('Praha');
  });

  it('vlastní režim přežije roundtrip a označí se jako uživatelský', () => {
    const s = defaultState();
    s.modes = [...s.modes, { ...s.modes[0], id: 'custom-test', name: 'Segway', userDefined: true }];
    const restored = importJson(defaultState(), exportJson(s));
    const custom = restored!.modes.find((m) => m.id === 'custom-test');
    expect(custom).toBeDefined();
    expect(custom!.name).toBe('Segway');
    expect(custom!.userDefined).toBe(true);
  });

  it('plný roundtrip: buildShareUrl → readShareUrl → applyPayload', () => {
    const s = defaultState();
    s.origin = { lat: 50.1, lng: 14.5, name: 'Domov' };
    s.destination = { lat: 49.2, lng: 16.6 };
    const url = buildShareUrl(s);
    window.location.hash = new URL(url).hash;
    const payload = readShareUrl();
    expect(payload).not.toBeNull();
    const restored = applyPayload(defaultState(), payload);
    expect(restored.origin?.name).toBe('Domov');
    expect(restored.destination?.lat).toBeCloseTo(49.2, 5);
    window.location.hash = '';
  });
});

describe('bezpečnost sdílení: citlivé parametry neopouštějí prohlížeč', () => {
  const withSecret = (): ReturnType<typeof defaultState> => {
    const s = defaultState();
    s.paramValues = {
      'geocode.nominatimEndpoint': 'https://user:TAJNE-HESLO@nominatim.example.com',
      'routing.osrmEndpoint': 'https://user:TAJNE-HESLO@osrm.example.com',
      'routing.orsApiKey': 'TAJNE-HESLO-ORS-KLIC-12345',
      'transit.fareCzk': 26,
    };
    return s;
  };

  it('sdílecí URL citlivé hodnoty neobsahuje, necitlivé ano', () => {
    const url = buildShareUrl(withSecret());
    expect(url).not.toContain('TAJNE-HESLO');
    const decoded = decodeHash(new URL(url).hash.slice(3)) as { paramValues: Record<string, unknown> };
    expect(decoded.paramValues['geocode.nominatimEndpoint']).toBeUndefined();
    expect(decoded.paramValues['routing.orsApiKey']).toBeUndefined();
    expect(decoded.paramValues['transit.fareCzk']).toBe(26);
  });

  it('export JSON citlivé hodnoty neobsahuje', () => {
    expect(exportJson(withSecret())).not.toContain('TAJNE-HESLO');
  });

  it('netrusted payload nemůže podstrčit citlivé hodnoty; trusted (localStorage) ano', () => {
    const evil = { paramValues: { 'routing.orsApiKey': 'PODVRZENY-KLIC-123456789' } };
    expect(applyPayload(defaultState(), evil).paramValues['routing.orsApiKey']).toBeUndefined();
    expect(
      applyPayload(defaultState(), evil, { trusted: true }).paramValues['routing.orsApiKey'],
    ).toBe('PODVRZENY-KLIC-123456789');
  });

  it('migrace starého formátu settings: přepínače ano, endpointy jen trusted', () => {
    const old = { v: 1, settings: { onlineGeocode: false, nominatimEndpoint: 'https://x.example.com' } };
    const untrusted = applyPayload(defaultState(), old);
    expect(untrusted.paramValues['geocode.online']).toBe(false);
    expect(untrusted.paramValues['geocode.nominatimEndpoint']).toBeUndefined();
    const trusted = applyPayload(defaultState(), old, { trusted: true });
    expect(trusted.paramValues['geocode.nominatimEndpoint']).toBe('https://x.example.com');
    // Stará data bez volby zdroje MHD se chovala jako demo.
    expect(trusted.transitSource).toBe('demo');
  });
});

describe('bezpečnost sdílení: sanitizace jmen a barev (XSS / CSS injekce)', () => {
  it('jméno bodu A/B ze sdílení se ořízne a koercuje na string', () => {
    const evil = {
      origin: { lat: 50, lng: 14, name: '<img src=x onerror=alert(1)>'.repeat(10) },
      destination: { lat: 50.1, lng: 14.1, name: 42 },
    };
    const out = applyPayload(defaultState(), evil);
    expect(out.origin?.lat).toBe(50); // bod se převezme (souřadnice validní)
    expect(typeof out.origin?.name).toBe('string');
    expect((out.origin?.name ?? '').length).toBeLessThanOrEqual(80);
    expect(out.destination?.name).toBe(''); // ne-string → prázdno
  });

  it('nevaliditní barva režimu ze sdílení spadne na default (CSS injekce neprojde)', () => {
    const evil = {
      modes: [{ id: 'walk', name: 'Pěšky', color: '#000;background:url(https://evil/x)', enabled: true }],
    };
    const out = applyPayload(defaultState(), evil);
    const walk = out.modes.find((m) => m.id === 'walk')!;
    expect(walk.color).not.toContain(';');
    expect(walk.color).not.toContain('url(');
  });
});

describe('odolnost proti poškozenému payloadu', () => {
  it('null prvky v manualTransit.stops/lines neshodí applyPayload a filtrují se', () => {
    const restored = applyPayload(defaultState(), {
      manualTransit: {
        stops: [null, { id: 'ok', name: 'OK', lat: 50, lng: 14 }, { id: 'ok2', name: 'OK2', lat: 50.01, lng: 14.01 }],
        lines: [null, 7, { stopIds: [1, 2] }, { id: 'l', stopIds: ['ok', 'ok2'] }],
      },
    });
    expect(restored.manualTransit?.stops).toHaveLength(2);
    expect(restored.manualTransit?.lines).toHaveLength(1);
  });

  it('degenerovaná síť (bez validních zastávek/linek) → zůstane demo síť', () => {
    const restored = applyPayload(defaultState(), {
      manualTransit: { stops: [null], lines: [{}] },
    });
    expect(restored.manualTransit).toBeNull();
  });

  it('zlomyslný hash #s= neshodí loadState', () => {
    window.location.hash = '#s=' + encodeHash({ manualTransit: { stops: [null], lines: [{}] } });
    expect(() => loadState()).not.toThrow();
    window.location.hash = '#s=@@@nevalidní base64@@@';
    expect(() => loadState()).not.toThrow();
    window.location.hash = '';
  });

  it('nesmyslné číselné parametry režimu se nahradí výchozími', () => {
    const restored = applyPayload(defaultState(), {
      modes: [{ id: 'walk', speedKmh: 'rychle', comfort: null, enabled: true }],
    });
    const walk = restored.modes.find((m) => m.id === 'walk')!;
    expect(Number.isFinite(walk.speedKmh)).toBe(true);
    expect(walk.speedKmh).toBeGreaterThan(0);
    expect(walk.enabled).toBe(true);
  });

  it('neznámá metrika zón a klíč řazení se ignorují', () => {
    const restored = applyPayload(defaultState(), { zoneMetric: 'hack', sort: { key: 'hack', weights: { time: 'x' } } });
    expect(restored.zoneMetric).toBe('bestMode');
    expect(restored.sort.key).toBe('score');
    expect(Number.isFinite(restored.sort.weights.time)).toBe(true);
  });

  it('aktivní profil, který neexistuje, spadne na první dostupný', () => {
    const restored = applyPayload(defaultState(), { activeProfileId: 'neexistuje' });
    expect(restored.profiles.some((p) => p.id === restored.activeProfileId)).toBe(true);
  });
});

describe('časová okna: převody a sanitizace', () => {
  it('convertWindow: od–do ⇄ v± je vzájemně konzistentní', async () => {
    const { convertWindow, windowBoundsMs } = await import('../src/state/store');
    const range = { mode: 'range' as const, from: '2026-06-11T08:00', to: '2026-06-11T09:00', center: null, tolMin: 0 };
    const center = convertWindow(range, 'center');
    expect(center.center).toBe('2026-06-11T08:30');
    expect(center.tolMin).toBe(30);
    const back = convertWindow(center, 'range');
    const b1 = windowBoundsMs(range);
    const b2 = windowBoundsMs(back);
    expect(b2.fromMs).toBe(b1.fromMs);
    expect(b2.toMs).toBe(b1.toMs);
  });

  it('migrace legacy formátu času (timeMode/arriveByLocal) na okna', () => {
    const restored = applyPayload(defaultState(), {
      v: 1, timeMode: 'depart', departLocal: '2026-06-11T07:30', arriveByLocal: '2026-06-11T09:00',
    });
    expect(restored.timeDep.center).toBe('2026-06-11T07:30');
    expect(restored.timeArr.to).toBe('2026-06-11T09:00');
  });

  it('JS programy nepřežijí nedůvěryhodný payload; vizuální/výrazové ano', () => {
    const progs = [
      { id: 'a', kind: 'sort', name: 'JS', mode: 'js', js: 'alert(1)', expr: '', visual: { join: 'A', filter: [], sort: [], when: null } },
      { id: 'b', kind: 'filter', name: 'Expr', mode: 'expr', expr: 'cas < 30', js: '', visual: { join: 'A', filter: [], sort: [], when: null } },
    ];
    const untrusted = applyPayload(defaultState(), { customPrograms: progs });
    expect(untrusted.customPrograms.map((p) => p.id)).toEqual(['b']);
    const trusted = applyPayload(defaultState(), { customPrograms: progs }, { trusted: true });
    expect(trusted.customPrograms).toHaveLength(2);
  });
});

describe('profily hledání', () => {
  it('vestavěné profily existují a aplikují jen uložené sekce', async () => {
    const { applySearchProfileToState } = await import('../src/state/store');
    const s = defaultState();
    s.sort = { ...s.sort, carFreeOnly: true };
    const patch = applySearchProfileToState(s, 'sp-latest');
    expect(patch.strategy).toBe('latest');
    expect(patch.sort?.key).toBe('departure');
    // Sekce „režimy" a „okna" vestavěný profil neukládá → nemění je.
    expect(patch.modes).toBeUndefined();
    expect(patch.timeArr).toBeUndefined();
  });

  it('captureSearchProfileData sebere jen zvolené sekce ze stavu', async () => {
    const { captureSearchProfileData } = await import('../src/state/store');
    const s = defaultState();
    s.strategy = 'earliest';
    s.modes = s.modes.map((m) => ({ ...m, enabled: m.id === 'walk' }));
    const d = captureSearchProfileData(s, { strategy: true, sort: false, programs: false, modes: true, windows: false });
    expect(d.strategy).toBe('earliest');
    expect(d.sort).toBeUndefined();
    expect(d.enabledModeIds).toEqual(['walk']);
  });

  it('profily hledání přežijí sdílecí roundtrip vč. nových sort klíčů', () => {
    const s = defaultState();
    s.searchProfiles = [...s.searchProfiles];
    s.activeSearchProfile = 'sp-earliest';
    s.sort = { ...s.sort, key: 'arrival' };
    const url = buildShareUrl(s);
    window.location.hash = new URL(url).hash;
    const restored = applyPayload(defaultState(), readShareUrl());
    window.location.hash = '';
    expect(restored.activeSearchProfile).toBe('sp-earliest');
    expect(restored.sort.key).toBe('arrival');
    expect(restored.searchProfiles.some((p) => p.id === 'sp-latest')).toBe(true);
  });
});

describe('profily ↔ sezení', () => {
  it('přepnutí profilu nasadí váhy, řazení a metriku zón do sezení', () => {
    const s = defaultState();
    const patch = applyProfileToSession(s, 'p-fast');
    expect(patch.activeProfileId).toBe('p-fast');
    expect(patch.sort?.key).toBe('time');
    expect(patch.sort?.weights.time).toBe(1);
    expect(patch.sort?.weights.emissions).toBe(0);
    const eco = applyProfileToSession(s, 'p-eco');
    expect(eco.zoneMetric).toBe('emissions');
  });

  it('profily a aktivní profil přežijí sdílecí roundtrip', () => {
    const s = defaultState();
    s.profiles = [...s.profiles];
    s.profiles[1] = { ...s.profiles[1], name: 'Můj rychlý', overrides: { ...s.profiles[1].overrides, 'transit.fareCzk': 22 } };
    s.activeProfileId = s.profiles[1].id;
    const url = buildShareUrl(s);
    window.location.hash = new URL(url).hash;
    const restored = applyPayload(defaultState(), readShareUrl());
    window.location.hash = '';
    expect(restored.activeProfileId).toBe(s.profiles[1].id);
    const p = restored.profiles.find((x) => x.id === s.profiles[1].id)!;
    expect(p.name).toBe('Můj rychlý');
    expect(p.overrides['transit.fareCzk']).toBe(22);
  });

  it('migrace v<3 doplní weights.wait do starých zabudovaných profilů', () => {
    // Starý stav (bez páté váhy): p-fast/p-saver bez override weights.wait.
    const s = defaultState();
    const oldProfiles = s.profiles.map((p) => {
      if (p.id === 'p-fast' || p.id === 'p-saver') {
        const ov = { ...p.overrides };
        delete ov['weights.wait'];
        return { ...p, overrides: ov };
      }
      return p;
    });
    const restored = applyPayload(defaultState(), { v: 2, profiles: oldProfiles });
    const fast = restored.profiles.find((p) => p.id === 'p-fast')!;
    const saver = restored.profiles.find((p) => p.id === 'p-saver')!;
    expect(fast.overrides['weights.wait']).toBe(0.6);
    expect(saver.overrides['weights.wait']).toBe(0.1);
    // A po migraci se to promítne do sezení.
    expect(applyProfileToSession({ ...s, profiles: restored.profiles }, 'p-fast').sort?.weights.wait).toBe(0.6);
  });

  it('migrace nepřepíše uživatelem zvolenou váhu čekání (v3 payload)', () => {
    const s = defaultState();
    const profiles = s.profiles.map((p) =>
      p.id === 'p-fast' ? { ...p, overrides: { ...p.overrides, 'weights.wait': 0.05 } } : p,
    );
    const restored = applyPayload(defaultState(), { v: 3, profiles });
    expect(restored.profiles.find((p) => p.id === 'p-fast')!.overrides['weights.wait']).toBe(0.05);
  });

  it('sdílená síť: HTML v názvu linky se ořízne/uchová jako text, vehicle se whitelistuje', () => {
    const evil = {
      manualTransit: {
        stops: [{ id: 'a', name: '<b>X</b>', lat: 50.08, lng: 14.43 }, { id: 'b', name: 'Y', lat: 50.09, lng: 14.44 }],
        lines: [{ id: 'l', name: '<img src=x onerror=alert(1)>', vehicle: 'evil-mode', stopIds: ['a', 'b'] }],
        source: 'manual',
      },
    };
    const restored = applyPayload(defaultState(), evil);
    const line = restored.manualTransit!.lines[0];
    // Vehicle mimo whitelist spadne na 'bus' (nezmate metro/tram gating na mapě).
    expect(line.vehicle).toBe('bus');
    // Název zůstává jako string (XSS řeší escape při renderu) a je omezený délkou.
    expect(line.name.length).toBeLessThanOrEqual(80);
  });
});

/**
 * Regrese z verifikační vlny 30. 7. 2026: sanitizeNetwork staví NOVÝ objekt,
 * takže co v něm není vyjmenované, se při každém načtení tiše ztratí. Přesně
 * tak zmizel tarif z feedu a cena MHD spadla z 39 Kč zpátky na 30, aniž by to
 * appka komukoli řekla.
 */
describe('síť MHD přežije uložení a načtení celá', () => {
  const sit = {
    stops: [
      { id: 'S1', name: 'Můstek', lat: 50.083, lng: 14.423, platform: 'C' },
      { id: 'S2', name: 'Anděl', lat: 50.071, lng: 14.404, platform: '4' },
    ],
    lines: [
      {
        id: 'L1', name: '9', shortName: '9', vehicle: 'tram', color: '#d6293a',
        stopIds: ['S1', 'S2'], headwayMin: 8, firstDep: '05:00', lastDep: '23:00',
        speedKmh: 20, dwellMin: 0.3, costFlat: 0, emissionsPerKm: 35, comfort: 3.5,
        accessible: true, bidirectional: true,
        onRequestIdx: [1], onPhoneIdx: [0],
      },
    ],
    maxAccessKm: 1.2,
    transferMin: 3,
    fares: [
      { czk: 39, maxMin: 30 },
      { czk: 50, maxMin: 90 },
      { czk: 60, maxMin: null },
    ],
    source: 'gtfs',
  };

  it('tarif z feedu přežije načtení uloženého stavu', () => {
    const s = applyPayload(defaultState(), { gtfsTransit: sit }, { trusted: true });
    expect(s.gtfsTransit?.fares, 'tarif se nesmí ztratit').toEqual(sit.fares);
  });

  it('stanoviště a zastávky na znamení přežijí taky', () => {
    const s = applyPayload(defaultState(), { gtfsTransit: sit }, { trusted: true });
    expect(s.gtfsTransit?.stops[0].platform).toBe('C');
    expect(s.gtfsTransit?.lines[0].onRequestIdx).toEqual([1]);
    expect(s.gtfsTransit?.lines[0].shortName).toBe('9');
  });

  it('tarif přežije i roundtrip přes export a import JSON', () => {
    const s = applyPayload(defaultState(), { gtfsTransit: sit }, { trusted: true });
    const back = importJson(defaultState(), exportJson(s));
    expect(back?.gtfsTransit?.fares).toEqual(sit.fares);
  });

  it('nesmyslný tarif z cizího payloadu se zahodí', () => {
    const zly = { ...sit, fares: [{ czk: -5, maxMin: 30 }, { czk: 'moc', maxMin: null }, { czk: 39, maxMin: 30 }] };
    const s = applyPayload(defaultState(), { gtfsTransit: zly }, {});
    expect(s.gtfsTransit?.fares).toEqual([{ czk: 39, maxMin: 30 }]);
  });
});

/**
 * Regrese z verifikační vlny 30. 7. 2026: otevření CIZÍHO sdíleného odkazu
 * příjemci přepsalo vlastní programy a profily a vyplo mu nahrané jízdní řády
 * (odesílatel do URL síť nevkládá, takže posílal transitSource 'none').
 * Odkaz smí říct, CO ukázat, ne přepsat majetek příjemce.
 */
describe('cizí sdílený odkaz nesahá na to, co si uživatel nastavil sám', () => {
  const mojeSit = {
    stops: [
      { id: 'S1', name: 'Můstek', lat: 50.083, lng: 14.423 },
      { id: 'S2', name: 'Anděl', lat: 50.071, lng: 14.404 },
    ],
    lines: [
      {
        id: 'L1', name: '9', vehicle: 'tram', color: '#d6293a', stopIds: ['S1', 'S2'],
        headwayMin: 8, firstDep: '05:00', lastDep: '23:00', speedKmh: 20, dwellMin: 0.3,
        costFlat: 0, emissionsPerKm: 35, comfort: 3.5, accessible: true, bidirectional: true,
      },
    ],
    maxAccessKm: 1.2, transferMin: 3, source: 'gtfs',
  };

  /** Stav příjemce: má naimportované PID a jeden vlastní program. */
  function prijemce() {
    const s = applyPayload(defaultState(), { gtfsTransit: mojeSit, transitSource: 'gtfs' }, { trusted: true });
    return applyPayload(s, {
      customPrograms: [{ id: 'muj', name: 'Můj filtr', kind: 'filter', level: 'visual', visual: {} }],
    }, { trusted: true });
  }

  it('odkaz nevypne příjemci jízdní řády', () => {
    const me = prijemce();
    expect(me.transitSource).toBe('gtfs');
    // Takhle vypadá payload z odkazu: síť v něm není a nese transitSource 'none'.
    const po = applyPayload(me, { transitSource: 'none', origin: { lat: 50.1, lng: 14.4 } }, { share: true });
    expect(po.transitSource, 'moje MHD musí zůstat zapnutá').toBe('gtfs');
    expect(po.gtfsTransit?.stops.length).toBe(2);
    // A co odkaz opravdu nese, se použít má.
    expect(po.origin?.lat).toBeCloseTo(50.1);
  });

  it('odkaz nesmaže příjemci vlastní programy ani profily', () => {
    const me = prijemce();
    const po = applyPayload(me, { customPrograms: [], profiles: [] }, { share: true });
    expect(po.customPrograms.map((x) => x.id)).toContain('muj');
    expect(po.profiles.length).toBe(me.profiles.length);
  });

  it('import vlastní zálohy naopak stav přepsat SMÍ', () => {
    const me = prijemce();
    const po = applyPayload(me, { customPrograms: [] }, {});
    expect(po.customPrograms.length, 'import bez share přepisuje dál').toBe(0);
  });

  it('citlivá hodnota schovaná v profilu neodejde ve sdíleném odkazu', () => {
    let s = defaultState();
    s = {
      ...s,
      profiles: s.profiles.map((pr, i) =>
        i === 0 ? { ...pr, overrides: { ...pr.overrides, 'transit.golemioKey': 'TAJNY-KLIC' } } : pr,
      ),
    };
    const url = buildShareUrl(s);
    expect(url).not.toContain('TAJNY-KLIC');
    expect(exportJson(s)).not.toContain('TAJNY-KLIC');
  });

  it('barva linky z cizího payloadu se validuje (CSS injekce)', () => {
    const zla = {
      ...mojeSit,
      lines: [{ ...mojeSit.lines[0], color: "#000;background:url('https://zly.example/x.png')" }],
    };
    const s = applyPayload(defaultState(), { gtfsTransit: zla }, {});
    expect(s.gtfsTransit?.lines[0].color).not.toContain('url(');
  });
});

/**
 * Regrese z verifikační vlny 30. 7. 2026: uživatel s importem z minulého týdne
 * nedostal stanoviště, zastávky na znamení ani tarif. „Aktualizovat" poslalo
 * podmíněný požadavek, server odpověděl 304 a appka jen napsala „jízdní řády
 * jsou aktuální" - nic se nepřeparsovalo. Podle verze parseru se to pozná.
 */
describe('verze parseru u uložené sítě', () => {
  it('stará síť bez verze se načte jako verze 0 (tedy zastaralá)', () => {
    const s = applyPayload(defaultState(), {
      gtfsMeta: { sourceId: 'pid', url: '/feeds/pid.zip', etag: '"x"', lastModified: null, downloadedAt: '2026-07-20T10:00:00Z', bbox: null },
    }, { trusted: true });
    expect(s.gtfsMeta?.parserVersion).toBe(0);
  });

  it('zapsaná verze přežije uložení a načtení', () => {
    const s = applyPayload(defaultState(), {
      gtfsMeta: { sourceId: 'pid', url: '/feeds/pid.zip', etag: '"x"', lastModified: null, downloadedAt: '2026-07-30T10:00:00Z', bbox: null, parserVersion: 2 },
    }, { trusted: true });
    expect(s.gtfsMeta?.parserVersion).toBe(2);
  });

  it('nesmyslná verze z cizího payloadu spadne na 0', () => {
    const s = applyPayload(defaultState(), {
      gtfsMeta: { sourceId: null, url: null, etag: null, lastModified: null, downloadedAt: '', bbox: null, parserVersion: 'hodně' },
    }, {});
    expect(s.gtfsMeta?.parserVersion).toBe(0);
  });
});
