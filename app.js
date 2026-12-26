/* Radar 2.0 · noticias de ciencia, tecnología e historia (JavaScript puro, funciona sin conexión)
   Partes: repositorio, estado, datos, texto completo y traducción, radar, vistas, lector, voz, ajustes, eventos. */
(() => {
  'use strict';

  const CONFIG = window.RADAR_CONFIG || {};
  const DATA_URL = CONFIG.dataUrl || 'data/noticias.json';
  const NATIVO = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const PLUGINS = () => (NATIVO && window.Capacitor.Plugins) || {};
  const CATEGORIAS = { tecnologia: 'Tecnología', hallazgos: 'Hallazgos', ciencia: 'Ciencia', historia: 'Historia' };
  const ORDEN_CAT = Object.keys(CATEGORIAS);
  const REFRESCO_AUTO_MS = 30 * 60 * 1000;
  const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
  const MODELOS = [
    ['openai/gpt-oss-120b', 'GPT-OSS 120B (mejor calidad)'],
    ['openai/gpt-oss-20b', 'GPT-OSS 20B (más rápido)'],
    ['qwen/qwen3-32b', 'Qwen3 32B'],
  ];
  const MAX_ARTICULOS = 150;
  const MAX_HISTORIAL = 400;
  const TIPOS_TEXTO = new Set(['p', 'h', 'li', 'q', 'cap']);

  // ================= REPOSITORIO (IndexedDB) =================
  const Repo = (() => {
    let dbp;
    const abrir = () => dbp || (dbp = new Promise((ok, mal) => {
      const r = indexedDB.open('radar', 3);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        for (const s of ['guardados', 'articulos', 'historial']) {
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
        }
      };
      r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(r.result); };
      r.onerror = () => mal(r.error);
    }));
    const tx = async (store, modo, fn) => {
      const db = await abrir();
      return new Promise((ok, mal) => {
        const t = db.transaction(store, modo);
        const req = fn(t.objectStore(store));
        t.oncomplete = () => ok(req && req.result);
        t.onerror = () => mal(t.error);
      });
    };
    return {
      get: (k) => tx('kv', 'readonly', (s) => s.get(k)).catch(() => undefined),
      set: (k, v) => tx('kv', 'readwrite', (s) => s.put(v, k)).catch(() => {}),
      guardados: () => tx('guardados', 'readonly', (s) => s.getAll()).catch(() => []),
      guardar: (n) => tx('guardados', 'readwrite', (s) => s.put(n)),
      quitar: (id) => tx('guardados', 'readwrite', (s) => s.delete(id)),
      articulo: (id) => tx('articulos', 'readonly', (s) => s.get(id)).catch(() => undefined),
      guardarArticulo: (a) => tx('articulos', 'readwrite', (s) => s.put({ ...a, usado: Date.now() })).then(() => { estado.descargados.add(a.id); }).catch(() => {}),
      articulos: () => tx('articulos', 'readonly', (s) => s.getAll()).catch(() => []),
      idsArticulos: () => tx('articulos', 'readonly', (s) => s.getAllKeys()).catch(() => []),
      borrarArticulo: (id) => tx('articulos', 'readwrite', (s) => s.delete(id)).then(() => { estado.descargados.delete(id); }).catch(() => {}),
      historial: () => tx('historial', 'readonly', (s) => s.getAll()).catch(() => []),
      anotar: (h) => tx('historial', 'readwrite', (s) => s.put(h)).catch(() => {}),
      olvidar: (id) => tx('historial', 'readwrite', (s) => s.delete(id)).catch(() => {}),
      vaciarHistorial: () => tx('historial', 'readwrite', (s) => s.clear()).catch(() => {}),
    };
  })();

  // ================= ESTADO =================
  const estado = {
    datos: null,
    desdeCache: false,
    vista: 'hoy',
    guardados: new Map(),
    historial: new Map(),   // id -> { ...nota, leidoEn, abierta, bloque, avance }
    descargados: new Set(), // ids con texto completo en el dispositivo
    lecturaFuentes: {},
    ajustes: {
      vibrar: true, escala: 1, letra: 'serif', tema: 'noche', velocidad: 1,
      groqKey: '', modelo: 'openai/gpt-oss-120b', autoTraducir: true, proxy: '', ocultas: [],
    },
    filtro: { cat: '', q: '', sinLeer: false, fuente: '' },
    tabGuardados: 'guardadas',
    ultimaVisita: 0,
    ultimaDescarga: 0,
    cargando: false,
    cola: [],               // ids de la lista desde la que abriste el lector
    paquete: null,          // descarga para leer sin conexión en curso
  };
  const lector = { nota: null, art: null, modo: 'es', estado: '', error: null, puntos: false };
  const enCurso = new Map(); // id -> promesa de carga o traducción

  // ================= UTILIDADES =================
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const urlSegura = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
  const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
  const plano = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const ancho = window.matchMedia('(min-width: 1000px)');
  const calma = window.matchMedia('(prefers-reduced-motion: reduce)');
  const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

  function haceCuanto(iso) {
    const t = Date.parse(iso);
    if (!t) return '';
    const min = Math.round((Date.now() - t) / 60000);
    if (min < 1) return 'ahora';
    if (min < 60) return `hace ${min} min`;
    const h = Math.round(min / 60);
    if (h < 24) return `hace ${h} h`;
    const d = Math.round(h / 24);
    if (d === 1) return 'ayer';
    if (d < 7) return `hace ${d} días`;
    return new Date(t).toLocaleDateString('es-PE', { day: 'numeric', month: 'short' });
  }
  const horaCorta = (iso) => new Date(iso).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false });
  const mayus = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  function fechaLarga(ymd) {
    const [y, m, d] = (ymd || '').split('-').map(Number);
    if (!y) return '';
    return new Date(y, m - 1, d).toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long' });
  }
  function nombreDia(iso) {
    const f = new Date(iso); f.setHours(0, 0, 0, 0);
    const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
    const dif = Math.round((hoy - f) / 86400e3);
    if (dif <= 0) return 'Hoy';
    if (dif === 1) return 'Ayer';
    return mayus(f.toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: dif > 6 ? 'long' : undefined }));
  }

  function tic(ms = 8) {
    if (estado.ajustes.vibrar && navigator.vibrate) { try { navigator.vibrate(ms); } catch {} }
  }

  let toastT;
  function toast(msg, accion, etiqueta) {
    const el = $('#toast');
    el.innerHTML = `<span>${esc(msg)}</span>${accion ? `<button>${esc(etiqueta || 'Actualizar')}</button>` : ''}`;
    if (accion) $('button', el).onclick = () => { el.classList.remove('visible'); accion(); };
    el.classList.add('visible');
    clearTimeout(toastT);
    toastT = setTimeout(() => el.classList.remove('visible'), accion ? 6000 : 2800);
  }

  const I = {
    refrescar: '<path d="M20 12a8 8 0 1 1-2.3-5.7M20 3.8v4.7h-4.7"/>',
    atras: '<path d="m15 5-7 7 7 7"/>',
    compartir: '<path d="M12 3.5V15M7.5 8 12 3.5 16.5 8M5 13.5V20h14v-6.5"/>',
    guardar: '<path d="M6.5 3.5h11v17L12 16.6l-5.5 3.9z"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" class="lleno"/>',
    pausa: '<path d="M8 5.5v13M16 5.5v13" stroke-width="3"/>',
    cerrar: '<path d="m6 6 12 12M18 6 6 18"/>',
    antes: '<path d="M7 6v12M18 6l-8 6 8 6z"/>',
    despues: '<path d="M17 6v12M6 6l8 6-8 6z"/>',
    escuchar: '<path d="M4 14.5V12a8 8 0 0 1 16 0v2.5"/><rect x="3.5" y="13.5" width="4" height="6" rx="1.5"/><rect x="16.5" y="13.5" width="4" height="6" rx="1.5"/>',
    puntos: '<path d="M9.5 6.5H20M9.5 12H20M9.5 17.5H20"/><circle cx="5" cy="6.5" r="1.2" class="lleno"/><circle cx="5" cy="12" r="1.2" class="lleno"/><circle cx="5" cy="17.5" r="1.2" class="lleno"/>',
    bajar: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/>',
    listo: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    fuera: '<path d="M10 5H5v14h14v-5M14 4.5h5.5V10M19 5l-8.5 8.5"/>',
    buscar: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
    ojo: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.6"/>',
    filtro: '<path d="M4 6.5h16M7 12h10M10 17.5h4"/>',
  };
  const icono = (k, clase = '') => `<svg viewBox="0 0 24 24" aria-hidden="true"${clase ? ` class="${clase}"` : ''}>${I[k]}</svg>`;

  const visibles = () => {
    const ocultas = estado.ajustes.ocultas || [];
    const items = estado.datos?.items || [];
    return ocultas.length ? items.filter((n) => !ocultas.includes(n.fuente)) : items;
  };
  const buscarNota = (id) => (estado.datos?.items || []).find((n) => n.id === id) || estado.guardados.get(id) || estado.historial.get(id);
  const esIngles = (n) => n && (n.idiomaOriginal === 'en' || n.traducido);
  const leida = (id) => estado.historial.has(id);
  const esNueva = (n) => !!estado.ultimaVisita && Date.parse(n.fecha) > estado.ultimaVisita && !leida(n.id);

  // ================= DATOS =================
  async function descargar({ silencioso = false } = {}) {
    if (estado.cargando) return;
    estado.cargando = true;
    marcarCarga(true);
    try {
      const sep = DATA_URL.includes('?') ? '&' : '?';
      const r = await fetch(`${DATA_URL}${sep}t=${Date.now()}`, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const datos = await r.json(), deCache = r.headers.get('X-Radar-Cache') === '1';
      if (!datos || !Array.isArray(datos.items)) throw new Error('Formato inválido');
      const antes = estado.datos;
      const previos = new Set((antes?.items || []).map((n) => n.id));
      estado.datos = datos;
      estado.desdeCache = deCache;
      if (!deCache) estado.ultimaDescarga = Date.now();
      await Repo.set('datos', datos);
      if (!antes || antes.generado !== datos.generado || estado.vista === 'hoy') render({ conservar: true });
      if (!silencioso) {
        const nuevas = datos.items.filter((n) => !previos.has(n.id)).length;
        toast(deCache ? 'Sin conexión. Sigues con las noticias guardadas.' : antes && !nuevas ? 'Ya tienes lo más reciente' : `${plural(antes ? nuevas : datos.items.length, 'noticia nueva', 'noticias nuevas')}`);
      }
    } catch (e) {
      estado.desdeCache = !!estado.datos;
      render({ conservar: true });
      if (!silencioso) toast(estado.datos ? 'Sin conexión. Sigues con las noticias guardadas.' : 'No se pudieron cargar las noticias');
    } finally {
      estado.cargando = false;
      marcarCarga(false);
    }
  }

  function marcarCarga(si) {
    $$('[data-accion="refrescar"]').forEach((b) => b.classList.toggle('girando', si));
    if (Alcance.vivo) Alcance.barrer(si);
  }

  // ================= TEXTO COMPLETO =================
  // ---------- red: nativa en el APK, fetch normal en la web ----------
  const UA_MOVIL = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
  const httpNativo = () => (NATIVO && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorHttp) || null;

  // Devuelve { ok, status, texto, header(nombre) } con la misma forma en APK y web.
  async function pedir(url, { method = 'GET', headers = {}, body = null, timeout = 25000 } = {}) {
    const H = httpNativo();
    if (H) {
      const r = await H.request({ url, method, headers, data: body ?? undefined, responseType: 'text', connectTimeout: timeout, readTimeout: timeout });
      const datos = r.data;
      const texto = typeof datos === 'string' ? datos : JSON.stringify(datos ?? '');
      const hs = {};
      for (const [k, v] of Object.entries(r.headers || {})) hs[k.toLowerCase()] = v;
      return { ok: r.status >= 200 && r.status < 300, status: r.status, texto, header: (n) => hs[n.toLowerCase()] };
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    try {
      const r = await fetch(url, { method, headers, body: body == null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)), signal: ctrl.signal, credentials: 'omit' });
      return { ok: r.ok, status: r.status, texto: await r.text(), header: (n) => r.headers.get(n) };
    } finally { clearTimeout(t); }
  }

  const errorDe = (mensaje, tipo, detalle) => Object.assign(new Error(mensaje), { tipo, detalle });

  // Ruta 1: descargar el HTML de la página (APK nativo o proxy propio)
  async function viaHtml(url, nota) {
    const proxy = (estado.ajustes.proxy || '').trim();
    const destino = !NATIVO && proxy ? proxy + (proxy.includes('?') ? '&' : '?') + 'url=' + encodeURIComponent(url) : url;
    const headers = NATIVO ? { 'User-Agent': UA_MOVIL, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'es-PE,es;q=0.9,en;q=0.8' } : {};
    const r = await pedir(destino, { headers });
    if (!r.ok) throw errorDe(`El sitio respondió ${r.status}.`, [401, 403, 429, 503].includes(r.status) || ES_BLOQUEO.test(r.texto.slice(0, 4000)) ? 'bloqueo' : 'http', `html ${r.status}`);
    if (ES_BLOQUEO.test(r.texto.slice(0, 4000)) && r.texto.length < 40000) throw errorDe('El sitio pidió verificación humana.', 'bloqueo', 'html verificación');
    return extraer(r.texto, url, nota);
  }

  // Ruta 2: lector externo Jina. Primero la página en HTML, que se limpia igual que la descarga
  // directa; si no la entrega, su versión en texto.
  let jinaHtml = true, sinHtml = 0;
  async function viaJina(url, nota, fallos) {
    const revisar = (r) => {
      if (r.status === 403 && /AbuseAlleviation|blocked until/i.test(r.texto)) throw errorDe('El lector externo tiene este sitio en pausa por exceso de uso. Prueba en un rato.', 'pausa', 'jina en pausa');
      if (!r.ok) throw errorDe(`El lector externo respondió ${r.status}.`, r.status === 429 ? 'http' : 'bloqueo', `jina ${r.status} ${(/"(?:readableMessage|message)"\s*:\s*"([^"]{0,110})/.exec(r.texto) || [, r.texto.slice(0, 80)])[1]}`.replace(/\s+/g, ' '));
      if (r.texto.length < 6000 && ES_BLOQUEO.test(r.texto)) throw errorDe('El sitio pidió verificación humana.', 'bloqueo', 'jina verificación');
      return r.texto;
    };
    if (jinaHtml) {
      try {
        const t = revisar(await pedir('https://r.jina.ai/' + url, { headers: { Accept: 'text/plain', 'X-Return-Format': 'html' }, timeout: 40000 }));
        if (/<(p|article|main)[\s>]/i.test(t)) return (sinHtml = 0, extraer(t, url, nota, 'lector-html'));
      } catch (e) {
        fallos.push(`lector-html: ${e.detalle || e.message}`);
        if (/verificación|en pausa/.test(e.detalle || '')) throw e;
        if (!e.tipo && ++sinHtml >= 3) jinaHtml = false; // el navegador no permite la cabecera
      }
    }
    return desdeMarkdown(revisar(await pedir('https://r.jina.ai/' + url, { headers: { Accept: 'text/plain' }, timeout: 40000 })), url, nota);
  }

  async function obtenerArticulo(nota, alAvanzar = () => {}) {
    const url = nota.url, fallos = [], tipos = [];
    const usarHtml = NATIVO || (estado.ajustes.proxy || '').trim();
    let mejor = null;
    if (usarHtml) {
      alAvanzar('Descargando');
      try { mejor = await viaHtml(url, nota); } catch (e) { fallos.push(e.detalle || e.message); tipos.push(e.tipo); }
    }
    // El lector externo entra si no hubo texto o quedó corto. Gana solo si trae bastante más.
    if (!mejor || (mejor.palabras < 160 && !mejor.parcial)) {
      alAvanzar('Descargando');
      try {
        const j = await viaJina(url, nota, fallos);
        if (!mejor || j.palabras > mejor.palabras * 1.5) mejor = j;
      } catch (e) { fallos.push(e.detalle || e.message); tipos.push(e.tipo); }
    }
    if (!mejor) {
      const bloqueo = tipos.includes('bloqueo');
      if (tipos.includes('pausa') && !bloqueo) throw errorDe('El servicio que descarga los artículos en la versión web tiene este sitio en pausa. Prueba en un rato o ábrelo en el navegador.', 'pausa', fallos.join(', '));
      throw errorDe(bloqueo ? 'Este sitio bloquea la lectura automática de sus artículos.' : 'No pude descargar el artículo. Revisa tu conexión.',
        bloqueo ? 'bloqueo' : 'red', fallos.join(', '));
    }
    mejor.intentos = fallos.join(', ');
    return mejor;
  }

  const ES_BLOQUEO = /just a moment|verify(ing)? (that )?you are (a )?human|attention required|access denied|enable javascript and cookies|cf-chl|captcha|are you a robot/i;

  // Enlace para leer la página traducida en el navegador (Google Translate)
  function urlTraducida(url) {
    try {
      const u = new URL(url);
      const host = u.hostname.replace(/-/g, '--').replace(/\./g, '-');
      const q = new URLSearchParams(u.search);
      q.set('_x_tr_sl', 'en'); q.set('_x_tr_tl', 'es'); q.set('_x_tr_hl', 'es'); q.set('_x_tr_pto', 'wapp');
      return `https://${host}.translate.goog${u.pathname}?${q}`;
    } catch { return url; }
  }

  // Aprende qué fuentes bloquean el texto completo para no hacerte esperar
  async function registrarResultado(fuente, ok) {
    const mapa = (await Repo.get('lecturaFuentes')) || {};
    const r = mapa[fuente] || { ok: 0, fallo: 0 };
    if (ok) { r.ok++; r.fallo = 0; } else r.fallo++;
    mapa[fuente] = r;
    estado.lecturaFuentes = mapa;
    Repo.set('lecturaFuentes', mapa);
  }
  const fuenteBloqueada = (fuente) => { const r = estado.lecturaFuentes?.[fuente]; return !!r && r.fallo >= 2 && r.ok === 0; };

  // ================= LIMPIEZA: solo el artículo =================
  // Las páginas traen menús, inicio de sesión, boletines, ofertas y notas relacionadas.
  // Los bloques llegan con pistas (nivel de título, proporción de enlaces, imagen enlazada)
  // y de aquí salen solo los del artículo.
  const VERSION_TEXTO = 3; // los artículos guardados con otra versión se vuelven a descargar
  const CUENTA = /(enter (the|your|a new)|validate your|update your (mobile|email)|we have sent a code|publicly viewable|display name|your new password|six-digit)/i;
  const FIN_DURO = /^(from your site articles|related articles around the web|national aeronautics and space administration|story source|cite this page|explore more|references?|referencias|fuentes|bibliograf[ií]a|fuentes consultadas|about the authors?|sobre (el autor|la autora)|comments?( \(\d+\))?|comentarios|los mejores comentarios|join the (conversation|discussion)|view comments|topics|tags|temas( de inter[eé]s)?|latest (articles|news|stories)|most (popular|read)|lo m[aá]s (le[ií]do|visto)|trending( now| topics)?|more stories|m[aá]s noticias|otras webs|s[ií]guenos|follow us|en xataka hablamos)\b.{0,40}$/i;
  const FIN_SUAVE = /^(related( stories| articles| topics| terms| content| reading| coverage)?|you may (also )?like|you might (also )?like|recommended|read (more|next|also)|more (from|on|like|about)|keep reading|see also|what to read next|editor'?s (picks?|choice)|sign up|subscribe|newsletters?|get (the|our)|stay (up|on)|join (our|us)|today'?s best|best deals?|shop|te (puede|podr[ií]a) interesar|tambi[eé]n te|relacionad[ao]s?|art[ií]culos? relacionad|m[aá]s (en|sobre|de)|lee tambi[eé]n|suscr[ií]bete|bolet[ií]n|recomendad|no te pierdas|ofertas?|en (espinof|xataka|genbeta|applesfera|trendencias|directo al paladar|muy interesante)\b)/i;
  const BASURA = new RegExp([
    'affiliate commission', 'purchase through links', 'comisi[oó]n por (estos|las compras|cada)', 'enlaces? de afiliad', 'precio (podr[ií]a|puede) variar',
    'submitting your information', 'terms (&|and) conditions', 'contact me with (news|offers)', 'receive email from us', 'confirm your public display name', 'already have an account',
    'to your inbox', 'a tu (correo|bandeja|email)', 'sign up for (the|our)', 'sign (in|out|up)$', '^(sign|log) (in|out|up)\\b', '^my account', '^mi cuenta', '^start browsing', '^welcome\\b.{0,60}$',
    'ad-?free', 'sin anuncios', 'premium access', 'acceso premium', 'exclusive (features|interviews|content)', '^(discover|get|try|join) (pro|plus|premium)\\b', '^choose your .{0,40}experience', '^unlock ',
    '^(subscribe|suscr[ií]bete|suscribirse)\\b', '^(advertisement|publicidad|anuncio|patrocinado|sponsored)', '^skip (to|past)', '^ir al contenido', 'enable javascript', 'cookies? (policy|settings)|pol[ií]tica de (cookies|privacidad)|privacy policy',
    'all rights reserved', 'todos los derechos reservados', '^follow .{2,60} on (x|twitter|facebook|google|bluesky|instagram|tiktok|linkedin|flipboard)', 'preferred source on google', 'google discover', 's[ií]guenos en',
    '^(share|compartir)( this)?( article)?\\b.{0,40}$', '^copy link', '^enlace copiado', '^(facebook|twitter|x|whatsapp|reddit|pinterest|flipboard|linkedin|e-?mail)( |,|$)', '^social links navigation', '^(date|source|summary|fecha|creado|published|updated|publicado por|actualizado)\\s*:?\\s.{0,140}$', '^date: ?.{4,40}source:', '^(date|source|summary):', '^full story$', 'there was a problem', 'refresh the page', 'keep me informed', '^\\[x?\\]', "^i'm in\\b", 'this page will close', '^help us improve', 'follow topics and authors', '^disfruta de las mejores historias', '^una versi[oó]n de este art[ií]culo', '^join the .{2,30} family', 'best way to follow',
    '^(view|see|check|ver) (deal|price|at|in|en|oferta|precio)', '^(buy|shop|comprar|save|ahorra)\\b.{0,80}$', '(\\$|€|£) ?\\d[\\d.,]* (at|from|en|on) (amazon|walmart|best buy|target|ebay|newegg|b&h|mediamarkt|pccomponentes|aliexpress)', '\\b(was|antes|rrp|pvp)\\b:? ?(\\$|€|£)?\\d', '^(cargando|loading)\\.*$', '^(see|ver|leer) (more|m[aá]s|\\d+ comentarios)',
  ].join('|'), 'i');
  const FIRMA = /^(?!(?:The|This|That|A|An|El|La|Los|Las|Un|Una|Este|Esta|In|On|For|One)\s)(\p{Lu}[\p{L}'’.-]+ ){2,4}(is|was|has been|served as|es|ha sido|fue) (an? |the |un |una |also )?([\p{L}'’.,-]+ ){0,7}(writer|editor|reporter|journalist|contributor|correspondent|columnist|historian|author|periodista|redactora?|divulgadora?|colaboradora?|autora?)\b/u;
  const IMG_MALA = /logo|avatar|gravatar|author|headshot|profile|icon|sprite|badge|banner|promo|newsletter|subscri|suscri|magazine-?cover|affiliate|sponsor|advert|\/ads?\/|deal|offer|oferta|coupon|cup[oó]n|pixel|tracking|1x1|spacer|placeholder|flexi|\.svg(\?|$)|\.gif(\?|$)/i;

  const palabrasDe = (s) => (s ? s.split(/\s+/).filter(Boolean).length : 0);
  const cierra = (t) => /[.!?…:;]["'”’»)\]]*$/.test(t);
  const denso = (b) => b.t === 'p' && b.x.length >= 90 && cierra(b.x) && (b.enl || 0) < 0.5 && !BASURA.test(b.x);
  const fichas = (s) => new Set(plano(s).replace(/[^a-z0-9ñ ]/g, ' ').split(/\s+/).filter((w) => w.length > 2));
  function parecido(a, b) {
    const x = fichas(a), y = fichas(b);
    if (x.size < 2 || y.size < 2) return 0;
    let c = 0; x.forEach((w) => { if (y.has(w)) c++; });
    return c / Math.max(3, Math.min(x.size, y.size));
  }
  function imagenBuena(b, url) {
    if (IMG_MALA.test(b.src) || IMG_MALA.test(b.alt || '')) return false;
    if (b.href && !/\.(jpe?g|png|webp|avif)(\?|$)/i.test(b.href)) return false; // enlaza a otra página: promoción o nota relacionada
    const an = /[?&](?:w|width)=(\d+)/i.exec(b.src) || /resize=(\d+)/i.exec(b.src) || /[-_/](\d{2,4})x\d{2,4}\b/.exec(b.src);
    return !an || Number(an[1]) >= 300;
  }

  function limpiar(bloques, { titulos = [], url = '', delHtml = false } = {}) {
    // 1. inicio: el título de la nota. Un subtítulo parecido en medio del texto no cuenta.
    const nombres = titulos.filter(Boolean);
    const esTitulo = (b) => b.t === 'h' && nombres.some((t) => parecido(t, b.x) >= 0.6 && fichas(b.x).size >= fichas(t).size * 0.6);
    const antes = (i) => bloques.slice(0, i).filter(denso).length;
    let ini = bloques.findIndex((b) => b.nivel === 1 && esTitulo(b));
    if (ini < 0) ini = bloques.findIndex(esTitulo);
    if (ini > 0 && antes(ini) >= (delHtml ? 1 : 3)) ini = -1;
    if (ini < 0 && !delHtml) {
      const h1 = bloques.findIndex((b) => b.t === 'h' && b.nivel === 1 && !BASURA.test(b.x) && palabrasDe(b.x) >= 4);
      const texto = bloques.findIndex((b, i) => denso(b) && bloques.slice(i, i + 8).filter(denso).length >= 3);
      ini = h1 >= 0 && (texto < 0 || h1 < texto) ? h1 : Math.max(-1, texto - 1);
    }
    // En la página en HTML el artículo ya viene separado: una señal de final con mucho texto por delante es un recuadro
    const total = bloques.filter(denso).length;
    const esFinal = (i) => !delHtml || bloques.slice(i + 1).filter(denso).length <= Math.max(1, total * 0.3);

    // 2. recorrido: se quedan los párrafos del artículo y sus imágenes
    const out = [];
    let palabras = 0, saltando = false, titulo = null, autor = '', fotos = 0;
    const vistos = new Set();
    const sumar = (b) => { if (titulo) { out.push(titulo); titulo = null; } out.push(b); if (b.x) palabras += palabrasDe(b.x); };
    for (let i = ini + 1; i < bloques.length; i++) {
      const b = bloques[i];
      if (b.t === 'img') {
        const clave = b.src.replace(/\?.*$/, '').split('/').slice(-2).join('/').replace(/-\d{2,4}(-\d{2}|x\d{2,4})?(?=\.\w+$)/, '');
        if (saltando || fotos >= 12 || vistos.has(clave) || !imagenBuena(b, url)) continue;
        vistos.add(clave); fotos++; out.push({ t: 'img', src: b.src, alt: b.alt || '' });
        continue;
      }
      const x = b.x.trim();
      if (!x) continue;
      const previo = out[out.length - 1], enl = b.enl || 0;

      if (b.t === 'li') {
        let j = i; while (j < bloques.length && bloques[j].t === 'li') j++;
        const grupo = bloques.slice(i, j), largo = grupo.reduce((s, g) => s + g.x.length, 0) / grupo.length, enlM = grupo.reduce((s, g) => s + (g.enl || 0), 0) / grupo.length;
        i = j - 1;
        if (saltando || largo < 24 || enlM > 0.6) continue;
        grupo.filter((g) => !BASURA.test(g.x)).forEach((g) => sumar({ t: 'li', x: g.x }));
        continue;
      }

      const corto = x.length < 90 && !cierra(x);
      const rotulo = b.t === 'h' || corto || (b.neg && x.length < 110);
      if (rotulo && FIN_DURO.test(x) && palabras >= 60 && esFinal(i)) break;
      if (rotulo && b.t !== 'h' && enl > 0.6) continue;               // enlace suelto a otra nota
      if (rotulo && (FIN_DURO.test(x) || FIN_SUAVE.test(x))) { saltando = true; titulo = null; continue; }
      if (CUENTA.test(x) && x.length < 260 && palabras >= 60 && esFinal(i)) break;   // formularios de la cuenta al pie
      if (FIRMA.test(x) && x.length < 700) { if (palabras >= 60 && esFinal(i)) break; continue; }
      if (b.t === 'p' && x.replace(/[^\p{L}\d]/gu, '').length < 6) continue;
      if (BASURA.test(x) && x.length < 420) { if (b.t === 'h') { saltando = true; titulo = null; } continue; }

      if (b.t === 'h' || (b.neg && x.length < 110 && palabras > 0)) {
        if (enl > 0.6) { saltando = true; titulo = null; continue; } // titular de otra nota
        if (esTitulo({ t: 'h', x })) continue;
        titulo = palabras ? { t: 'h', x: x.replace(/[:.]$/, '') } : null; // antes del primer párrafo es la bajada
        continue;
      }
      if (b.t === 'cap' || b.ital || /^\(?(image|photo|foto|imagen)( credit)?:/i.test(x)) {
        if (previo?.t === 'img' && x.length < 400) out.push({ t: 'cap', x }); else if (b.ital && !saltando && cierra(x) && x.length > 40) sumar({ t: 'p', x });
        continue;
      }
      if (enl > 0.6 && x.length < 240) continue;
      if (b.t === 'q') { if (x.length > (saltando ? 60 : 20)) { saltando = false; sumar({ t: 'q', x }); } continue; }
      const firma = /^(?:by|por|written by|escrito por)\s+((?:\p{Lu}[\p{L}'’.-]+|de|del|la|van|von)(?:\s+(?:\p{Lu}[\p{L}'’.-]+|de|del|la|van|von)){0,4})/u.exec(x.replace(/^(By|Por|Written by|Escrito por)\b/, (m) => m.toLowerCase()).replace(/\s+(published|last updated|updated|publicado|on|el)\b.*$/i, ''));
      if (firma && palabras < 40 && x.length < 140) { autor = autor || `Por ${firma[1]}`; continue; }
      if (corto && x.length < 70) continue;                          // etiquetas sueltas, botones, fechas
      if (saltando) { if (x.length < 120 || !cierra(x) || enl > (x.length > 250 ? 0.75 : 0.4)) continue; saltando = false; }
      sumar({ t: 'p', x: x.replace(/\s*\((image|photo) credit:[^)]*\)\s*$/i, '') });
    }
    // 3. cierre: sin imágenes, pies ni títulos colgando después del último párrafo
    while (out.length && /^(img|cap|h)$/.test(out[out.length - 1].t)) out.pop();
    return { bloques: out, palabras: out.reduce((s, b) => s + (b.x ? palabrasDe(b.x) : 0), 0), autor };
  }

  // Convierte el Markdown del lector externo en bloques con pistas
  function desdeMarkdown(md, url, nota) {
    const marca = md.indexOf('Markdown Content:');
    const cuerpo = (marca >= 0 ? md.slice(marca + 17) : md).replace(/\r/g, '').replace(/^---\n[\s\S]*?\n---\n/, '');
    const tituloPagina = ((/^Title:\s*(.+)$/m.exec(marca >= 0 ? md.slice(0, marca) : '') || [])[1] || '').replace(/\s+[|–-]\s+[^|–-]{2,30}$/, '');
    const RE_IMG_ENL = /\[\s*!\[([^\]]*)\]\(([^)\s]+)[^)]*\)([^\]]*)\]\(([^)\s]+)[^)]*\)/g;
    const RE_IMG = /!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g;
    const enLinea = (t) => t.replace(RE_IMG_ENL, '$3').replace(RE_IMG, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1').replace(/(\*\*|__|`)/g, '').replace(/(^|[\s(«“"'])[*_](?=\S)/g, '$1').replace(/(\S)[*_](?=[\s).,;:!?»”"']|$)/g, '$1').replace(/\s+/g, ' ').trim();
    const pistas = (t) => {
      const x = enLinea(t), sin = t.replace(RE_IMG_ENL, '[$3]($4)').replace(RE_IMG, '').trim();
      const enl = [...sin.matchAll(/\[([^\]]*)\]\([^)]*\)/g)].reduce((s, m) => s + enLinea(m[1]).length, 0) / Math.max(1, x.length);
      return { x, enl, neg: /^(\*\*|__)[^*_]+(\*\*|__):?$/.test(sin), ital: /^[*_][^*_].*[^*_][*_]$/s.test(sin) && !/^\*\*/.test(sin) };
    };
    const bloques = [];
    const imagen = (src, alt, href) => {
      try { src = new URL(src, url).href; } catch { return; }
      if (/^https?:/.test(src)) bloques.push({ t: 'img', src, alt: (alt || '').replace(/^Image \d+:?\s*/i, ''), href });
    };
    const agregar = (t, texto, extra = {}) => {
      const conEnlace = new Set();
      for (const m of texto.matchAll(RE_IMG_ENL)) { conEnlace.add(m[2]); imagen(m[2], m[1], m[4]); }
      for (const m of texto.replace(RE_IMG_ENL, '').matchAll(RE_IMG)) if (!conEnlace.has(m[2])) imagen(m[2], m[1]);
      const p = pistas(texto);
      if (p.x) bloques.push({ ...p, t, ...extra });
    };
    let parrafo = [], item = null;
    const soltar = () => {
      if (item != null) { agregar('li', item); item = null; }
      if (!parrafo.length) return;
      const largo = parrafo.reduce((n, l) => n + l.length, 0) / parrafo.length;
      if (parrafo.length >= 3 && largo < 45) parrafo.forEach((l) => agregar('p', l)); // líneas cortas seguidas: un menú
      else agregar('p', parrafo.join(' '));
      parrafo = [];
    };
    for (const cruda of cuerpo.split('\n')) {
      const linea = cruda.trim();
      if (!linea || /^([-*_]\s*){3,}$/.test(linea) || /^\|/.test(linea)) {
        if (/^-{3,}$/.test(linea) && parrafo.length === 1 && parrafo[0].length < 160) { const t = parrafo[0]; parrafo = []; agregar('h', t, { nivel: 2 }); } else soltar();
        continue;
      }
      if (/^={3,}$/.test(linea)) { const t = parrafo.pop(); soltar(); if (t) agregar('h', t, { nivel: 1 }); continue; }
      const enc = /^(?:\[\s*\]\([^)]*\)|<[^>]*>|\s)*(#{1,6})\s+(.+)$/.exec(linea);
      if (enc) { soltar(); agregar('h', enc[2].replace(/\s+#+$/, ''), { nivel: enc[1].length }); continue; }
      const li = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(linea);
      if (li) { soltar(); item = li[1]; continue; }
      if (/^>/.test(linea)) { soltar(); const t = linea.replace(/^[>\s]+/, ''), u = bloques[bloques.length - 1]; if (t) { if (u?.t === 'q' && u.abierta) { u.x += ' ' + enLinea(t); } else agregar('q', t, { abierta: true }); } continue; }
      if (item != null) { if (/^\s{2,}/.test(cruda)) { item += ' ' + linea; continue; } soltar(); }
      parrafo.push(linea);
    }
    soltar();
    return terminar(bloques, url, nota, tituloPagina, 'texto');
  }

  function terminar(crudos, url, nota, tituloPagina, via, autorPagina) {
    const r = limpiar(crudos, { titulos: [nota?.tituloOriginal, nota?.titulo, tituloPagina], url, delHtml: via !== 'texto' });
    if (r.palabras < 60) throw errorDe('No encontré el texto del artículo. Puede tener muro de pago.', 'bloqueo', `${via} ${r.palabras} palabras`);
    return { bloques: r.bloques, palabras: r.palabras, autor: autorPagina || r.autor || '', via };
  }

  function aBloques(html, url) {
    const d = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
    const out = [];
    const txt = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();
    const pistas = (el) => {
      const x = txt(el), suma = (s) => [...el.querySelectorAll(s)].reduce((n, a) => n + txt(a).length, 0) / Math.max(1, x.length);
      return { x, enl: suma('a[href]'), neg: suma('strong, b') > 0.95, ital: suma('em, i') > 0.95 };
    };
    const img = (el) => {
      let s = el.getAttribute('src') || el.getAttribute('data-src') || '';
      if (!s || s.startsWith('data:')) {
        const ss = el.getAttribute('srcset') || el.getAttribute('data-srcset') || '';
        s = ss ? ss.split(/,\s+/).pop().trim().split(/\s+/)[0] : '';
      }
      try { s = new URL(s, url).href; } catch { return; }
      if (/^https?:/.test(s)) out.push({ t: 'img', src: s, alt: el.getAttribute('alt') || '', href: el.closest('a')?.getAttribute('href') || undefined });
    };
    const walk = (nodo) => {
      for (const el of nodo.children) {
        if (out.length > 500) return;
        const tag = el.tagName;
        if (/^H[1-6]$/.test(tag)) { const p = pistas(el); if (p.x) out.push({ t: 'h', nivel: Number(tag[1]), x: p.x, enl: p.enl }); }
        else if (tag === 'P') { el.querySelectorAll('img').forEach(img); const p = pistas(el); if (p.x.length > 1) out.push({ t: 'p', ...p }); }
        else if (tag === 'IMG') img(el);
        else if (tag === 'PICTURE') { const i = el.querySelector('img'); if (i) img(i); }
        else if (tag === 'FIGURE') {
          el.querySelectorAll('img').forEach(img);
          const c = el.querySelector('figcaption');
          if (c && txt(c)) out.push({ t: 'cap', x: txt(c) });
        }
        else if (tag === 'UL' || tag === 'OL') { for (const li of el.querySelectorAll(':scope > li')) { const p = pistas(li); if (p.x) out.push({ t: 'li', ...p }); } }
        else if (tag === 'BLOCKQUOTE') { const p = pistas(el); if (p.x) out.push({ ...p, t: 'q' }); }
        else if (/^(SCRIPT|STYLE|IFRAME|VIDEO|AUDIO|SVG|BUTTON|FORM|NOSCRIPT|TABLE|NAV|ASIDE|FOOTER|INPUT|SELECT)$/i.test(tag)) continue;
        else if (![...el.children].some((c) => !/^(A|B|I|EM|STRONG|SPAN|SMALL|SUB|SUP|BR|CODE|TIME|MARK|U|ABBR|CITE)$/.test(c.tagName))) { const p = pistas(el); if (p.x.length > 1) out.push({ t: 'p', ...p }); }
        else walk(el);
      }
    };
    walk(d.body.firstElementChild || d.body);
    return out;
  }

  // Quita de la página lo que no es artículo antes de buscar el texto
  function podarPagina(doc) {
    const total = [...doc.querySelectorAll('p')].reduce((s, p) => s + p.textContent.length, 0) || 1;
    const fuera = '[hidden], [style*="display:none" i], [style*="display: none" i], nav, aside, footer, form, dialog, iframe, button, [role="navigation"], [role="dialog"], [aria-hidden="true"], [class*="newsletter" i], [id*="newsletter" i], [class*="subscri" i], [class*="signup" i], [class*="promo" i], [class*="related" i], [class*="recommend" i], [class*="recirc" i], [class*="affiliate" i], [class*="hawk" i], [class*="deal" i], [class*="buying" i], [class*="product-card" i], [class*="sponsor" i], [class*="advert" i], [class*="ad-slot" i], [class*="social" i], [class*="share" i], [class*="comment" i], [class*="trending" i], [class*="most-popular" i], [class*="author-bio" i], [class*="kiosq" i], [class*="paywall" i], [class*="modal" i], [class*="popup" i], [class*="breadcrumb" i]';
    for (const el of doc.querySelectorAll(fuera)) {
      if (/^(HTML|BODY|MAIN|ARTICLE)$/.test(el.tagName) || el.querySelector('h1')) continue;
      const suyo = [...el.querySelectorAll('p')].reduce((s, p) => s + p.textContent.length, 0);
      if (suyo / total < 0.3) el.remove();
    }
  }

  function extraer(html, url, nota, via = 'html') {
    if (typeof Readability !== 'function') throw new Error('Falta el módulo de lectura.');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const base = doc.createElement('base');
    base.href = url;
    doc.head && doc.head.prepend(base);
    doc.querySelectorAll('img').forEach((im) => {
      const s = im.getAttribute('data-src') || im.getAttribute('data-lazy-src') || im.getAttribute('data-original') || im.getAttribute('data-pin-media');
      const actual = im.getAttribute('src') || '';
      if (s && (!actual || actual.startsWith('data:'))) im.setAttribute('src', s);
    });
    // el sitio declara que el artículo completo es para suscriptores o registrados: se muestra solo lo que deja ver
    const muro = /"isAccessibleForFree"\s*:\s*"?false/i.test(html);
    podarPagina(doc);
    const partido = muro ? null : cuerpoPartido(doc);
    const art = new Readability(doc, { charThreshold: 300 }).parse();
    if (!art) throw errorDe('No encontré el texto del artículo.', 'extraccion', `${via} sin artículo`);
    const autor = (art.byline || '').replace(/\s+/g, ' ').trim();
    const entero = partido && partido.palabras > palabrasDe(art.textContent) * 1.25 ? partido.html : art.content;
    const r = terminar(aBloques(entero, url), url, nota, art.title, via, autor.length < 90 ? autor.replace(/^by\s+/i, 'Por ').replace(/\s+(published|last updated|updated|(january|february|march|april|may|june|july|august|september|october|november|december|\d{1,2}[/ .]))\b.*$/i, '') : '');
    r.parcial = muro && r.palabras < 250;
    return r;
  }

  // Algunos sitios reparten el artículo en varios bloques iguales separados por anuncios
  function cuerpoPartido(doc) {
    const grupos = new Map();
    for (const p of doc.querySelectorAll('p')) {
      const c = p.parentElement, clase = c && typeof c.className === 'string' ? c.className.trim() : '';
      if (!clase || !/content|body|article|post|entry|text/i.test(clase)) continue;
      const k = c.tagName + '.' + clase, g = grupos.get(k) || { cajas: new Set(), palabras: 0 };
      g.cajas.add(c); g.palabras += palabrasDe(p.textContent); grupos.set(k, g);
    }
    const mejor = [...grupos.values()].sort((a, b) => b.palabras - a.palabras)[0];
    if (!mejor || mejor.cajas.size < 2 || mejor.cajas.size > 40 || mejor.palabras < 200) return null;
    return { html: [...mejor.cajas].map((c) => c.innerHTML).join(''), palabras: mejor.palabras };
  }

  // ---------- Groq desde el dispositivo ----------
  function extraerJson(txt) {
    try { return JSON.parse(txt); } catch {}
    const a = txt.indexOf('{'), b = txt.lastIndexOf('}');
    if (a >= 0 && b > a) { try { return JSON.parse(txt.slice(a, b + 1)); } catch {} }
    return null;
  }

  // Cada modelo de Groq tiene su propio límite por minuto: si uno pide esperar, sigue el otro.
  const pausa = {};              // modelo -> hora en que vuelve a estar libre
  async function groq(system, user, { maxTokens = 3000 } = {}) {
    const key = (estado.ajustes.groqKey || '').trim();
    if (!key) throw errorDe('Falta tu clave de Groq.', 'sinclave');
    let modelos = [...new Set([estado.ajustes.modelo || MODELOS[0][0], 'openai/gpt-oss-20b', 'openai/gpt-oss-120b'])];
    const sinRazonar = new Set();
    let ultimoError = 'Groq no respondió.', json = true, tope = maxTokens, fallos = 0;
    while (modelos.length && fallos < 6) {
      const ahora = Date.now();
      const modelo = modelos.find((m) => (pausa[m] || 0) <= ahora);
      if (!modelo) {
        const falta = Math.min(...modelos.map((m) => pausa[m])) - ahora;
        lectorEstado(`En espera ${Math.ceil(falta / 1000)} s`);
        await dormir(Math.min(falta + 150, 3000));
        continue;
      }
      const body = { model: modelo, max_completion_tokens: tope, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
      if (modelo.includes('gpt-oss') && !sinRazonar.has(modelo)) body.reasoning_effort = 'low';
      if (json) body.response_format = { type: 'json_object' };
      let r;
      try {
        r = await pedir(GROQ_URL, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body, timeout: 90000 });
      } catch { ultimoError = 'Sin conexión con Groq.'; fallos++; await dormir(1500); continue; }
      const texto = r.texto;
      if (r.ok) {
        const res = extraerJson(extraerJson(texto)?.choices?.[0]?.message?.content || '');
        if (res) return { res, modelo };
        ultimoError = 'Respuesta incompleta de Groq.'; fallos++; tope = Math.min(8000, Math.round(tope * 1.7));
        continue;
      }
      if (r.status === 401) throw errorDe('Tu clave de Groq no es válida.', 'clave');
      if (r.status === 429) {
        if (/per day|TPD|RPD/i.test(texto)) { ultimoError = 'Llegaste al límite diario gratuito de Groq. Mañana se renueva.'; modelos = modelos.filter((m) => m !== modelo); continue; }
        const seg = Number(r.header('retry-after')) || Number((/try again in ([\d.]+)s/i.exec(texto) || [])[1]) || 8;
        pausa[modelo] = Date.now() + Math.min(65, Math.max(1, seg)) * 1000;
        fallos += 0.5;
        continue;
      }
      fallos++;
      if (r.status === 413 || /too large|reduce the length/i.test(texto)) { ultimoError = 'El texto es muy largo para este modelo.'; tope = Math.round(tope * 0.6); modelos = modelos.length > 1 ? [...modelos.slice(1), modelo] : modelos; continue; }
      if (r.status === 400 && /reasoning_effort/i.test(texto)) { sinRazonar.add(modelo); continue; }
      if (r.status === 400 && /json_validate_failed/i.test(texto)) { json = false; tope = Math.min(8000, Math.round(tope * 1.5)); continue; }
      if (r.status === 400 && /response_format/i.test(texto)) { json = false; continue; }
      ultimoError = `Groq respondió ${r.status}.`;
      if (r.status === 404 || /model/i.test(texto)) modelos = modelos.filter((m) => m !== modelo); else await dormir(1200);
    }
    throw new Error(ultimoError);
  }

  const SYS_TRADUCIR = `Eres traductor profesional de divulgación científica y tecnológica para lectores de Perú.
Recibes un JSON {"t":[...]} con fragmentos de un artículo en inglés, en orden.
Traduce cada fragmento al español latinoamericano neutro, de forma fiel, completa y natural.
Reglas: el arreglo de salida tiene EXACTAMENTE la misma cantidad de elementos y el mismo orden. No resumas, no omitas, no agregues información ni comentarios. Conserva nombres propios, cifras, unidades y siglas. Si un fragmento ya está en español o es un nombre, cópialo igual.
Responde SOLO con JSON: {"t":["...", "..."]}`;

  function lotes(indices, bloques, maxChars = 3200, maxItems = 24) {
    const out = [];
    let actual = [], chars = 0;
    for (const i of indices) {
      const n = bloques[i].x.length;
      if (actual.length && (chars + n > maxChars || actual.length >= maxItems)) { out.push(actual); actual = []; chars = 0; }
      actual.push(i); chars += n;
    }
    if (actual.length) out.push(actual);
    return out;
  }

  const necesitaTraduccion = (art) => art && art.idioma === 'en' && art.bloques.some((b, i) => TIPOS_TEXTO.has(b.t) && art.tr?.[i] == null);

  async function traducir(art) {
    art.tr = art.tr || {};
    const indices = art.bloques.map((b, i) => (TIPOS_TEXTO.has(b.t) && art.tr[i] == null ? i : -1)).filter((i) => i >= 0);
    const grupos = lotes(indices, art.bloques);
    let hechos = 0;
    for (const grupo of grupos) {
      if (esLectorDe(art.id)) lectorEstado(grupos.length > 1 ? `Traduciendo ${hechos + 1} de ${grupos.length}` : 'Traduciendo');
      const textos = grupo.map((i) => art.bloques[i].x), pedido = JSON.stringify({ t: textos });
      const { res, modelo } = await groq(SYS_TRADUCIR, pedido, { maxTokens: Math.round(pedido.length / 2.2) + 700 });
      const t = Array.isArray(res?.t) ? res.t : [];
      grupo.forEach((i, k) => { if (typeof t[k] === 'string' && t[k].trim()) art.tr[i] = t[k].trim(); });
      art.modelo = modelo;
      hechos++;
      await Repo.guardarArticulo(art);
      if (esLectorDe(art.id)) pintarTraducciones(art, grupo);
    }
    // segunda pasada para fragmentos que quedaron sin traducir (respuesta desalineada)
    const faltan = art.bloques.map((b, i) => (TIPOS_TEXTO.has(b.t) && art.tr[i] == null ? i : -1)).filter((i) => i >= 0);
    for (const grupo of lotes(faltan, art.bloques, 1200, 6)) {
      const { res } = await groq(SYS_TRADUCIR, JSON.stringify({ t: grupo.map((i) => art.bloques[i].x) }));
      grupo.forEach((i, k) => { const x = res?.t?.[k]; art.tr[i] = typeof x === 'string' && x.trim() ? x.trim() : art.bloques[i].x; });
      await Repo.guardarArticulo(art);
      if (esLectorDe(art.id)) pintarTraducciones(art, grupo);
    }
    art.traducidoEn = Date.now();
    await Repo.guardarArticulo(art);
  }

  // Sin conexión, un artículo guardado con una versión anterior se limpia sin volver a bajarlo
  function limpiarVieja(art, n) {
    const r = limpiar(art.bloques, { titulos: [n.tituloOriginal, n.titulo], url: n.url });
    if (r.palabras < 60) return art;
    const tr = new Map(art.bloques.map((b, i) => [b.x, art.tr?.[i]]));
    const nuevo = { ...art, bloques: r.bloques, palabras: r.palabras, tr: {} };
    r.bloques.forEach((b, i) => { if (b.x && tr.get(b.x)) nuevo.tr[i] = tr.get(b.x); });
    return nuevo;
  }

  // Descarga (o recupera) el artículo y, si toca, lo traduce. Una sola tarea por nota.
  function cargarArticulo(n, { traducirAhora = estado.ajustes.autoTraducir, forzar = false } = {}) {
    const clave = n.id;
    if (enCurso.has(clave)) return enCurso.get(clave);
    const p = (async () => {
      let art = await Repo.articulo(n.id);
      const vieja = art?.bloques?.length && art.v !== VERSION_TEXTO ? art : null;
      if (!art?.bloques?.length || vieja) {
        if (!vieja && !forzar && fuenteBloqueada(n.fuente)) throw errorDe(`${n.fuente} bloquea la lectura automática de sus artículos.`, 'bloqueo', 'fuente marcada como bloqueada');
        let ex;
        try {
          ex = await obtenerArticulo(n, (txt) => { if (esLectorDe(n.id)) lectorEstado(txt); });
        } catch (e) {
          if (vieja) { ex = null; art = limpiarVieja(vieja, n); }
          else {
            if (e.tipo === 'bloqueo') registrarResultado(n.fuente, false);
            throw e;
          }
        }
        if (ex) {
          registrarResultado(n.fuente, true);
          art = { v: VERSION_TEXTO, id: n.id, url: n.url, via: ex.via, intentos: ex.intentos, parcial: !!ex.parcial, idioma: esIngles(n) ? 'en' : 'es', bloques: ex.bloques, palabras: ex.palabras, autor: ex.autor, tr: {}, descargado: Date.now() };
          await Repo.guardarArticulo(art);
        }
      }
      if (esLectorDe(n.id)) { lector.art = art; pintarLector(); }
      if (traducirAhora && necesitaTraduccion(art) && estado.ajustes.groqKey) {
        await traducir(art);
      }
      return art;
    })().finally(() => enCurso.delete(clave));
    enCurso.set(clave, p);
    return p;
  }

  async function podarArticulos() {
    const todos = await Repo.articulos();
    if (todos.length <= MAX_ARTICULOS) return;
    const libres = todos.filter((a) => !estado.guardados.has(a.id)).sort((a, b) => (a.usado || 0) - (b.usado || 0));
    for (const a of libres.slice(0, todos.length - MAX_ARTICULOS)) await Repo.borrarArticulo(a.id);
  }

  // Baja el texto completo (y la traducción) de varias notas para leerlas sin conexión
  async function descargarPaquete(notas, clave) {
    if (estado.paquete) return;
    const faltan = notas.filter((n) => !estado.descargados.has(n.id));
    if (!faltan.length) { toast('Ya están en tu dispositivo'); return; }
    estado.paquete = { clave, hechas: 0, total: faltan.length };
    pintarPaquete();
    const fallidas = [];
    for (const n of faltan) {
      try {
        precargarImagen(n.imagen);
        await cargarArticulo(n, { traducirAhora: !!estado.ajustes.groqKey });
      } catch { fallidas.push(n.fuente); }
      estado.paquete.hechas++;
      pintarPaquete();
    }
    const listas = faltan.length - fallidas.length;
    estado.paquete = null;
    render({ conservar: true });
    toast(fallidas.length
      ? `${listas} de ${faltan.length} listas. No permiten descarga: ${[...new Set(fallidas)].join(', ')}`
      : `${plural(listas, 'noticia lista', 'noticias listas')} para leer sin conexión`);
  }
  function pintarPaquete() {
    const p = estado.paquete;
    if (!p) return;
    const b = $(`[data-accion="${p.clave}"]`);
    if (b) { b.disabled = true; $('span', b).textContent = `Descargando ${Math.min(p.hechas + 1, p.total)} de ${p.total}`; }
  }
  function precargarImagen(src) {
    if (!src) return;
    const i = new Image();
    i.referrerPolicy = 'no-referrer';
    i.src = src;
  }

  // ================= RADAR INTERACTIVO =================
  // Cada eco es una noticia: el sector es su categoría y la distancia al centro, su antigüedad.
  const Alcance = (() => {
    const ANILLOS = [[3, '3 h'], [12, '12 h'], [24, '1 día'], [72, '3 días']];
    const MAX_H = 96;
    const SECTOR = Math.PI / ORDEN_CAT.length;
    let cv, ctx, w = 0, h = 0, R = 0, cx = 0, cy = 0, dpr = 1;
    let ecos = [], sel = null, haz = Math.PI, sentido = -1, meta = null, girando = false, pasada = 0, raf = 0, ultimo = 0, alElegir = () => {}, col = {}, ro;
    const api = { vivo: false };

    const azar = (id, k) => { let x = 2166136261 ^ k; for (let i = 0; i < id.length; i++) { x ^= id.charCodeAt(i); x = Math.imul(x, 16777619); } x ^= x >>> 13; x = Math.imul(x, 0x5bd1e995); return ((x ^ (x >>> 15)) >>> 0) / 4294967296; };
    const radio = (horas) => R * (0.17 + 0.83 * Math.min(1, Math.log1p(Math.max(0, horas) / 1.5) / Math.log1p(MAX_H / 1.5)));
    const lugar = (e) => { e.x = cx + e.r * Math.cos(e.a); e.y = cy - e.r * Math.sin(e.a); };

    function ubicar() {
      for (const e of ecos) {
        e.r = Math.min(R - 7, radio(e.horas));
        const margen = Math.min(SECTOR * 0.42, 9 / Math.max(e.r, 1));
        const eje = Math.min(SECTOR * 0.5, 27 / Math.max(e.r, 1)); // deja libre la escala de antigüedad
        e.min = Math.PI - (e.k + 1) * SECTOR + (e.k === 1 ? eje : margen);
        e.max = Math.PI - e.k * SECTOR - (e.k === 2 ? eje : margen);
        e.a = e.min + azar(e.n.id, 7) * (e.max - e.min);
        lugar(e);
      }
      // separa los ecos encimados sin sacarlos de su sector ni cambiar su antigüedad
      for (let v = 0; v < 40; v++) {
        for (let i = 0; i < ecos.length; i++) for (let j = i + 1; j < ecos.length; j++) {
          const p = ecos[i], q = ecos[j], dx = p.x - q.x, dy = p.y - q.y, d = Math.hypot(dx, dy), m = p.t + q.t + 3.5;
          if (d >= m || p.k !== q.k) continue;
          const f = ((m - d) / 2) * (p.a >= q.a ? 1 : -1);
          p.a = Math.min(p.max, Math.max(p.min, p.a + f / p.r)); q.a = Math.min(q.max, Math.max(q.min, q.a - f / q.r));
          lugar(p); lugar(q);
        }
      }
    }

    function medir() {
      const caja = cv.getBoundingClientRect();
      if (!caja.width) return;
      dpr = Math.min(3, window.devicePixelRatio || 1);
      w = caja.width; h = caja.height;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      R = Math.min(w / 2 - 2, h - 10); cx = w / 2; cy = h - 3;
      ubicar(); if (sel) haz = sel.a; pintar();
    }

    api.tema = () => {
      const c = getComputedStyle(document.documentElement);
      const v = (k) => c.getPropertyValue(k).trim();
      col = { linea: v('--linea'), suave: v('--texto3'), fondo: v('--fondo'), capa: v('--capa'), texto: v('--texto'), ambar: v('--ambar'), cian: v('--cian'),
        cat: Object.fromEntries(ORDEN_CAT.map((k) => [k, v('--c-' + k)])) };
      if (api.vivo) pintar();
    };

    function pintar() {
      if (!ctx || !w) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      // plato
      ctx.fillStyle = col.capa;
      ctx.beginPath(); ctx.arc(cx, cy, R, Math.PI, 0); ctx.closePath(); ctx.fill();
      // estela del haz
      const estela = 0.62, enMovimiento = girando || pasada > 0;
      if (enMovimiento && ctx.createConicGradient) {
        const g = ctx.createConicGradient(0, cx, cy);
        const pos = (a) => ((-a / (2 * Math.PI)) % 1 + 1) % 1;
        ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R, Math.PI, 0); ctx.closePath(); ctx.clip();
        const cola = Math.min(Math.PI, Math.max(0, haz - sentido * estela));
        const [p0, p1] = [pos(haz), pos(cola)];
        const ini = Math.min(p0, p1), fin = Math.max(p0, p1);
        if (fin - ini > 0.001 && fin - ini < 0.5) {
          const c0 = p0 < p1 ? 0.34 : 0, c1 = p0 < p1 ? 0 : 0.34;
          const rgba = (o) => `color-mix(in srgb, ${col.cian} ${Math.round(o * 100)}%, transparent)`;
          try {
            g.addColorStop(0, 'transparent'); g.addColorStop(ini, 'transparent'); g.addColorStop(ini, rgba(c0)); g.addColorStop(fin, rgba(c1)); g.addColorStop(fin, 'transparent'); g.addColorStop(1, 'transparent');
            ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
          } catch {}
        }
        ctx.restore();
      }
      // anillos y sectores
      ctx.strokeStyle = col.linea; ctx.lineWidth = 1;
      for (const [horas] of ANILLOS) { ctx.beginPath(); ctx.arc(cx, cy, radio(horas), Math.PI, 0); ctx.stroke(); }
      ctx.beginPath(); ctx.arc(cx, cy, R, Math.PI, 0); ctx.closePath(); ctx.stroke();
      for (let k = 1; k < ORDEN_CAT.length; k++) {
        const a = Math.PI - k * SECTOR, r0 = R * 0.1;
        ctx.beginPath(); ctx.moveTo(cx + r0 * Math.cos(a), cy - r0 * Math.sin(a)); ctx.lineTo(cx + R * Math.cos(a), cy - R * Math.sin(a)); ctx.stroke();
      }
      // haz
      ctx.strokeStyle = col.cian; ctx.lineWidth = 1.5; ctx.globalAlpha = enMovimiento ? 1 : 0.55;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + R * Math.cos(haz), cy - R * Math.sin(haz)); ctx.stroke(); ctx.globalAlpha = 1;
      // ecos
      for (const e of ecos) {
        if (!e.visto) continue;
        const c = col.cat[e.n.categoria] || col.texto, vista = leida(e.n.id);
        if (e.brillo > 0.02) { ctx.globalAlpha = e.brillo * 0.3; ctx.fillStyle = c; ctx.beginPath(); ctx.arc(e.x, e.y, e.t + 7 * e.brillo, 0, 7); ctx.fill(); }
        ctx.globalAlpha = vista ? 0.6 : 1;
        ctx.beginPath(); ctx.arc(e.x, e.y, vista ? e.t - 0.8 : e.t, 0, 7);
        if (vista) { ctx.fillStyle = col.capa; ctx.fill(); ctx.strokeStyle = c; ctx.lineWidth = 1.3; ctx.stroke(); } else { ctx.fillStyle = c; ctx.fill(); }
        ctx.globalAlpha = 1;
        if (esNueva(e.n)) { ctx.strokeStyle = col.ambar; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(e.x, e.y, e.t + 2.6, 0, 7); ctx.stroke(); }
      }
      // escala de antigüedad sobre el eje
      ctx.font = `10.5px "B612 Mono", monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const [horas, t] of ANILLOS) {
        const y = cy - radio(horas), an = ctx.measureText(t).width + 8;
        ctx.fillStyle = col.capa; ctx.fillRect(cx - an / 2, y - 7, an, 14);
        ctx.fillStyle = col.suave; ctx.fillText(t, cx, y + 0.5);
      }
      // retícula de la noticia elegida
      if (sel && sel.visto) {
        const m = sel.t + 6.5, l = 4.5;
        ctx.strokeStyle = col.ambar; ctx.lineWidth = 1.8;
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          ctx.beginPath(); ctx.moveTo(sel.x + sx * m, sel.y + sy * (m - l)); ctx.lineTo(sel.x + sx * m, sel.y + sy * m); ctx.lineTo(sel.x + sx * (m - l), sel.y + sy * m); ctx.stroke();
        }
      }
    }

    function cuadro(t) {
      raf = 0;
      if (!cv || !cv.isConnected) { api.vivo = false; return; }
      const dt = Math.min(50, t - ultimo) / 1000; ultimo = t;
      let sigue = false;
      if (girando || pasada > 0) {
        const antes = haz;
        haz += sentido * dt * 1.9;
        let tope = false;
        if (haz <= 0) { haz = 0; sentido = 1; tope = true; } else if (haz >= Math.PI) { haz = Math.PI; sentido = -1; tope = true; }
        const [lo, hi] = [Math.min(antes, haz), Math.max(antes, haz)];
        for (const e of ecos) if (e.a >= lo && e.a <= hi) { e.visto = true; e.brillo = 1; }
        if (tope && !girando) pasada--;
        sigue = true;
        if (!girando && pasada <= 0) { ecos.forEach((e) => { e.visto = true; }); meta = sel ? sel.a : haz; }
      } else if (meta != null) {
        const d = meta - haz;
        if (Math.abs(d) < 0.004) { haz = meta; meta = null; } else { haz += d * Math.min(1, dt * 11); sigue = true; }
      }
      for (const e of ecos) if (e.brillo > 0.02) { e.brillo *= Math.exp(-dt * 2.6); sigue = true; } else e.brillo = 0;
      pintar();
      if (sigue || meta != null) arrancar(t);
    }
    function arrancar(t) { if (!raf) { if (t == null) ultimo = performance.now(); raf = requestAnimationFrame(cuadro); } }

    api.barrer = (si) => {
      if (calma.matches) return;
      if (si) { girando = true; meta = null; arrancar(); } else if (girando) { girando = false; pasada = 1; arrancar(); }
    };

    api.elegir = (e, { vibrar = true } = {}) => {
      if (!e || e === sel) return;
      sel = e;
      if (vibrar) tic(5);
      if (!girando && pasada <= 0) { if (calma.matches) haz = e.a; else meta = e.a; }
      alElegir(e.n); arrancar();
    };

    function cercano(ev, max) {
      const c = cv.getBoundingClientRect(), x = ev.clientX - c.left, y = ev.clientY - c.top;
      let mejor = null, dm = max;
      for (const e of ecos) { const d = Math.hypot(e.x - x, e.y - y); if (d < dm) { dm = d; mejor = e; } }
      return mejor;
    }

    api.montar = (canvas, notas, destacadas, elegirCb) => {
      const primera = !ecos.length;
      const previoSel = sel?.n.id;
      cv = canvas; ctx = cv.getContext('2d'); alElegir = elegirCb; api.vivo = true;
      const ahora = Date.now(), vistos = new Set(ecos.filter((e) => e.visto).map((e) => e.n.id));
      ecos = notas.map((n) => ({ n, k: ORDEN_CAT.indexOf(n.categoria), horas: (ahora - Date.parse(n.fecha)) / 3600e3, t: destacadas.has(n.id) ? 6 : 3.6, brillo: 0, visto: calma.matches || vistos.has(n.id) }))
        .filter((e) => e.k >= 0 && e.horas <= MAX_H);
      sel = ecos.find((e) => e.n.id === previoSel) || ecos[0] || null;
      if (sel) alElegir(sel.n);
      if (primera && !calma.matches && ecos.length) { haz = Math.PI; sentido = -1; pasada = Math.max(pasada, 1); } else if (!girando) ecos.forEach((e) => { e.visto = true; });
      api.tema(); medir();
      ro?.disconnect(); ro = new ResizeObserver(() => { if (cv.isConnected) medir(); }); ro.observe(cv);

      let abajo = false, movido = false, elegidoAntes = null;
      let x0 = 0, y0 = 0;
      cv.onpointerdown = (ev) => { abajo = true; movido = false; x0 = ev.clientX; y0 = ev.clientY; elegidoAntes = sel; api.elegir(cercano(ev, 46)); };
      cv.onpointermove = (ev) => { if (!abajo && ev.pointerType !== 'mouse') return; if (!movido && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 8 && ev.pointerType !== 'mouse') return; movido = true; api.elegir(cercano(ev, ev.pointerType === 'mouse' ? 26 : 60)); };
      cv.onpointerup = cv.onpointercancel = (ev) => { abajo = false; if (ev.type === 'pointercancel') movido = true; };
      cv.onclick = (ev) => { const e = cercano(ev, 46); if (e && e === sel && (ev.pointerType === 'mouse' || (!movido && elegidoAntes === e))) abrirLector(e.n.id, ecos.map((x) => x.n.id)); };
      cv.onkeydown = (ev) => {
        const orden = [...ecos].sort((a, b) => b.a - a.a), i = orden.indexOf(sel);
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') { ev.preventDefault(); api.elegir(orden[(i + (ev.key === 'ArrowRight' ? 1 : -1) + orden.length) % orden.length]); }
        if (ev.key === 'Enter' && sel) abrirLector(sel.n.id, ecos.map((x) => x.n.id));
      };
      arrancar();
    };
    api.repintar = () => { if (api.vivo) pintar(); };
    return api;
  })();

  // ================= PIEZAS =================
  function metaHtml(n, { cat = true } = {}) {
    return `<p class="meta">${esNueva(n) ? '<span class="nueva" title="Nueva desde tu última visita"></span>' : ''}` +
      `${cat ? `<b class="cat c-${esc(n.categoria)}">${esc(CATEGORIAS[n.categoria] || n.categoria)}</b> ` : ''}` +
      `<span>${esc(n.fuente)}, ${esc(haceCuanto(n.fecha))}</span></p>`;
  }

  function resaltar(texto, q) {
    const t = String(texto || '');
    const b = plano(q).trim();
    if (!b) return esc(t);
    const p = plano(t);
    if (p.length !== t.length) return esc(t);
    let out = '', i = 0, j;
    while ((j = p.indexOf(b, i)) >= 0) { out += esc(t.slice(i, j)) + '<mark>' + esc(t.slice(j, j + b.length)) + '</mark>'; i = j + b.length; }
    return out + esc(t.slice(i));
  }

  function fila(n, { grande = false, texto = '', q = '', cat = true, extra = '', neutra = false } = {}) {
    const vista = leida(n.id) && !neutra, activa = lector.nota?.id === n.id;
    const img = n.imagen ? `<span class="fila-img"><img src="${esc(urlSegura(n.imagen))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></span>` : '';
    return `<article class="fila${grande && img ? ' grande' : ''}${vista ? ' leida' : ''}${activa ? ' activa' : ''}" data-id="${esc(n.id)}">` +
      `<span class="gesto g-guardar" aria-hidden="true">${icono('guardar')}<i>${estado.guardados.has(n.id) ? 'Quitar' : 'Guardar'}</i></span>` +
      `<span class="gesto g-leida" aria-hidden="true"><i>${vista ? 'No leída' : 'Leída'}</i>${icono('ojo')}</span>` +
      `<a class="fila-cuerpo" href="${esc(urlSegura(n.url))}" draggable="false">${img}` +
      `<span class="fila-txt"><h3>${resaltar(n.titulo, q)}</h3>${texto ? `<p class="porque">${resaltar(texto, q)}</p>` : ''}${metaHtml(n, { cat })}${extra}</span></a></article>`;
  }

  const vacio = (titulo, txt, boton = '') => `<div class="vacio"><h3>${esc(titulo)}</h3><p>${esc(txt)}</p>${boton}</div>`;
  const cargandoHtml = () => `<div class="espera">${'<div><i></i><i></i><i></i></div>'.repeat(5)}</div>`;

  function avisosHtml() {
    const avisos = [...(estado.datos?.avisos || [])];
    if (estado.desdeCache && estado.datos) avisos.unshift(`Sin conexión. Estas noticias son de ${haceCuanto(estado.datos.generado)}.`);
    return avisos.length ? `<div class="aviso">${avisos.map((a) => `<p>${esc(a)}</p>`).join('')}</div>` : '';
  }

  // ================= VISTA: HOY =================
  function topDelDia() {
    const items = visibles(), mapa = new Map(items.map((n) => [n.id, n]));
    const top = (estado.datos?.resumenDia?.items || []).map((r) => ({ n: mapa.get(r.id), porque: r.porque })).filter((r) => r.n);
    return top;
  }

  function porContinuar() {
    return [...estado.historial.values()]
      .filter((h) => h.abierta && h.avance > 0.06 && h.avance < 0.9 && Date.now() - h.leidoEn < 7 * 86400e3 && estado.descargados.has(h.id))
      .sort((a, b) => b.leidoEn - a.leidoEn)[0];
  }

  function vistaHoy() {
    const d = estado.datos;
    if (!d) {
      return `<header class="cab"><div><h1>Radar</h1><p class="cab-sub">Buscando noticias</p></div></header>` +
        (estado.cargando ? cargandoHtml() : vacio('No hay noticias en este dispositivo', 'Conéctate a internet y vuelve a intentarlo.', '<button class="boton fuerte" data-accion="refrescar">Buscar noticias</button>'));
    }
    const items = visibles();
    const nuevas = items.filter(esNueva).length;
    const top = topDelDia();
    const cuenta = Object.fromEntries(ORDEN_CAT.map((k) => [k, items.filter((n) => n.categoria === k).length]));
    const sigue = porContinuar();
    const sinBajar = top.filter((r) => !estado.descargados.has(r.n.id)).length;

    let html = `<header class="cab"><div><h1>Radar</h1><p class="cab-sub">${esc(mayus(fechaLarga(d.fecha)))}. ${nuevas ? `<button class="enlace" data-accion="vernuevas">${plural(nuevas, 'nueva', 'nuevas')}</button>` : `Actualizado ${esc(haceCuanto(d.generado))}`}</p></div>
      <button class="icono" data-accion="refrescar" aria-label="Buscar noticias nuevas">${icono('refrescar')}</button></header>${avisosHtml()}`;

    html += `<section class="alcance" aria-label="Radar de noticias">
      <canvas id="alcance" tabindex="0" role="img" aria-label="Radar con ${items.length} noticias por categoría y antigüedad. Usa las flechas para recorrerlas."></canvas>
      <div class="sectores">${ORDEN_CAT.map((k) => `<button data-sector="${k}" class="c-${k}"><span>${CATEGORIAS[k]}</span><b>${cuenta[k]}</b></button>`).join('')}</div>
      <a class="eco" id="eco" href="#"></a></section>`;

    if (sigue) {
      html += `<section class="seguir"><a class="seguir-cuerpo" href="#" data-seguir="${esc(sigue.id)}"><span class="seguir-txt"><small>Sigue leyendo</small><strong>${esc(sigue.titulo)}</strong></span><span class="mono">${Math.round(sigue.avance * 100)} %</span><i style="width:${Math.round(sigue.avance * 100)}%"></i></a></section>`;
    }

    if (top.length) {
      const [primera, ...resto] = top;
      html += `<section class="bloque"><h2>Lo más importante de hoy</h2>${fila(primera.n, { grande: true, texto: primera.porque || primera.n.resumen })}
        <div class="filas">${resto.map((r) => fila(r.n, { texto: r.porque })).join('')}</div>
        <div class="acciones">${Voz.hay() ? `<button class="boton" data-accion="oirtop">${icono('escuchar')}<span>Escuchar</span></button>` : ''}
        <button class="boton" data-accion="bajartop"${sinBajar ? '' : ' disabled'}>${icono(sinBajar ? 'bajar' : 'listo')}<span>${sinBajar ? `Descargar las ${top.length}` : 'Listas sin conexión'}</span></button></div></section>`;
    }

    const ef = d.efemerides;
    if (ef?.items?.length) {
      html += `<section class="bloque"><h2>Un día como hoy</h2><ol class="efem" tabindex="0" aria-label="Efemérides">` +
        ef.items.map((e) => `<li><b>${esc(e.anio)}</b><p>${esc(e.texto)}</p></li>`).join('') +
        `</ol>${ef.fuente ? `<a class="enlace" href="${esc(urlSegura(ef.fuente))}" target="_blank" rel="noopener">Ver la fecha completa en Wikipedia</a>` : ''}</section>`;
    }

    const enTop = new Set(top.map((r) => r.n.id));
    const recientes = items.filter((n) => !enTop.has(n.id) && !leida(n.id)).slice(0, 8);
    if (recientes.length) {
      html += `<section class="bloque"><h2>Recién llegadas</h2><div class="filas">${recientes.map((n) => fila(n)).join('')}</div>
        <button class="boton ancho" data-accion="vertodas"><span>Ver las ${items.length} noticias</span></button></section>`;
    } else if (items.length) {
      html += `<section class="bloque">${vacio('Estás al día', 'Leíste todo lo que llegó. Radar busca noticias cada 3 horas.')}</section>`;
    }
    return html;
  }

  function pintarEco(n) {
    const a = $('#eco');
    if (!a) return;
    a.dataset.id = n.id; a.href = urlSegura(n.url);
    a.innerHTML = `<strong>${esc(n.titulo)}</strong>${metaHtml(n)}`;
  }

  // ================= VISTA: EXPLORAR =================
  function filtrar() {
    const { cat, q, sinLeer, fuente } = estado.filtro;
    const palabras = plano(q).split(/\s+/).filter(Boolean);
    return visibles().filter((n) => {
      if (cat === 'nuevas') { if (!esNueva(n)) return false; } else if (cat && n.categoria !== cat) return false;
      if (sinLeer && leida(n.id)) return false;
      if (fuente && n.fuente !== fuente) return false;
      if (!palabras.length) return true;
      const t = plano(`${n.titulo} ${n.resumen || ''} ${n.tituloOriginal || ''} ${n.fuente}`);
      return palabras.every((p) => t.includes(p));
    });
  }

  function vistaExplorar() {
    const f = estado.filtro;
    if (!estado.datos) return `<header class="cab"><div><h1>Explorar</h1></div></header>${cargandoHtml()}`;
    return `<div class="explorar-cab">
        <label class="buscador">${icono('buscar')}<input id="busca" type="search" enterkeyhint="search" placeholder="Buscar en las noticias" aria-label="Buscar en las noticias" value="${esc(f.q)}" autocomplete="off" autocapitalize="off"><button class="icono" data-accion="limpiarbusca" aria-label="Borrar búsqueda" ${f.q ? '' : 'hidden'}>${icono('cerrar')}</button></label>
        <div class="chips" id="chips">${chipsHtml()}</div></div>
      <div id="resultados">${resultadosHtml()}</div>`;
  }
  function chipsHtml() {
    const f = estado.filtro;
    const chip = (k, t, clase = '') => `<button class="chip ${clase}" data-cat="${k}" aria-pressed="${f.cat === k}">${t}</button>`;
    return chip('', 'Todas') + (visibles().some(esNueva) || f.cat === 'nuevas' ? chip('nuevas', 'Nuevas') : '') + ORDEN_CAT.map((k) => chip(k, CATEGORIAS[k], 'c-' + k)).join('') +
      `<button class="chip" data-accion="sinleer" aria-pressed="${f.sinLeer}">Sin leer</button>` +
      `<button class="chip" data-accion="filtrofuente" aria-pressed="${!!f.fuente}">${icono('filtro')}${f.fuente ? esc(f.fuente) : 'Fuente'}</button>`;
  }
  function resultadosHtml() {
    const lista = filtrar(), f = estado.filtro;
    if (!lista.length) {
      return vacio(f.q ? `Sin resultados para "${f.q}"` : 'No queda nada en este filtro', 'Prueba con otra palabra o quita los filtros.', '<button class="boton" data-accion="quitarfiltros">Quitar filtros</button>');
    }
    const usado = !!f.q || !!localStorageSeguro('gestos') || !('ontouchstart' in window);
    let html = usado ? '' : `<p class="pista" id="pista"><span>Desliza una noticia a la derecha para guardarla o a la izquierda para marcarla como leída.</span><button class="enlace" data-accion="pista">Entendido</button></p>`;
    let dia = null, abierto = false, grandeEn = null;
    for (const n of lista) {
      const d = nombreDia(n.fecha);
      if (d !== dia) {
        if (abierto) html += '</div></section>';
        html += `<section class="dia"><h2>${esc(d)}</h2><div class="filas">`; dia = d; abierto = true; grandeEn = null;
      }
      const grande = !f.q && grandeEn == null && !!n.imagen;
      if (grande) grandeEn = n.id;
      html += fila(n, { grande, q: f.q, texto: f.q || grande ? n.resumen : '', cat: !ORDEN_CAT.includes(f.cat) });
    }
    return html + (abierto ? '</div></section>' : '');
  }
  function pintarResultados() {
    const r = $('#resultados'), c = $('#chips');
    if (r) r.innerHTML = resultadosHtml();
    if (c) { const x = c.scrollLeft; c.innerHTML = chipsHtml(); c.scrollLeft = x; }
    const b = $('[data-accion="limpiarbusca"]'); if (b) b.hidden = !estado.filtro.q;
  }
  function localStorageSeguro(k, v) {
    try { if (v === undefined) return localStorage.getItem('radar.' + k); localStorage.setItem('radar.' + k, v); } catch {}
    return null;
  }

  // ================= VISTA: GUARDADOS =================
  function vistaGuardados() {
    const guardadas = [...estado.guardados.values()].sort((a, b) => (b.guardadoEn || 0) - (a.guardadoEn || 0));
    const historial = [...estado.historial.values()].filter((h) => h.abierta).sort((a, b) => b.leidoEn - a.leidoEn);
    const t = estado.tabGuardados;
    let html = `<header class="cab"><div><h1>Guardados</h1></div></header>
      <div class="segmentos" role="tablist"><button role="tab" data-tabg="guardadas" aria-selected="${t === 'guardadas'}">Guardadas <span class="mono">${guardadas.length}</span></button><button role="tab" data-tabg="historial" aria-selected="${t === 'historial'}">Leídas <span class="mono">${historial.length}</span></button></div>`;
    if (t === 'historial') {
      return html + (historial.length ? `<div class="filas">${historial.slice(0, 120).map((n) => fila(n, { neutra: true })).join('')}</div>` : vacio('Todavía no abriste noticias', 'Las que leas quedan aquí para volver a encontrarlas.'));
    }
    if (!guardadas.length) return html + vacio('No tienes noticias guardadas', 'Toca el marcador dentro de una noticia, o deslízala a la derecha en la lista. Se guarda con su texto completo.');
    const faltan = guardadas.filter((n) => !estado.descargados.has(n.id));
    if (faltan.length) html += `<div class="acciones"><button class="boton" data-accion="bajarguardadas">${icono('bajar')}<span>Descargar ${plural(faltan.length, 'pendiente', 'pendientes')}</span></button></div>`;
    return html + `<div class="filas">${guardadas.map((n) => fila(n, { extra: `<p class="offline ${estado.descargados.has(n.id) ? 'si' : ''}">${estado.descargados.has(n.id) ? 'Completa sin conexión' : 'Solo el resumen'}</p>` })).join('')}</div>`;
  }

  // ================= RENDER =================
  const posiciones = {};
  function render({ conservar = false } = {}) {
    const p = $('#panel'), v = estado.vista;
    const foco = document.activeElement?.id === 'busca';
    if (conservar && (foco || v === 'ajustes') && $('#vista').innerHTML) { if (v === 'explorar') pintarResultados(); return; }
    const y = conservar ? p.scrollTop : (posiciones[v] || 0);
    $('#vista').innerHTML = { hoy: vistaHoy, explorar: vistaExplorar, guardados: vistaGuardados, ajustes: vistaAjustes }[v]();
    $('#vista').dataset.vista = v;
    if (v === 'hoy' && estado.datos) Alcance.montar($('#alcance'), visibles(), new Set(topDelDia().map((r) => r.n.id)), pintarEco);
    else Alcance.vivo = false;
    if (v === 'hoy' && estado.cargando) marcarCarga(true);
    p.scrollTop = y;
    $$('#nav button').forEach((b) => { if (b.dataset.vista === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    pintarPaquete();
  }

  function mostrarVista(v) {
    posiciones[estado.vista] = $('#panel').scrollTop;
    if (estado.vista === v) posiciones[v] = 0;
    estado.vista = v;
    render();
  }
  function irA(v) {
    if (v === estado.vista) { $('#panel').scrollTo({ top: 0, behavior: calma.matches ? 'auto' : 'smooth' }); return; }
    if (v === 'hoy') return cerrarCapa('seccion');
    if (!capas.includes('seccion')) { capas.push('seccion'); history.pushState({ capa: 'seccion' }, ''); }
    mostrarVista(v);
  }

  // ================= CAPAS: el botón atrás cierra lo último que abriste =================
  const capas = [];
  let ignorarPop = 0;
  function abrirCapa(nombre) {
    if (nombre !== 'seccion') $('#' + nombre).hidden = false;
    if (!capas.includes(nombre)) { capas.push(nombre); history.pushState({ capa: nombre }, ''); }
  }
  function ocultarCapa(nombre) {
    const i = capas.indexOf(nombre);
    if (i >= 0) capas.splice(i, 1);
    if (nombre === 'seccion') return mostrarVista('hoy');
    if (nombre === 'lector') guardarPosicion(); // antes de ocultarlo: después ya no se puede medir
    $('#' + nombre).hidden = true;
    if (nombre === 'hoja') alCerrarHoja();
    if (nombre === 'lector') alCerrarLector();
  }
  function cerrarCapa(nombre = capas[capas.length - 1]) {
    if (!nombre || !capas.includes(nombre)) return;
    ocultarCapa(nombre);
    ignorarPop++;
    history.back();
  }
  window.addEventListener('popstate', () => {
    if (ignorarPop) { ignorarPop--; return; }
    const top = capas[capas.length - 1];
    if (top) ocultarCapa(top);
  });

  // ================= LECTOR =================
  const esLectorDe = (id) => !!lector.nota && lector.nota.id === id;
  const LETRAS = { serif: 'var(--serif)', sans: 'var(--sans)' };
  function lectorEstado(txt) {
    if (!lector.nota || !enCurso.has(lector.nota.id)) return;
    lector.estado = txt;
    const el = $('#lecEstado'); if (el) el.textContent = txt;
  }

  function anotarLectura(n, cambios = {}) {
    const previo = estado.historial.get(n.id) || {};
    const { texto, guardadoEn, ...nota } = n;
    const h = { ...previo, ...nota, leidoEn: Date.now(), ...cambios };
    estado.historial.set(n.id, h);
    Repo.anotar(h);
    if (estado.historial.size > MAX_HISTORIAL) {
      const viejos = [...estado.historial.values()].sort((a, b) => a.leidoEn - b.leidoEn).slice(0, estado.historial.size - MAX_HISTORIAL);
      viejos.forEach((v) => { estado.historial.delete(v.id); Repo.olvidar(v.id); });
    }
  }
  function marcarLeida(id, si) {
    const n = buscarNota(id);
    if (!n) return;
    if (si) anotarLectura(n, { abierta: !!estado.historial.get(id)?.abierta });
    else { estado.historial.delete(id); Repo.olvidar(id); }
    refrescarFilas(id);
  }
  function refrescarFilas(id) {
    $$('#panel .fila').forEach((f) => {
      if (f.dataset.id === id) {
        f.classList.toggle('leida', leida(id));
        if (leida(id)) $('.nueva', f)?.remove();
        $('.g-leida i', f).textContent = leida(id) ? 'No leída' : 'Leída';
        $('.g-guardar i', f).textContent = estado.guardados.has(id) ? 'Quitar' : 'Guardar';
      }
      f.classList.toggle('activa', lector.nota?.id === f.dataset.id);
    });
    Alcance.repintar();
  }

  function abrirLector(id, cola) {
    const n = buscarNota(id);
    if (!n || (esLectorDe(id) && !$('#lector').hidden)) return;
    if (cola) estado.cola = cola;
    guardarPosicion();
    const previa = estado.historial.get(id);
    const anterior = lector.nota?.id;
    Object.assign(lector, { nota: n, art: null, error: null, modo: 'es', estado: '', puntos: false, volver: previa?.abierta && previa.avance > 0.04 && previa.avance < 0.95 ? previa.bloque : null });
    anotarLectura(n, { abierta: true });
    abrirCapa('lector');
    pintarLector();
    $('#lector').scrollTop = 0;
    refrescarFilas(id); if (anterior) refrescarFilas(anterior);
    cargarEnLector();
  }

  function alCerrarLector() {
    const id = lector.nota?.id;
    Object.assign(lector, { nota: null, art: null, error: null, puntos: false });
    if (ancho.matches) { $('#lector').hidden = false; pintarLectorVacio(); if (id) refrescarFilas(id); } else render({ conservar: true });
  }

  function cargarEnLector(forzar = false) {
    const n = lector.nota;
    if (!n) return;
    lector.error = null;
    lector.estado = 'Abriendo';
    pintarLector();
    cargarArticulo(n, { forzar })
      .then((art) => {
        if (!esLectorDe(n.id)) return;
        const yaPintado = lector.art === art; lector.art = art;
        if (!yaPintado || necesitaTraduccion(art)) pintarLector(); else pintarBarra();
      })
      .catch((e) => {
        if (!esLectorDe(n.id)) return;
        if (lector.art) toast(e.message); else lector.error = e;
        pintarLector();
      });
  }

  function siguienteDe(id, paso = 1) {
    const cola = estado.cola.length ? estado.cola : visibles().map((n) => n.id);
    let i = cola.indexOf(id);
    for (i += paso; i >= 0 && i < cola.length; i += paso) {
      const n = buscarNota(cola[i]);
      if (n && (paso < 0 || !leida(n.id))) return n;
    }
    return paso > 0 ? visibles().find((n) => n.id !== id && !leida(n.id)) : null;
  }

  function pintarLectorVacio() {
    $('#lector').innerHTML = `<div class="lec-vacio"><h2>Elige una noticia</h2><p>Se abre aquí, completa y en español.</p>
      <dl><div><dt>J</dt><dd>siguiente</dd></div><div><dt>K</dt><dd>anterior</dd></div><div><dt>S</dt><dd>guardar</dd></div><div><dt>L</dt><dd>escuchar</dd></div><div><dt>/</dt><dd>buscar</dd></div><div><dt>R</dt><dd>actualizar</dd></div></dl></div>`;
  }

  function textoBloque(art, b, i) {
    if (lector.modo === 'es' && art.idioma === 'en') return art.tr?.[i] ?? b.x;
    return b.x;
  }
  const nombreFoto = (u) => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop()).replace(/\.\w+$/, '').replace(/[-_](\d{2,4}(x\d{2,4}|-\d{2})?|og|scaled|portada)$/gi, ''); } catch { return u; } };
  const mismaFoto = (a, b) => a === b || (nombreFoto(a).length > 7 && nombreFoto(a) === nombreFoto(b));
  function htmlBloque(art, b, i) {
    if (b.t === 'img' && lector.nota?.imagen && mismaFoto(b.src, lector.nota.imagen)) return '';
    if (b.t === 'img') return `<figure class="lec-fig"><img src="${esc(urlSegura(b.src))}" alt="${esc(b.alt)}" loading="lazy" referrerpolicy="no-referrer"></figure>`;
    const pendiente = lector.modo === 'es' && art.idioma === 'en' && art.tr?.[i] == null && estado.ajustes.groqKey && enCurso.has(art.id) ? ' pendiente' : '';
    const tag = { h: 'h2', p: 'p', li: 'li', q: 'blockquote', cap: 'p' }[b.t] || 'p';
    return `<${tag} class="lec-${b.t}${pendiente}" data-i="${i}">${esc(textoBloque(art, b, i))}</${tag}>`;
  }

  function pintarBarra() {
    const n = lector.nota, art = lector.art;
    const barra = $('#lecBarra');
    if (!n || !barra) return;
    const guardada = estado.guardados.has(n.id);
    const ingles = art && art.idioma === 'en';
    barra.innerHTML = `<button class="icono" data-lector="cerrar" aria-label="Volver">${icono(ancho.matches ? 'cerrar' : 'atras')}</button>
      <span id="lecEstado" class="lec-estado" role="status">${esc(textoEstado())}</span>
      ${ingles ? `<button class="idioma" data-lector="idioma" aria-label="Cambiar idioma: ahora en ${lector.modo === 'es' ? 'español' : 'inglés'}"><span ${lector.modo === 'es' ? 'class="si"' : ''}>ES</span><span ${lector.modo === 'en' ? 'class="si"' : ''}>EN</span></button>` : ''}
      <button class="icono aa" data-lector="texto" aria-label="Tamaño y tipo de letra">Aa</button>
      <button class="icono${guardada ? ' si' : ''}" data-guardar="${esc(n.id)}" aria-label="${guardada ? 'Quitar de guardados' : 'Guardar'}" aria-pressed="${guardada}">${icono('guardar')}</button>
      <button class="icono" data-compartir="${esc(n.id)}" aria-label="Compartir">${icono('compartir')}</button>
      <i class="avance" id="avance"></i>`;
    medirAvance();
  }

  function textoEstado() {
    const n = lector.nota, art = lector.art;
    if (lector.error) return lector.error.tipo === 'bloqueo' ? 'Solo el resumen' : 'Sin texto completo';
    if (enCurso.has(n.id)) return lector.estado;
    if (!art) return '';
    if (lector.modo === 'en') return 'Original en inglés';
    if (necesitaTraduccion(art)) return 'Falta traducir';
    const min = Math.round((art.palabras * (1 - (lector.avance || 0))) / 220);
    return lector.avance > 0.93 ? 'Terminaste' : min < 1 ? 'Menos de 1 min' : `${lector.avance > 0.04 ? 'Te quedan ' : ''}${min} min${lector.avance > 0.04 ? '' : ' de lectura'}`;
  }

  function pintarLector() {
    const n = lector.nota;
    if (!n) return;
    const art = lector.art, raiz = $('#lector');
    const ingles = art ? art.idioma === 'en' : esIngles(n);

    let cuerpo = '';
    if (art) {
      let lista = false;
      art.bloques.forEach((b, i) => {
        if (b.t === 'li' && !lista) { cuerpo += '<ul class="lec-ul">'; lista = true; }
        if (b.t !== 'li' && lista) { cuerpo += '</ul>'; lista = false; }
        cuerpo += htmlBloque(art, b, i);
      });
      if (lista) cuerpo += '</ul>';
      if (ingles && lector.modo === 'es' && necesitaTraduccion(art)) {
        if (!estado.ajustes.groqKey) cuerpo = avisoClave() + cuerpo;
        else if (!enCurso.has(n.id)) cuerpo = `<div class="lec-aviso"><p>Una parte del texto sigue en inglés.</p><button class="boton fuerte" data-lector="traducir"><span>Traducir ahora</span></button></div>${cuerpo}`;
      }
      if (art.parcial) cuerpo += `<div class="lec-aviso final"><p><strong>${esc(n.fuente)} muestra solo el comienzo.</strong> El resto es para usuarios registrados o suscriptores.</p><a class="boton" href="${esc(urlSegura(n.url))}" target="_blank" rel="noopener">${icono('fuera')}<span>Seguir en ${esc(n.fuente)}</span></a></div>`;
    } else if (lector.error) {
      cuerpo = resumenPrevio(n) + avisoError(lector.error);
    } else {
      cuerpo = resumenPrevio(n) + `<div class="espera texto"><i></i><i></i><i></i><i></i></div>`;
    }

    const conImagen = !!n.imagen;
    const sig = siguienteDe(n.id);
    const y = raiz.scrollTop, mismo = raiz.dataset.id === n.id;
    raiz.hidden = false; raiz.dataset.id = n.id;
    raiz.innerHTML = `<header class="lec-barra" id="lecBarra"></header>
      <article class="lec">
        ${conImagen ? `<img class="lec-foto" src="${esc(urlSegura(n.imagen))}" alt="" referrerpolicy="no-referrer">` : ''}
        <div class="lec-hoja">
          <p class="meta"><b class="cat c-${esc(n.categoria)}">${esc(CATEGORIAS[n.categoria] || n.categoria)}</b> <span>${esc(n.fuente)}, ${esc(haceCuanto(n.fecha))}</span></p>
          <h1>${esc(lector.modo === 'en' && n.tituloOriginal ? n.tituloOriginal : n.titulo)}</h1>
          ${art?.autor ? `<p class="lec-autor">${esc(art.autor.slice(0, 120))}</p>` : ''}
          <div class="acciones">${Voz.hay() ? `<button class="boton" data-lector="escuchar">${icono('escuchar')}<span>Escuchar</span></button>` : ''}
            ${art ? `<button class="boton" data-lector="puntos" aria-expanded="${lector.puntos}">${icono('puntos')}<span>Puntos clave</span></button>` : ''}</div>
          <div id="lecPuntos">${lector.puntos ? puntosHtml(art) : ''}</div>
          <div class="lec-cuerpo" id="lecCuerpo">${cuerpo}</div>
          <footer class="lec-pie"><p>Publicado por ${esc(n.fuente)}.${ingles ? ' Traducción automática para lectura personal.' : ''}</p>
            <a class="boton" href="${esc(urlSegura(n.url))}" target="_blank" rel="noopener">${icono('fuera')}<span>Abrir original</span></a></footer>
          ${sig ? `<section class="lec-sig"><h2>Sigue con</h2>${fila(sig)}</section>` : ''}
        </div>
      </article>`;
    pintarBarra();
    if (mismo) raiz.scrollTop = y;
    if (art && lector.volver != null) {
      const el = $(`#lecCuerpo [data-i="${lector.volver}"]`);
      lector.volver = null;
      if (el) raiz.scrollTop += el.getBoundingClientRect().top - raiz.getBoundingClientRect().top - 88;
    }
    Voz.marcar();
  }

  const resumenPrevio = (n) => (n.resumen ? `<p class="lec-resumen">${esc(n.resumen)}</p>` : '');

  function avisoClave() {
    return `<div class="lec-aviso"><p><strong>Esta noticia está en inglés.</strong> Con tu clave gratuita de Groq la lees completa en español. La clave queda solo en este dispositivo.</p>
      <button class="boton fuerte" data-lector="clave"><span>Agregar clave</span></button></div>`;
  }
  function avisoError(e) {
    if (e.tipo === 'sinclave' || e.tipo === 'clave') return avisoClave();
    const n = lector.nota, detalle = e.detalle ? `<p class="detalle">${esc(e.detalle)}</p>` : '';
    if (e.tipo === 'bloqueo') {
      const ingles = esIngles(n);
      return `<div class="lec-aviso"><p><strong>${esc(n.fuente)} no permite leer sus artículos desde otras apps.</strong> Ábrelo en tu navegador${ingles ? ', ya traducido por Google' : ''}.</p>
        <div class="acciones"><a class="boton fuerte" href="${esc(urlSegura(ingles ? urlTraducida(n.url) : n.url))}" target="_blank" rel="noopener"><span>${ingles ? 'Leer traducida' : 'Abrir en el navegador'}</span></a>
        <button class="boton" data-lector="forzar"><span>Intentar de nuevo</span></button></div>${detalle}</div>`;
    }
    return `<div class="lec-aviso"><p><strong>No se pudo descargar el texto completo.</strong> ${esc(e.message || '')}</p>
      <div class="acciones"><button class="boton fuerte" data-lector="forzar"><span>Intentar de nuevo</span></button>${e.tipo === 'pausa' ? `<a class="boton" href="${esc(urlSegura(esIngles(n) ? urlTraducida(n.url) : n.url))}" target="_blank" rel="noopener"><span>${esIngles(n) ? 'Leer traducida' : 'Abrir en el navegador'}</span></a>` : ''}</div>${detalle}</div>`;
  }

  function pintarTraducciones(art, indices) {
    if (lector.modo !== 'es') return;
    for (const i of indices) {
      const el = $(`#lecCuerpo [data-i="${i}"]`);
      if (el && art.tr[i] != null) { el.textContent = art.tr[i]; el.classList.remove('pendiente'); }
    }
  }
  function iniciarTraduccion() {
    const n = lector.nota, art = lector.art;
    if (!n || !art || !necesitaTraduccion(art)) return;
    if (!estado.ajustes.groqKey) return abrirClave();
    lector.modo = 'es';
    cargarArticulo(n, { traducirAhora: true })
      .then(() => { if (esLectorDe(n.id)) pintarLector(); })
      .catch((e) => { if (esLectorDe(n.id)) { toast(e.message); pintarLector(); } });
    pintarLector();
  }

  // ---------- avance de lectura ----------
  let marcaAvance = 0;
  function medirAvance() {
    const raiz = $('#lector'), cuerpo = $('#lecCuerpo');
    if (!lector.nota || !cuerpo) return;
    const ini = cuerpo.getBoundingClientRect().top - raiz.getBoundingClientRect().top + raiz.scrollTop, alto = cuerpo.offsetHeight;
    lector.avance = lector.art ? Math.max(0, Math.min(1, (raiz.scrollTop + raiz.clientHeight - ini) / Math.max(1, alto))) : 0;
    if (raiz.scrollTop < 40) lector.avance = 0;
    const barra = $('#avance'); if (barra) barra.style.transform = `scaleX(${lector.avance})`;
    if (lector.art && !enCurso.has(lector.nota.id)) { const el = $('#lecEstado'); if (el) el.textContent = textoEstado(); }
  }
  function guardarPosicion() {
    const n = lector.nota;
    if (!n || !lector.art || $('#lector').hidden) return;
    const borde = $('#lector').getBoundingClientRect().top + 90;
    const el = $$('#lecCuerpo [data-i]').find((x) => x.getBoundingClientRect().bottom > borde);
    anotarLectura(n, { abierta: true, avance: Math.max(0, lector.avance || 0), bloque: el ? Number(el.dataset.i) : 0 });
  }

  // ---------- puntos clave ----------
  const SYS_PUNTOS = `Eres editor de una app de noticias de ciencia, tecnología e historia para lectores de Perú.
Lee el artículo y entrega en español latinoamericano:
- "puntos": de 3 a 5 ideas principales. Cada una es una oración completa de máximo 170 caracteres, con el dato concreto (cifra, nombre, lugar o fecha) cuando el texto lo dé.
- "sentido": una oración de máximo 200 caracteres que explique qué cambia o por qué interesa.
Usa solo información del texto. No inventes ni opines. Responde SOLO con JSON: {"puntos":["..."],"sentido":"..."}`;
  function puntosHtml(art) {
    if (!art?.puntos) return `<div class="puntos espera texto"><i></i><i></i><i></i></div>`;
    return `<div class="puntos"><ul>${art.puntos.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>${art.sentido ? `<p>${esc(art.sentido)}</p>` : ''}</div>`;
  }
  async function alternarPuntos() {
    const art = lector.art, n = lector.nota;
    if (!art) return;
    if (!art.puntos && !estado.ajustes.groqKey) { toast('Los puntos clave usan tu clave de Groq'); return abrirClave(); }
    lector.puntos = !lector.puntos;
    const caja = $('#lecPuntos'), boton = $('[data-lector="puntos"]');
    boton?.setAttribute('aria-expanded', lector.puntos);
    caja.innerHTML = lector.puntos ? puntosHtml(art) : '';
    if (!lector.puntos || art.puntos) return;
    try {
      const texto = art.bloques.map((b, i) => (TIPOS_TEXTO.has(b.t) ? art.tr?.[i] ?? b.x : '')).filter(Boolean).join('\n').slice(0, 14000);
      const { res } = await groq(SYS_PUNTOS, `Título: ${n.titulo}\n\n${texto}`, { maxTokens: 2000 });
      const puntos = (Array.isArray(res?.puntos) ? res.puntos : []).map(String).filter(Boolean).slice(0, 5);
      if (!puntos.length) throw new Error('Groq no devolvió los puntos clave. Inténtalo otra vez.');
      art.puntos = puntos; art.sentido = String(res.sentido || '');
      await Repo.guardarArticulo(art);
      if (esLectorDe(n.id) && lector.puntos) $('#lecPuntos').innerHTML = puntosHtml(art);
    } catch (e) {
      if (esLectorDe(n.id)) { lector.puntos = false; $('#lecPuntos').innerHTML = ''; $('[data-lector="puntos"]')?.setAttribute('aria-expanded', 'false'); }
      toast(e.message);
    }
  }

  // ================= VOZ =================
  const Voz = (() => {
    const web = 'speechSynthesis' in window ? window.speechSynthesis : null;
    const nativo = () => PLUGINS().TextToSpeech || null;
    const PREFERIDAS = ['es-PE', 'es-MX', 'es-US', 'es-419', 'es-CO', 'es-CL', 'es-AR', 'es-ES'];
    let cola = [], i = 0, sonando = false, turno = 0, titulo = '', idNota = null, idiomaNativo = null;
    const api = { hay: () => !!(nativo() || web), activa: () => cola.length > 0 };

    const vozWeb = () => {
      const vs = web.getVoices().filter((v) => /^es/i.test(v.lang));
      for (const l of PREFERIDAS) { const v = vs.find((x) => x.lang.replace('_', '-') === l); if (v) return v; }
      return vs[0] || null;
    };
    const trozos = (t) => {
      const out = [];
      for (let o of (t.match(/[^.!?…]+[.!?…]*["”»)]*\s*/g) || [t])) {
        while (o.length > 240) { const c = o.lastIndexOf(' ', 240); out.push(o.slice(0, c > 60 ? c : 240)); o = o.slice(c > 60 ? c : 240); }
        if (out.length && (out[out.length - 1] + o).length < 180) out[out.length - 1] += o; else out.push(o);
      }
      return out.map((x) => x.trim()).filter(Boolean);
    };

    function decirWeb(t) {
      return new Promise((ok) => {
        const u = new SpeechSynthesisUtterance(t), v = vozWeb();
        if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'es-MX';
        u.rate = estado.ajustes.velocidad || 1;
        u.onend = () => ok(true); u.onerror = () => ok(false);
        web.speak(u);
      });
    }
    async function decirNativo(t) {
      const P = nativo();
      if (!idiomaNativo) {
        idiomaNativo = 'es-ES';
        try { const { languages } = await P.getSupportedLanguages(); idiomaNativo = PREFERIDAS.find((l) => languages.some((x) => x.replace('_', '-') === l)) || languages.find((x) => /^es/i.test(x)) || 'es-ES'; } catch {}
      }
      await P.speak({ text: t, lang: idiomaNativo, rate: estado.ajustes.velocidad || 1, pitch: 1, volume: 1, category: 'playback' });
      return true;
    }
    const callar = () => { turno++; try { if (nativo()) nativo().stop(); else web?.cancel(); } catch {} };

    async function bucle() {
      const mio = ++turno;
      sonando = true; pintar();
      while (i < cola.length) {
        api.marcar(true);
        for (const t of trozos(cola[i].texto)) {
          let bien = true;
          try { bien = nativo() ? await decirNativo(t) : await decirWeb(t); } catch { bien = false; }
          if (mio !== turno) return;
          if (!bien) { sonando = false; pintar(); toast('Tu dispositivo no tiene una voz en español instalada'); return; }
        }
        i++;
      }
      api.cerrar();
    }

    api.reproducir = (partes, t, id) => { callar(); cola = partes.filter((p) => p.texto); i = 0; titulo = t; idNota = id; if (cola.length) bucle(); };
    api.alternar = () => { if (sonando) { callar(); sonando = false; pintar(); } else if (cola.length) { callar(); bucle(); } };
    api.saltar = (d) => { if (!cola.length) return; callar(); i = Math.max(0, Math.min(cola.length - 1, i + d)); bucle(); };
    api.ritmo = () => {
      const r = [0.9, 1, 1.15, 1.3, 1.5], k = r.indexOf(estado.ajustes.velocidad);
      estado.ajustes.velocidad = r[(k + 1) % r.length] || 1; guardarAjustes();
      if (sonando) { callar(); bucle(); } else pintar();
    };
    api.cerrar = () => { callar(); cola = []; sonando = false; idNota = null; pintar(); api.marcar(); };
    api.marcar = (seguir = false) => {
      $$('.hablando').forEach((x) => x.classList.remove('hablando'));
      if (!cola.length || !lector.nota || lector.nota.id !== idNota || cola[i]?.i == null) return;
      const el = $(`#lecCuerpo [data-i="${cola[i].i}"]`);
      if (!el) return;
      el.classList.add('hablando');
      if (seguir) { const c = el.getBoundingClientRect(), alto = window.innerHeight; if (c.top < 90 || c.bottom > alto - 150) el.scrollIntoView({ block: 'center', behavior: calma.matches ? 'auto' : 'smooth' }); }
    };
    function pintar() {
      const el = $('#voz');
      el.hidden = !cola.length;
      document.body.classList.toggle('con-voz', !!cola.length);
      if (!cola.length) { el.innerHTML = ''; return; }
      el.innerHTML = `<span class="voz-txt">${esc(titulo)}</span>
        <button class="mono" data-voz="ritmo" aria-label="Velocidad">${String(estado.ajustes.velocidad).replace('.', ',')}×</button>
        <button class="icono" data-voz="antes" aria-label="Párrafo anterior">${icono('antes')}</button>
        <button class="icono principal" data-voz="alternar" aria-label="${sonando ? 'Pausar' : 'Reproducir'}">${icono(sonando ? 'pausa' : 'play')}</button>
        <button class="icono" data-voz="despues" aria-label="Párrafo siguiente">${icono('despues')}</button>
        <button class="icono" data-voz="cerrar" aria-label="Cerrar reproductor">${icono('cerrar')}</button>`;
    }
    if (web) web.getVoices();
    return api;
  })();

  function escucharNota() {
    const n = lector.nota, art = lector.art;
    if (!n) return;
    const partes = [{ texto: n.titulo + '.' }];
    if (art && !(art.idioma === 'en' && necesitaTraduccion(art))) {
      art.bloques.forEach((b, i) => { if (TIPOS_TEXTO.has(b.t) && b.t !== 'cap') partes.push({ texto: art.idioma === 'en' ? art.tr[i] : b.x, i }); });
    } else {
      partes.push({ texto: n.resumen || '' });
      if (art) toast(enCurso.has(n.id) ? 'Falta terminar la traducción. Escuchas el resumen.' : 'Falta traducir el texto. Escuchas el resumen.');
    }
    Voz.reproducir(partes, n.titulo, n.id);
  }
  function escucharTop() {
    const top = topDelDia();
    const partes = [{ texto: `Radar, ${fechaLarga(estado.datos.fecha)}. Lo más importante de hoy.` }];
    top.forEach((r) => partes.push({ texto: `${r.n.titulo}. ${r.n.resumen || ''} ${r.porque || ''}` }));
    Voz.reproducir(partes, 'Lo más importante de hoy', null);
  }

  // ================= GUARDAR Y COMPARTIR =================
  async function alternarGuardado(id, { deshacer = true } = {}) {
    if (estado.guardados.has(id)) {
      const n = estado.guardados.get(id);
      estado.guardados.delete(id);
      await Repo.quitar(id);
      if (deshacer) toast('Quitada de guardados', async () => { estado.guardados.set(id, n); await Repo.guardar(n); tras(id); }, 'Deshacer');
    } else {
      const base = buscarNota(id);
      if (!base) return;
      const { leidoEn, abierta, bloque, avance, ...nota } = base;
      const n = { ...nota, guardadoEn: Date.now() };
      estado.guardados.set(id, n);
      await Repo.guardar(n);
      precargarImagen(n.imagen);
      toast('Guardada');
      cargarArticulo(n, { traducirAhora: !!estado.ajustes.groqKey })
        .then(() => { if (estado.vista === 'guardados') render({ conservar: true }); })
        .catch(() => { if (!esLectorDe(id)) toast(`Guardada con el resumen. ${n.fuente} no permite descargar el texto.`); });
    }
    tras(id);
  }
  function tras(id) {
    if (estado.vista === 'guardados') render({ conservar: true }); else refrescarFilas(id);
    if (esLectorDe(id)) pintarBarra();
  }

  async function compartir(id) {
    const n = buscarNota(id);
    if (!n) return;
    const texto = `${n.titulo}\n\n${n.resumen || ''}`.trim();
    try {
      const S = PLUGINS().Share;
      if (S) await S.share({ title: n.titulo, text: texto, url: n.url, dialogTitle: 'Compartir noticia' });
      else if (navigator.share) await navigator.share({ title: n.titulo, text: texto, url: n.url });
      else { await navigator.clipboard.writeText(`${texto}\n${n.url}`); toast('Enlace copiado'); }
    } catch {}
  }

  // ================= AJUSTES =================
  const TEMAS = [['noche', 'Noche'], ['grafito', 'Grafito'], ['claro', 'Día'], ['auto', 'Automático']];
  const temaReal = () => (estado.ajustes.tema === 'auto' ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'claro' : 'noche') : estado.ajustes.tema || 'noche');
  function aplicarApariencia() {
    const t = temaReal(), raiz = document.documentElement;
    raiz.dataset.tema = t;
    raiz.style.setProperty('--escala', estado.ajustes.escala || 1);
    raiz.style.setProperty('--lectura', LETRAS[estado.ajustes.letra] || LETRAS.serif);
    raiz.classList.toggle('ios-app', !!navigator.standalone);
    $('meta[name="theme-color"]').content = getComputedStyle(raiz).getPropertyValue('--fondo').trim();
    const estilo = { style: t === 'claro' ? 'LIGHT' : 'DARK' }, P = PLUGINS();
    try { P.SystemBars?.setStyle(estilo)?.catch?.(() => {}); P.StatusBar?.setStyle(estilo)?.catch?.(() => {}); } catch {}
    Alcance.tema();
  }
  const guardarAjustes = () => Repo.set('ajustes', estado.ajustes);

  const interruptor = (clave, valor, etiqueta) => `<button class="interruptor" role="switch" aria-checked="${!!valor}" data-ajuste="${esc(clave)}" aria-label="${esc(etiqueta)}"></button>`;
  const segmento = (clave, opciones, valor) => `<div class="segmentos" role="group">${opciones.map(([v, t]) => `<button data-opcion="${clave}" data-valor="${esc(v)}" aria-pressed="${String(v) === String(valor)}">${t}</button>`).join('')}</div>`;
  const claveHtml = () => `<label class="campo"><span>Clave de Groq</span><small>Traduce las noticias en inglés y saca los puntos clave. Es gratuita, se crea en console.groq.com y queda solo en este dispositivo.</small>
      <span class="con-boton"><input id="inKey" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="gsk_…" value="${esc(estado.ajustes.groqKey)}"><button class="icono" data-accion="verclave" aria-label="Mostrar u ocultar la clave">${icono('ojo')}</button></span></label>
      <button class="boton" data-accion="probarclave"><span>Probar clave</span></button>`;
  const letraHtml = () => {
    const a = estado.ajustes;
    return `<div class="linea"><span>Tamaño</span><div class="pasos"><button data-paso="-1" aria-label="Letra más chica">A</button><output class="mono" id="outEscala">${Math.round(a.escala * 100)} %</output><button data-paso="1" class="mayor" aria-label="Letra más grande">A</button></div></div>
      <div class="linea"><span>Letra</span>${segmento('letra', [['serif', 'Con serifa'], ['sans', 'Sin serifa']], a.letra)}</div>
      <div class="linea alta"><span>Fondo</span>${segmento('tema', TEMAS, a.tema)}</div>`;
  };

  function vistaAjustes() {
    const d = estado.datos, a = estado.ajustes, fuentes = d?.fuentes || [];
    const enLista = MODELOS.some(([m]) => m === a.modelo);
    return `<header class="cab"><div><h1>Ajustes</h1></div></header>
      <section class="grupo"><h2>Traducción</h2>${claveHtml()}
        <label class="campo"><span>Modelo</span>
          <select id="inModelo">${MODELOS.map(([m, t]) => `<option value="${m}" ${a.modelo === m ? 'selected' : ''}>${t}</option>`).join('')}<option value="__otro" ${enLista ? '' : 'selected'}>Otro modelo de Groq</option></select>
          <input id="inModeloOtro" ${enLista ? 'hidden' : ''} placeholder="Identificador del modelo" value="${enLista ? '' : esc(a.modelo)}" autocapitalize="off" spellcheck="false"></label>
        <div class="linea"><span>Traducir al abrir<small>Apagado, la noticia abre en inglés y traduces con un toque.</small></span>${interruptor('autoTraducir', a.autoTraducir, 'Traducir al abrir')}</div>
      </section>
      <section class="grupo"><h2>Lectura</h2>${letraHtml()}
        <div class="linea"><span>Vibración<small>Al tocar botones, recorrer el radar y escribir.</small></span>${interruptor('vibrar', a.vibrar, 'Vibración')}</div>
      </section>
      <section class="grupo"><h2>Fuentes</h2><p class="nota">Apaga las que no quieras ver.</p>
        <ul class="fuentes">${fuentes.map((f) => {
          const oculta = a.ocultas.includes(f.nombre);
          const est = !f.ok ? 'Sin respuesta en la última búsqueda' : fuenteBloqueada(f.nombre) ? 'Solo el resumen' : `${plural(f.n, 'noticia', 'noticias')}${f.idioma === 'en' ? ', traducidas del inglés' : ''}`;
          return `<li class="linea"><span>${esc(f.nombre)}<small class="${f.ok ? '' : 'mal'}">${est}</small></span>${interruptor('fuente:' + f.nombre, !oculta, f.nombre)}</li>`;
        }).join('')}</ul>
        <div class="linea"><span>Volver a intentar el texto completo<small>Borra lo aprendido sobre las fuentes que lo bloquean.</small></span><button class="boton" data-accion="desbloquear"><span>Reiniciar</span></button></div>
      </section>
      <section class="grupo"><h2>En este dispositivo</h2>
        <div class="linea"><span>Noticias descargadas<small id="espacio">${plural(estado.descargados.size, 'noticia', 'noticias')} con texto completo</small></span><button class="boton" data-accion="limpiar"><span>Borrar</span></button></div>
        <div class="linea"><span>Historial de lectura<small>Las guardadas no se tocan.</small></span><button class="boton" data-accion="borrarhistorial"><span>Borrar</span></button></div>
        ${NATIVO ? '' : `<label class="campo"><span>Proxy propio</span><small>Opcional. Sin él, la versión web descarga los artículos con el lector Jina.</small><input id="inProxy" type="url" autocapitalize="off" spellcheck="false" placeholder="https://radar-proxy.tu-usuario.workers.dev/?k=…" value="${esc(a.proxy)}"></label>`}
        <div class="linea"><span>Radar ${esc(CONFIG.version || '2.0.0')}<small>${d ? `Noticias de las ${esc(horaCorta(d.generado))}. Se buscan cada 3 horas.` : 'Sin datos todavía'}</small></span><button class="boton" data-accion="recargar"><span>Reabrir</span></button></div>
      </section>`;
  }
  async function medirEspacio() {
    try {
      const { usage } = await navigator.storage.estimate();
      const el = $('#espacio');
      if (el && usage) el.textContent = `${plural(estado.descargados.size, 'noticia', 'noticias')} con texto completo, ${(usage / 1048576).toFixed(1).replace('.', ',')} MB`;
    } catch {}
  }

  function abrirHoja(titulo, html) {
    $('#hojaPanel').innerHTML = `<header><h2>${esc(titulo)}</h2><button class="icono" data-cerrar aria-label="Cerrar">${icono('cerrar')}</button></header>${html}`;
    $('#hojaPanel').setAttribute('aria-label', titulo);
    abrirCapa('hoja');
  }
  const abrirClave = () => abrirHoja('Traducir al español', claveHtml());
  const abrirLetra = () => abrirHoja('Texto', letraHtml());
  function abrirFuentes() {
    const c = new Map();
    visibles().forEach((n) => c.set(n.fuente, (c.get(n.fuente) || 0) + 1));
    abrirHoja('Fuente', `<div class="opciones"><button data-fuente="" aria-pressed="${!estado.filtro.fuente}">Todas<span class="mono">${visibles().length}</span></button>${[...c].sort((a, b) => a[0].localeCompare(b[0], 'es')).map(([f, n]) => `<button data-fuente="${esc(f)}" aria-pressed="${estado.filtro.fuente === f}">${esc(f)}<span class="mono">${n}</span></button>`).join('')}</div>`);
  }
  function alCerrarHoja() {
    if (!lector.nota) return;
    if (lector.art && necesitaTraduccion(lector.art) && estado.ajustes.groqKey && !enCurso.has(lector.nota.id) && estado.ajustes.autoTraducir) iniciarTraduccion();
    else if (lector.error && lector.error.tipo !== 'bloqueo') cargarEnLector();
  }

  function leerCampos() {
    const k = $$('#inKey').pop(); if (k) estado.ajustes.groqKey = k.value.trim();
    const sel = $('#inModelo'), otro = $('#inModeloOtro');
    if (sel) estado.ajustes.modelo = sel.value === '__otro' ? (otro.value.trim() || MODELOS[0][0]) : sel.value;
    const px = $('#inProxy'); if (px) estado.ajustes.proxy = px.value.trim();
    guardarAjustes();
  }

  // ================= ACCIONES =================
  const ACCIONES = {
    refrescar: () => descargar(),
    vertodas: () => { estado.filtro = { cat: '', q: '', sinLeer: false, fuente: '' }; irA('explorar'); },
    vernuevas: () => { estado.filtro = { cat: 'nuevas', q: '', sinLeer: false, fuente: '' }; irA('explorar'); },
    oirtop: escucharTop,
    bajartop: () => descargarPaquete(topDelDia().map((r) => r.n), 'bajartop'),
    bajarguardadas: () => descargarPaquete([...estado.guardados.values()], 'bajarguardadas'),
    sinleer: () => { estado.filtro.sinLeer = !estado.filtro.sinLeer; pintarResultados(); },
    filtrofuente: abrirFuentes,
    limpiarbusca: () => { estado.filtro.q = ''; const b = $('#busca'); b.value = ''; b.focus(); pintarResultados(); },
    quitarfiltros: () => { estado.filtro = { cat: '', q: '', sinLeer: false, fuente: '' }; const b = $('#busca'); if (b) b.value = ''; pintarResultados(); },
    pista: () => { localStorageSeguro('gestos', '1'); $('#pista')?.remove(); },
    recargar: () => location.reload(),
    verclave: () => { const k = $$('#inKey').pop(); k.type = k.type === 'password' ? 'text' : 'password'; },
    desbloquear: async () => { estado.lecturaFuentes = {}; await Repo.set('lecturaFuentes', {}); toast('Se volverá a intentar con todas las fuentes'); render({ conservar: false }); },
    borrarhistorial: async () => { estado.historial.clear(); await Repo.vaciarHistorial(); toast('Historial borrado'); Alcance.repintar(); },
    limpiar: async () => {
      let n = 0;
      for (const id of await Repo.idsArticulos()) if (!estado.guardados.has(id)) { await Repo.borrarArticulo(id); n++; }
      toast(`${plural(n, 'noticia borrada', 'noticias borradas')} de este dispositivo`); medirEspacio();
    },
    probarclave: async (b) => {
      leerCampos();
      const t = $('span', b); b.disabled = true; t.textContent = 'Probando';
      try { await groq('Responde solo JSON.', 'Traduce al español el arreglo ["Hello world"] y responde {"t":["..."]}', { maxTokens: 300 }); toast('La clave funciona'); if (capas.includes('hoja')) cerrarCapa('hoja'); } catch (e) { toast(e.message); }
      b.disabled = false; t.textContent = 'Probar clave';
    },
  };
  const LECTOR = {
    cerrar: () => cerrarCapa('lector'),
    idioma: () => { lector.modo = lector.modo === 'es' ? 'en' : 'es'; pintarLector(); },
    texto: abrirLetra,
    clave: abrirClave,
    traducir: iniciarTraduccion,
    forzar: () => cargarEnLector(true),
    escuchar: escucharNota,
    puntos: alternarPuntos,
  };

  function elegirOpcion(b) {
    const { opcion, valor } = b.dataset;
    estado.ajustes[opcion] = valor; guardarAjustes(); aplicarApariencia();
    $$(`[data-opcion="${opcion}"]`).forEach((x) => x.setAttribute('aria-pressed', x.dataset.valor === valor));
  }
  function cambiarEscala(d) {
    const e = Math.round((estado.ajustes.escala + d * 0.1) * 10) / 10;
    estado.ajustes.escala = Math.max(0.8, Math.min(1.6, e)); guardarAjustes(); aplicarApariencia();
    $$('#outEscala').forEach((o) => { o.textContent = `${Math.round(estado.ajustes.escala * 100)} %`; });
  }
  function alternarAjuste(b) {
    const k = b.dataset.ajuste, si = b.getAttribute('aria-checked') !== 'true';
    if (k.startsWith('fuente:')) {
      const f = k.slice(7);
      estado.ajustes.ocultas = si ? estado.ajustes.ocultas.filter((x) => x !== f) : [...estado.ajustes.ocultas, f];
    } else estado.ajustes[k] = si;
    b.setAttribute('aria-checked', si); guardarAjustes();
    if (k === 'vibrar' && si) tic(20);
  }

  // ================= EVENTOS =================
  let finGesto = 0;
  document.addEventListener('click', (e) => {
    const t = e.target;
    const tocable = t.closest('button, a');
    if (tocable && !t.closest('#alcance')) tic();
    if (Date.now() - finGesto < 350 && t.closest('.fila')) { e.preventDefault(); return; }

    if (t.closest('[data-cerrar]')) return cerrarCapa('hoja');
    let b;
    if ((b = t.closest('#nav button'))) return irA(b.dataset.vista);
    if ((b = t.closest('[data-accion]'))) return ACCIONES[b.dataset.accion]?.(b);
    if ((b = t.closest('[data-lector]'))) return LECTOR[b.dataset.lector]?.(b);
    if ((b = t.closest('[data-voz]'))) { const v = b.dataset.voz; return v === 'antes' ? Voz.saltar(-1) : v === 'despues' ? Voz.saltar(1) : Voz[v](); }
    if ((b = t.closest('[data-guardar]'))) return alternarGuardado(b.dataset.guardar);
    if ((b = t.closest('[data-compartir]'))) return compartir(b.dataset.compartir);
    if ((b = t.closest('[data-ajuste]'))) return alternarAjuste(b);
    if ((b = t.closest('[data-opcion]'))) return elegirOpcion(b);
    if ((b = t.closest('[data-paso]'))) return cambiarEscala(Number(b.dataset.paso));
    if ((b = t.closest('[data-sector]'))) { estado.filtro = { cat: b.dataset.sector, q: '', sinLeer: false, fuente: '' }; return irA('explorar'); }
    if ((b = t.closest('[data-cat]'))) { estado.filtro.cat = b.dataset.cat; $('#panel').scrollTop = 0; return pintarResultados(); }
    if ((b = t.closest('[data-fuente]'))) { estado.filtro.fuente = b.dataset.fuente; cerrarCapa('hoja'); return pintarResultados(); }
    if ((b = t.closest('[data-tabg]'))) { estado.tabGuardados = b.dataset.tabg; return render(); }
    if ((b = t.closest('[data-seguir]'))) { e.preventDefault(); return abrirLector(b.dataset.seguir, visibles().map((n) => n.id)); }
    if ((b = t.closest('#eco'))) { e.preventDefault(); if (b.dataset.id) abrirLector(b.dataset.id, visibles().map((n) => n.id)); return; }
    if ((b = t.closest('.fila'))) {
      if (e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      abrirLector(b.dataset.id, b.closest('#lector') ? null : $$('#panel .fila').map((f) => f.dataset.id));
    }
  });

  // imágenes que no cargan: se quita el hueco
  document.addEventListener('error', (e) => {
    const im = e.target;
    if (im.tagName !== 'IMG') return;
    const f = im.closest('.fila');
    if (f && im.closest('.fila-img')) { im.closest('.fila-img').remove(); f.classList.remove('grande'); } else if (im.closest('.lec-fig')) im.closest('.lec-fig').remove(); else if (im.classList.contains('lec-foto')) im.remove();
  }, true);

  // íconos, retratos y carteles que pasaron el filtro por su dirección
  document.addEventListener('load', (e) => {
    const im = e.target;
    if (im.tagName !== 'IMG' || !im.closest('.lec-fig')) return;
    const { naturalWidth: w, naturalHeight: h } = im;
    if (w && (w < 220 || h < 110 || w / h > 3)) im.closest('.lec-fig').remove();
  }, true);

  let buscaT;
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.matches('input, textarea')) tic(4);
    if (t.id === 'busca') { estado.filtro.q = t.value; clearTimeout(buscaT); buscaT = setTimeout(() => { pintarResultados(); $('#panel').scrollTop = 0; }, 120); return; }
    if (t.id === 'inModelo') $('#inModeloOtro').hidden = t.value !== '__otro';
    if (/^in(Key|Modelo|ModeloOtro|Proxy)$/.test(t.id)) leerCampos();
  });
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select, textarea')) { if (e.key === 'Enter' || e.key === 'Escape') e.target.blur(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') { if (capas.length) cerrarCapa(); return; }
    const k = e.key.toLowerCase(), id = lector.nota?.id;
    if (k === 'j' || k === 'k') {
      if (!id && estado.cola.length === 0) estado.cola = $$('#panel .fila').map((f) => f.dataset.id);
      const n = id ? siguienteDe(id, k === 'j' ? 1 : -1) : buscarNota(estado.cola[0]);
      if (n) { abrirLector(n.id); $(`#panel .fila[data-id="${n.id}"]`)?.scrollIntoView({ block: 'nearest' }); }
    } else if (k === 's' && id) alternarGuardado(id);
    else if (k === 'l' && id) { if (Voz.activa()) Voz.alternar(); else if (Voz.hay()) escucharNota(); } else if (k === 'r') descargar();
    else if (k === '/') { e.preventDefault(); if (estado.vista !== 'explorar') irA('explorar'); $('#busca')?.focus(); }
  });

  // ---------- gestos: deslizar una noticia ----------
  (() => {
    const panel = $('#panel');
    let g = null;
    panel.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      const f = e.target.closest('.fila');
      if (f) g = { f, c: $('.fila-cuerpo', f), x: e.clientX, y: e.clientY, dx: 0, activo: false, listo: false };
    });
    panel.addEventListener('pointermove', (e) => {
      if (!g) return;
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (!g.activo) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { g = null; return; }
        if (Math.abs(dx) < 14 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
        g.activo = true; g.f.classList.add('deslizando');
        try { g.f.setPointerCapture(e.pointerId); } catch {}
      }
      const m = 116; g.dx = Math.abs(dx) > m ? Math.sign(dx) * (m + (Math.abs(dx) - m) * 0.25) : dx;
      g.c.style.transform = `translateX(${g.dx}px)`;
      g.f.dataset.lado = g.dx > 0 ? 'guardar' : 'leida';
      const listo = Math.abs(g.dx) > 84;
      if (listo !== g.listo) { g.listo = listo; g.f.classList.toggle('listo', listo); if (listo) tic(14); }
    });
    const soltar = (e) => {
      if (!g) return;
      const { f, c, dx, activo, listo } = g; g = null;
      if (!activo) return;
      finGesto = Date.now();
      c.style.transform = ''; f.classList.remove('deslizando', 'listo');
      if (listo && e.type === 'pointerup') {
        localStorageSeguro('gestos', '1');
        if (dx > 0) alternarGuardado(f.dataset.id);
        else { const id = f.dataset.id, si = !leida(id); marcarLeida(id, si); toast(si ? 'Marcada como leída' : 'Marcada como no leída', () => marcarLeida(id, !si), 'Deshacer'); }
      }
    };
    panel.addEventListener('pointerup', soltar);
    panel.addEventListener('pointercancel', soltar);

    // tirar hacia abajo para actualizar
    let t = null; const v = $('#vista'), aviso = $('#tirar');
    panel.addEventListener('touchstart', (e) => { t = panel.scrollTop <= 0 && e.touches.length === 1 && estado.vista !== 'ajustes' && !e.target.closest('#alcance, .efem') ? { y: e.touches[0].clientY, x: e.touches[0].clientX, d: 0 } : null; }, { passive: true });
    panel.addEventListener('touchmove', (e) => {
      if (!t) return;
      const d = e.touches[0].clientY - t.y;
      if (d <= 0 || panel.scrollTop > 0 || Math.abs(e.touches[0].clientX - t.x) > d) { if (t.d) { v.style.transform = ''; aviso.className = 'tirar'; } t.d = 0; return; }
      t.d = Math.min(110, d * 0.45);
      v.style.transform = `translateY(${t.d}px)`;
      const listo = t.d > 62;
      if (listo && !aviso.classList.contains('listo')) tic(12);
      aviso.className = `tirar visible${listo ? ' listo' : ''}`;
      $('span', aviso).textContent = listo ? 'Suelta para actualizar' : 'Tira para actualizar';
    }, { passive: true });
    const fin = () => { if (!t) return; const listo = t.d > 62; t = null; v.classList.add('volviendo'); v.style.transform = ''; aviso.className = 'tirar'; setTimeout(() => v.classList.remove('volviendo'), 260); if (listo) descargar(); };
    panel.addEventListener('touchend', fin); panel.addEventListener('touchcancel', fin);
  })();

  let avanceRaf = 0;
  $('#lector').addEventListener('scroll', () => {
    if (!avanceRaf) avanceRaf = requestAnimationFrame(() => { avanceRaf = 0; medirAvance(); });
    clearTimeout(marcaAvance); marcaAvance = setTimeout(guardarPosicion, 700);
  }, { passive: true });

  window.addEventListener('online', () => descargar({ silencioso: true }));
  window.addEventListener('offline', () => toast('Sin conexión. Puedes leer lo descargado.'));
  ancho.addEventListener('change', () => { if (!lector.nota) { $('#lector').hidden = !ancho.matches; if (ancho.matches) pintarLectorVacio(); } else pintarBarra(); });
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (estado.ajustes.tema === 'auto') aplicarApariencia(); });
  let ocultaDesde = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { ocultaDesde = Date.now(); guardarPosicion(); if (estado.datos) Repo.set('ultimaVisita', ocultaDesde); return; }
    if (Date.now() - estado.ultimaDescarga > REFRESCO_AUTO_MS) { if (ocultaDesde) estado.ultimaVisita = ocultaDesde; descargar({ silencioso: true }); }
  });

  // ---------- service worker (solo en la web; el APK ya lleva la app adentro) ----------
  if (!NATIVO && 'serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').then((reg) => {
        reg.addEventListener('updatefound', () => {
          const nuevo = reg.installing;
          nuevo && nuevo.addEventListener('statechange', () => {
            if (nuevo.state === 'installed' && navigator.serviceWorker.controller) toast('Hay una versión nueva de Radar', () => location.reload(), 'Usarla');
          });
        });
      }).catch(() => {});
    });
  }

  // ================= ARRANQUE =================
  (async () => {
    history.replaceState(null, '');
    const [datos, ajustes, ultimaVisita, guardados, historial, descargados, lecturaFuentes] = await Promise.all([
      Repo.get('datos'), Repo.get('ajustes'), Repo.get('ultimaVisita'), Repo.guardados(), Repo.historial(), Repo.idsArticulos(), Repo.get('lecturaFuentes'),
    ]);
    if (ajustes) estado.ajustes = { ...estado.ajustes, ...ajustes };
    estado.lecturaFuentes = lecturaFuentes || {};
    estado.ultimaVisita = ultimaVisita || 0;
    for (const g of guardados || []) estado.guardados.set(g.id, g);
    for (const x of historial || []) estado.historial.set(x.id, x);
    estado.descargados = new Set(descargados || []);
    aplicarApariencia();
    if (ancho.matches) { $('#lector').hidden = false; pintarLectorVacio(); }
    if (datos) estado.datos = datos;
    estado.cargando = false;
    const bajada = descargar({ silencioso: true });
    render();
    await bajada;
    Repo.set('ultimaVisita', Date.now());
    podarArticulos();
    document.fonts?.ready.then(() => Alcance.repintar());
  })();
})();
