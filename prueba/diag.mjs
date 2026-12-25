import { readFile } from 'node:fs/promises'; import { chromium } from 'playwright-core';
const d = JSON.parse(await readFile(new URL('../_site/data/noticias.json', import.meta.url), 'utf8'));
const UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const b = await chromium.launch({ channel: 'chrome', args: ['--no-sandbox'] }); const pg = await b.newPage();
await pg.goto('about:blank'); await pg.addScriptTag({ path: new URL('../icons/lib/Readability.js', import.meta.url).pathname });
const l = d.items.filter((n) => n.fuente === 'Live Science').concat(d.items.filter((n) => ['Space.com', 'The Verge', 'National Geographic', 'MIT Technology Review', 'Ars Technica'].includes(n.fuente)).slice(0, 14));
for (const n of l) {
  const r = await fetch(n.url, { headers: { 'User-Agent': UA, Accept: 'text/html' } }).catch((e) => ({ status: String(e), text: async () => '' })); const h = await r.text();
  const x = await pg.evaluate((h) => {
    const doc = new DOMParser().parseFromString(h, 'text/html'); const w = (s) => s.split(/\s+/).filter(Boolean).length;
    const ps = [...doc.querySelectorAll('p')]; const cont = {}; ps.forEach((p) => { const c = p.parentElement; const k = c.tagName + '#' + c.id + '.' + String(c.className).slice(0, 60); cont[k] = (cont[k] || 0) + w(p.textContent); });
    const art = new Readability(doc.cloneNode(true)).parse();
    return { p: ps.length, pal: w(ps.map((p) => p.textContent).join(' ')), read: w(art?.textContent || ''), cont: Object.entries(cont).sort((a, b) => b[1] - a[1]).slice(0, 4), libre: [...new Set((h.match(/isAccessibleForFree"?\s*:\s*"?\w+/gi) || []))], muro: [...new Set((h.match(/class="[^"]*(?:paywall|kiosq|locked|premium|gated|registration-wall)[^"]*"/gi) || []))].slice(0, 5) };
  }, h);
  console.log('DIAG', n.fuente, r.status, h.length, JSON.stringify(x), n.url);
}
await b.close();
