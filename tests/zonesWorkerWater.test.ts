// @vitest-environment jsdom
/**
 * Voda musí být načtená v KAŽDÉM vlákně, které počítá chůzi.
 *
 * `pesiKmVSiti` čte data z modulové proměnné a worker běží ve vlastní instanci
 * modulů, takže nastavení z hlavního vlákna sem nedosáhne. Když se na to
 * zapomnělo, mapa zón počítala chůzi přes Vltavu vzdušnou čarou, zatímco
 * seznam tras vedle ní vedl přes most - dvě obrazovky, dvě různé odpovědi.
 *
 * Test si worker prostě naimportuje: jeho modulový kód se tím spustí a musí
 * vodu nastavit. Běží v jsdom kvůli `self`, které worker používá.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { aktivniVoda, nastavVodu } from '../src/core/water';

beforeEach(() => nastavVodu(null));

describe('worker zón', () => {
  it('nastaví si data o vodě sám už při načtení modulu', async () => {
    expect(aktivniVoda()).toBeNull();
    await import('../src/workers/zonesWorker');
    const v = aktivniVoda();
    expect(v, 'worker zón musí po načtení mít data o vodě').not.toBeNull();
    expect(v!.hladina.length).toBeGreaterThan(10);
    expect(v!.prechody.length).toBeGreaterThanOrEqual(18);
  });
});
