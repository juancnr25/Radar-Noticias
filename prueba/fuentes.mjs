import { readFile } from 'node:fs/promises'; import { parsearFeed } from '../scripts/actualizar.mjs';
for (const [nombre, url] of [['SciTechDaily','https://scitechdaily.com/feed/'],['Singularity Hub','https://singularityhub.com/feed/'],['New Atlas','https://newatlas.com/index.rss'],['Popular Science','https://www.popsci.com/feed/'],['Science News','https://www.sciencenews.org/feed'],['Universe Today','https://www.universetoday.com/feed'],['The Debrief','https://thedebrief.org/feed/'],['Knowable','https://knowablemagazine.org/rss'],['SINC','https://www.agenciasinc.es/rss/noticias'],['ESA','https://www.esa.int/rssfeed/Our_Activities/Space_Science']]) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RadarNoticias/1.0; +https://github.com)' }, signal: AbortSignal.timeout(20000) }); const x = await r.text();
    const l = parsearFeed(x, { nombre, categoria: 'hallazgos', idioma: 'en', max: 8, dias: 6 });
    let info = ''; if (l[0]) { const h = await (await fetch(l[0].url, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36' }, signal: AbortSignal.timeout(20000) })).text(); info = `html ${h.length} muro ${/"isAccessibleForFree"\s*:\s*"?false/i.test(h)} palabrasP ${[...h.matchAll(/<p[\s>][\s\S]*?<\/p>/g)].join(' ').replace(/<[^>]+>/g, ' ').split(/\s+/).length}`; }
    console.log('CAND', nombre, r.status, l.length, l[0]?.fecha, !!l[0]?.imagen, info, l[0]?.titulo?.slice(0, 80));
  } catch (e) { console.log('CAND', nombre, 'ERROR', String(e).slice(0, 100)); }
}
