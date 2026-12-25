// Abre noticias reales con el código de la app, como lo haría el APK y como lo haría la web.
import http from 'node:http'; import { readFile } from 'node:fs/promises'; import { chromium } from 'playwright-core';
const raiz = new URL('../_site/', import.meta.url).pathname;
http.createServer(async (q, r) => { const u = q.url.split('?')[0]; const f = raiz + (u === '/' ? 'index.html' : u.slice(1)); try { const b = await readFile(f); r.setHeader('content-type', { js: 'text/javascript', css: 'text/css', html: 'text/html', json: 'application/json' }[f.split('.').pop()] || 'application/octet-stream'); r.end(b); } catch { r.statusCode = 404; r.end(); } }).listen(8090);
const datos = JSON.parse(await readFile(raiz + 'data/noticias.json', 'utf8'));
const { parsearFeed } = await import('../scripts/actualizar.mjs');
const { fuentes } = JSON.parse(await readFile(new URL('../scripts/fuentes.json', import.meta.url), 'utf8'));
for (const f of fuentes.filter((f) => /New Atlas|Singularity/.test(f.nombre))) { const x = await (await fetch(f.url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RadarNoticias/1.0)' } })).text(); for (const n of parsearFeed(x, f).slice(0, 4)) datos.items.unshift({ ...n, resumen: n.texto.slice(0, 200), tituloOriginal: n.titulo, traducido: true, idiomaOriginal: 'en' }); }
datos.items = datos.items.filter((n) => /New Atlas|Singularity|Verge|Hipertextual|Live Science|Ars|Br.jula/.test(n.fuente));
await (await import('node:fs/promises')).writeFile(raiz + 'data/noticias.json', JSON.stringify(datos));
const por = {}; for (const n of datos.items) (por[n.fuente] ||= []).push(n);
const b = await chromium.launch({ channel: 'chrome', args: ['--no-sandbox'] });
async function nativo(o) {
  try {
    const r = await fetch(o.url, { method: o.method || 'GET', headers: o.headers || {}, body: o.data && typeof o.data !== 'string' ? JSON.stringify(o.data) : o.data, signal: AbortSignal.timeout(40000) });
    return { status: r.status, data: await r.text(), headers: Object.fromEntries(r.headers) };
  } catch (e) { return { error: String(e) }; }
}
const FORZAR_JINA = (process.env.SOLO || '');
for (const modo of ['apk', 'web']) {
  const ctx = await b.newContext({ viewport: { width: 393, height: 851 } });
  await ctx.route('https://api.groq.com/**', (r) => r.abort());
  const pg = await ctx.newPage();
  const pedidos = [];
  pg.on('request', (q) => { if (/jina/.test(q.url())) pedidos.push(q.method() + ' ' + (q.headers()['x-return-format'] || 'texto')); });
  if (modo === 'apk') { await pg.exposeFunction('__nativo', nativo); await pg.addInitScript(() => { window.Capacitor = { isNativePlatform: () => true, Plugins: { CapacitorHttp: { request: async (o) => { const r = await window.__nativo(o); if (r.error) throw new Error(r.error); return r; } } } }; }); }
  await pg.goto('http://127.0.0.1:8090/'); await pg.waitForTimeout(2500); await pg.click('#nav [data-vista=explorar]');
  const lista = modo === 'apk' ? Object.values(por).flatMap((l) => l.slice(0, /New|Sing/.test(l[0].fuente) ? 4 : 2)) : Object.values(por).map((l) => l[0]).slice(0, 14);
  for (const n of lista) {
    pedidos.length = 0;
    await pg.evaluate((id) => document.querySelector(`#resultados .fila[data-id="${id}"] a`).click(), n.id);
    const t0 = Date.now();
    await pg.waitForFunction(() => document.querySelector('#lecCuerpo .lec-p') || document.querySelector('.lec-aviso .detalle, .lec-aviso [data-lector=forzar]'), null, { timeout: 100000 }).catch(() => {});
    await pg.waitForTimeout(700);
    const r = await pg.evaluate(async (id) => {
      const art = await new Promise((ok) => { const q = indexedDB.open('radar'); q.onsuccess = () => { const g = q.result.transaction('articulos').objectStore('articulos').get(id); g.onsuccess = () => { q.result.close(); ok(g.result); }; }; });
      return { via: art?.via, palabras: art?.palabras, autor: art?.autor, intentos: art?.intentos, error: document.querySelector('.detalle')?.textContent, bl: (art?.bloques || []).map((x) => x.t === 'img' ? 'IMG ' + x.src.slice(0, 110) : `${x.t}${x.x.length} ${x.x.split(' ').slice(0, 8).join(' ')}`) };
    }, n.id);
    console.log(`\n### ${modo} | ${n.fuente} | ${r.via || 'SIN TEXTO'} | ${r.palabras || 0} palabras | ${r.bl.filter((x) => x.startsWith('IMG')).length} img | ${((Date.now() - t0) / 1000).toFixed(1)} s | ${r.autor || ''} | ${r.error || ''} | ${r.intentos || ''} | ${pedidos.join(',')}\n${n.url}`);
    const corto = r.bl.length > 44 ? [...r.bl.slice(0, 24), `… (${r.bl.length - 38} más)`, ...r.bl.slice(-14)] : r.bl;
    console.log(corto.map((x) => '   ' + x).join('\n'));
    await pg.click('[data-lector=cerrar]'); await pg.waitForTimeout(modo === 'web' ? 2500 : 300);
  }
  await ctx.close();
}
await b.close(); process.exit(0);
