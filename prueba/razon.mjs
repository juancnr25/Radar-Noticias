import { readFile } from 'node:fs/promises'; import { chromium } from 'playwright-core'; import http from 'node:http';
const raiz = new URL('../_site/', import.meta.url).pathname;
http.createServer(async (q, r) => { const u = q.url.split('?')[0]; const f = raiz + (u === '/' ? 'index.html' : u.slice(1)); try { const b = await readFile(f); r.setHeader('content-type', { js: 'text/javascript', css: 'text/css', html: 'text/html', json: 'application/json' }[f.split('.').pop()] || 'application/octet-stream'); r.end(b); } catch { r.statusCode = 404; r.end(); } }).listen(8090);
const datos = JSON.parse(await readFile(raiz + 'data/noticias.json', 'utf8')); const por = {}; for (const n of datos.items) (por[n.fuente] ||= []).push(n);
const b = await chromium.launch({ channel: 'chrome', args: ['--no-sandbox'] }); const pg = await (await b.newContext()).newPage(); const paginas = {};
await pg.route('https://api.groq.com/**', (r) => r.abort());
await pg.exposeFunction('__nativo', async (o) => { try { const r = await fetch(o.url, { headers: o.headers, signal: AbortSignal.timeout(30000) }); const t = await r.text(); paginas[o.url] = t; paginas['s' + o.url] = r.status; return { status: r.status, data: t, headers: {} }; } catch (e) { paginas['s' + o.url] = String(e).slice(0, 60); return { error: String(e) }; } });
await pg.addInitScript(() => { window.Capacitor = { isNativePlatform: () => true, Plugins: { CapacitorHttp: { request: async (o) => { const r = await window.__nativo(o); if (r.error) throw new Error(r.error); return r; } } } }; });
await pg.goto('http://127.0.0.1:8090/'); await pg.waitForTimeout(2000); await pg.click('#nav [data-vista=explorar]');
for (const n of Object.values(por).filter((l) => /NASA|Br.jula|Smith|Space|Verge|Muy|Conver/.test(l[0].fuente)).flatMap((l) => l.slice(0, 5))) {
  await pg.evaluate((id) => document.querySelector(`#resultados .fila[data-id="${id}"] a`).click(), n.id);
  await pg.waitForFunction(() => document.querySelector('#lecCuerpo .lec-p') || document.querySelector('.lec-aviso .detalle'), null, { timeout: 60000 }).catch(() => {});
  const r = await pg.evaluate(async ([id, h]) => {
    const art = await new Promise((ok) => { const q = indexedDB.open('radar'); q.onsuccess = () => { const g = q.result.transaction('articulos').objectStore('articulos').get(id); g.onsuccess = () => { q.result.close(); ok(g.result); }; }; });
    const w = (s) => s.split(/\s+/).filter(Boolean).length; const doc = new DOMParser().parseFromString(h || '', 'text/html'); const a = h ? new Readability(doc).parse() : null;
    const tengo = new Set((art?.bloques || []).map((x) => (x.x || '').slice(0, 40))); const d = new DOMParser().parseFromString(a?.content || '', 'text/html');
    const falta = [...d.querySelectorAll('p, li, h2, h3, blockquote')].map((e) => e.tagName + ' ' + e.textContent.replace(/\s+/g, ' ').trim()).filter((t) => t.length > 45 && !tengo.has(t.replace(/^\w+ /, '').slice(0, 40))).map((t) => t.slice(0, 95));
    return { tiene: art?.palabras || 0, crudo: w(a?.textContent || ''), parcial: art?.parcial, falta: falta.slice(0, 7), n: falta.length };
  }, [n.id, paginas[n.url]]);
  await pg.waitForTimeout(400); console.log(`RAZON ${(r.tiene / Math.max(1, r.crudo)).toFixed(2)} ${n.fuente} ${r.tiene}/${r.crudo} parcial=${r.parcial} faltan=${r.n} ${n.url.slice(0, 100)}`);
  if (!r.tiene) console.log('RAZON      ! estado', paginas['s' + n.url], (paginas[n.url] || '').length, await pg.evaluate(() => (document.querySelector('.detalle') || {}).textContent), JSON.stringify((paginas[n.url] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 120)));
  if (r.tiene / Math.max(1, r.crudo) < 0.85) r.falta.forEach((f) => console.log('RAZON      - ' + f));
}
await b.close(); process.exit(0);
