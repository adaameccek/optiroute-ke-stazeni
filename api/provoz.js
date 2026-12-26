/**
 * Mimořádnosti a výluky PID z veřejných RSS kanálů pid.cz, přeložené do JSON.
 * Prohlížeč je z cizí adresy číst nesmí (CORS), proto jdou přes tuhle funkci.
 * CDN odpověď krátce drží, takže pid.cz nedostane dotaz za každého člověka.
 */
export const config = { runtime: 'edge' };

const FEEDS = [
  ['incident', 'https://pid.cz/feed/rss-mimoradnosti/'],
  ['planned', 'https://pid.cz/feed/rss-vyluky/'],
];

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '-' };

export function decode(text) {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code) => {
      if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole;
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    })
    // V názvech z PID bývá zdvojená čárka („Vrchlabí,, aut. st.“).
    .replace(/,{2,}/g, ',')
    .replace(/\s+/g, ' ')
    .trim();
}

const tag = (block, name) => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(block);
  return m ? decode(m[1]) : '';
};

export function parseFeed(xml, kind) {
  const out = [];
  for (const [, item] of xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>|<item>([\s\S]*?)<\/item>/g)) {
    const block = item ?? '';
    if (!block) continue;
    const title = tag(block, 'title');
    const lines = [...block.matchAll(/<line>([^<]+)<\/line>/g)].map((m) => decode(m[1]));
    const url = tag(block, 'link');
    if (!title || !lines.length) continue;
    out.push({
      id: tag(block, 'guid') || url,
      kind,
      title,
      // Odkaz z cizích dat pustíme jen na pid.cz.
      url: url.startsWith('https://pid.cz/') ? url : 'https://pid.cz/',
      from: Number(tag(block, 'dateFrom')) || 0,
      to: Number(tag(block, 'dateTo')) || null,
      lines,
    });
  }
  return out;
}

async function load([kind, url]) {
  const res = await fetch(url, { headers: { 'User-Agent': 'OptiRoute/2 (+https://github.com/adaameccek/optiroute-ke-stazeni)' } });
  if (!res.ok) throw new Error(String(res.status));
  return parseFeed(await res.text(), kind);
}

export default async function handler() {
  const results = await Promise.allSettled(FEEDS.map(load));
  const ok = results.every((r) => r.status === 'fulfilled');
  const items = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  return new Response(JSON.stringify({ ok, items }), {
    headers: {
      'content-type': 'application/json',
      'cache-control': ok ? 'public, s-maxage=90, stale-while-revalidate=300' : 'no-store',
    },
  });
}
