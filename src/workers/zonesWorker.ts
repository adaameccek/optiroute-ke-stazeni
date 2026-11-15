/**
 * Web worker pro zóny výhodnosti - výpočet mřížky nad reálnou sítí MHD
 * (tisíce buněk × tisíce zastávek) běží mimo hlavní vlákno, UI se neseká.
 */
/// <reference lib="webworker" />
import { computeZoneGrid, type ZoneParams } from '../core/zones';
import { nastavVodu, water } from '../core/water';
import syrovaVoda from '../data/water.json';

export interface ZonesWorkerRequest {
  seq: number;
  params: ZoneParams;
}

/**
 * Data o vodě si worker musí opatřit SÁM.
 *
 * `pesiKmVSiti` je čte z modulové proměnné a worker běží ve vlastní instanci
 * modulů - to, že je nastavilo hlavní vlákno (`transitData.ts`), sem nedosáhne.
 * Bez tohohle počítala mapa zón chůzi přes Vltavu jako vzdušnou čáru, zatímco
 * seznam tras vedle ní přes most, a obě obrazovky si zase odporovaly.
 *
 * Import je schválně statický, ne líný: workery se sestavují jako IIFE, kde
 * dynamický import rozbije build. Data se tak zdvojí (hlavní vlákno je má
 * v samostatném chunku), ale 82 kB v chunku, který se stahuje jedině při
 * otevření zón, je levnější než měnit formát workerů kvůli starým prohlížečům.
 */
nastavVodu(water(syrovaVoda as never));

self.onmessage = (e: MessageEvent<ZonesWorkerRequest>) => {
  const { seq, params } = e.data;
  try {
    const grid = computeZoneGrid(params);
    self.postMessage({ seq, ok: true, grid });
  } catch (err) {
    self.postMessage({ seq, ok: false, error: err instanceof Error ? err.message : 'výpočet zón selhal' });
  }
};
