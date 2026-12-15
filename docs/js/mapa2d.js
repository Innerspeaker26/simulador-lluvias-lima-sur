// Mapa 2D (planta) de resultados: cada manzana pintada según el nivel de agua que alcanzó en la simulación,
// con el nivel de riesgo del CENEPRED como contorno de color. En el 2D no se simula: se lee el tirante máximo
// acumulado al entrar (o al pulsar «Actualizar»).
//
// · Fondo: teselas en gris claro (Esri Light Gray Canvas, o CARTO Positron con clave), reproyectadas a la planta UTM 18S.
// · Nivel de agua de una manzana = tirante máximo simulado dentro de ella o a menos de 8 m de su borde
//   (su frente de calle), leído en la rejilla de 15 m. Se pintan las de 10 cm o más.
import { dentroPoligono, distLinea } from './capas.js';
import { aUTM, deUTM } from './utm.js';

export const AFECTACION = [
  { k: 'Sin afectación', min: -Infinity, color: null },
  { k: 'Baja', min: 0.10, color: '#9ecae1', rango: '10–25 cm' },
  { k: 'Media', min: 0.25, color: '#4292c6', rango: '25–50 cm' },
  { k: 'Alta', min: 0.50, color: '#08519c', rango: '0,5–1 m' },
  { k: 'Muy alta', min: 1.00, color: '#3f007d', rango: '> 1 m' },
];
const claseAfe = (d) => { let k = 0; for (let i = 1; i < AFECTACION.length; i++) if (d >= AFECTACION[i].min) k = i; return k; };
export const RIESGO = ['Muy alto', 'Alto', 'Medio', 'Bajo'];
// Mapas base en teselas (Web Mercator), ya en gris claro: no necesitan filtro.
// · Esri World Light Gray Canvas: sin clave (fondo y, encima, la capa de nombres). Detalle hasta z16.
// · CARTO Positron: desde 2026 pide una clave gratuita (carto.com/basemaps/apikey); sin ella devuelve
//   teselas con la marca «API KEY REQUIRED». La clave se guarda en este navegador (localStorage 'cartoKey').
const ESRI = 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/';
const clave = () => { try { return localStorage.getItem('cartoKey') || ''; } catch (e) { return ''; } };
const BASES = {
  esri: { capas: [(z, x, y) => `${ESRI}World_Light_Gray_Base/MapServer/tile/${z}/${y}/${x}`, (z, x, y) => `${ESRI}World_Light_Gray_Reference/MapServer/tile/${z}/${y}/${x}`], max: 16 },
  carto: { capas: [(z, x, y) => `https://basemaps.cartocdn.com/rastertiles/light_all/${z}/${x}/${y}.png?key=${encodeURIComponent(clave())}`], max: 20, clave: true },
  osm: { capas: [(z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`], max: 19 },
};
export const teselado = (fondo) => fondo in BASES;
export const necesitaClave = (fondo) => !!(BASES[fondo] && BASES[fondo].clave) && !clave();
const COS_LAT = Math.cos(-12.18 * Math.PI / 180);
const BUFFER = 8;                                  // m alrededor de la manzana (frente de calle)
const fmt = (v, d = 0) => v.toLocaleString('es-PE', { minimumFractionDigits: d, maximumFractionDigits: d });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class Mapa2D {
  /** ctx: { meta, img, hidro, capas, canvas, popup, tiempo() -> s, alCambiar(), margen() -> {izq, der} } */
  constructor(ctx) {
    Object.assign(this, ctx);
    const m = this.meta;
    this.W = m.W; this.H = m.H; this.C = m.celda; this.Wm = m.W * m.celda; this.Hm = m.H * m.celda;
    this.fondo = clave() ? 'carto' : 'esri';        // esri · carto · osm · sat · no
    this.verManzanas = true;
    this.distritosOff = new Set();                  // filtro de distrito de la barra de nivel de agua
    this.teselas = new Map();
    this.k = 0.1; this.tx = 0; this.ty = 0; this.activo = false; this.sel = null;
    this.calculado = null;                          // tiempo simulado del último cálculo de afectación
    this.g = this.canvas.getContext('2d');
    this.eventos();
  }

  /** Capas que usa: { manzanas, riesgo, bypass, susc, limites: [] } (objetos de Capas). */
  usar(c) {
    Object.assign(this, c);
    const caminos = (cap) => { if (cap) for (const r of cap.rasgos) if (!r.path) r.path = camino(r); };
    caminos(this.manzanas); caminos(this.riesgo); (this.limites || []).forEach(caminos);
    // una sola lista de manzanas: las de riesgo reemplazan a su gemela INEI (mismo código de manzana)
    const deRiesgo = new Set(this.riesgo ? this.riesgo.rasgos.map((r) => r.props.manzana) : []);
    if (this.riesgo) for (const r of this.riesgo.rasgos) r.esRiesgo = true;
    this.bloques = [...(this.riesgo ? this.riesgo.rasgos : []), ...(this.manzanas ? this.manzanas.rasgos.filter((r) => !deRiesgo.has(r.props.id)) : [])];
  }

  abrir() { this.activo = true; this.canvas.hidden = false; this.ajustar(); if (this.calculado == null || this.tiempo() !== this.calculado) this.calcular(); this.agrupar(); this.dibujar(); }
  cerrar() { this.activo = false; this.canvas.hidden = true; this.popup.hidden = true; }

  ajustar(encuadrar) {
    const dpr = Math.min(2, devicePixelRatio || 1), w = innerWidth, h = innerHeight;
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr); this.dpr = dpr;
    if (encuadrar || !this.encuadrado) {
      // deja libres las barras de la izquierda (simulación) y la derecha (CENEPRED)
      const m = this.margen ? this.margen() : { izq: 0, der: 0 }, izq = m.izq, ancho = w - izq - m.der - 30, alto = h - 40;
      this.k = Math.min(ancho / this.Wm, alto / this.Hm);
      this.tx = izq + (ancho - this.Wm * this.k) / 2 + 15; this.ty = (h - this.Hm * this.k) / 2;
      this.encuadrado = this.k > 0;                     // ventana demasiado angosta: se vuelve a encuadrar al crecer
    }
  }

  // ------------------------------------------------------------------ afectación por manzana
  /** Celdas (15 m) que toca cada manzana con su frente de 8 m. Se calcula una vez, en tandas, sin bloquear. */
  async prepararCeldas(avance) {
    if (this.celdasListas) return;
    if (this.preparando) return this.preparando;
    const W = this.W, H = this.H, C = this.C;
    const todas = this.bloques;
    this.preparando = (async () => {
      const buf = [];
      for (let n = 0; n < todas.length; n++) {
        const r = todas[n], [x0, y0, x1, y1] = r.bbox;
        const c0 = Math.max(0, Math.floor((x0 - BUFFER) / C)), c1 = Math.min(W - 1, Math.floor((x1 + BUFFER) / C));
        const f0 = Math.max(0, Math.floor((y0 - BUFFER) / C)), f1 = Math.min(H - 1, Math.floor((y1 + BUFFER) / C));
        buf.length = 0;
        const pols = r.partes.filter((p) => p.t === 'pol');
        for (let f = f0; f <= f1; f++) for (let c = c0; c <= c1; c++) {
          const x = (c + 0.5) * C, y = (f + 0.5) * C;
          if (pols.some((p) => dentroPoligono(x, y, p.anillos) || p.anillos.some((a) => distLinea(x, y, a) <= BUFFER))) buf.push(f * W + c);
        }
        if (!buf.length) {                          // manzana menor que una celda: la celda de su centro
          const c = Math.min(W - 1, Math.max(0, Math.floor((x0 + x1) / 2 / C))), f = Math.min(H - 1, Math.max(0, Math.floor((y0 + y1) / 2 / C)));
          buf.push(f * W + c);
        }
        r.celdas = Int32Array.from(buf);
        if (n % 1500 === 1499) { if (avance) avance(n / todas.length); await new Promise((ok) => setTimeout(ok, 0)); }
      }
      this.celdasListas = true;
    })();
    return this.preparando;
  }

  async calcular() {
    if (!this.celdasListas) { await this.prepararCeldas((f) => this.alCambiar && this.alCambiar(`Preparando las manzanas… ${Math.round(f * 100)} %`)); }
    const d = this.hidro.rejilla(3), W = this.W, H = this.H;
    for (const r of this.bloques) {
      let mx = 0; const cs = r.celdas;
      for (let i = 0; i < cs.length; i++) if (d[cs[i]] > mx) mx = d[cs[i]];
      r.afe = mx; r.afeK = claseAfe(mx);
    }
    this.calculado = this.tiempo();
    this.agrupar(); this.dibujar();
    if (this.alCambiar) this.alCambiar();
  }

  /** Conexiones de agua por manzana ({ manzanas: { clave: [conexiones, unidades de uso, domésticas] } }). */
  ponerConexiones(cx) {
    this.cx = cx;
    for (const r of this.bloques || []) r.cx = cx.manzanas[r.esRiesgo ? r.props.manzana : r.props.id] || null;
  }
  enFiltro(r) { return !this.distritosOff.has(r.props.distrito); }

  /** Manzana con nivel de riesgo visible y que pasa los filtros del CENEPRED. */
  conRiesgo(r) { return !!r.esRiesgo && this.capas.ve2d(this.riesgo) && this.capas.pasa(this.riesgo, r); }

  /** Caminos agrupados: relleno por nivel de agua y contorno por nivel de riesgo. */
  agrupar() {
    const add = (m, col, r) => { if (!m.has(col)) m.set(col, new Path2D()); m.get(col).addPath(r.path); };
    const gA = new Map(), gR = new Map(), contorno = new Path2D();
    // KPI por nivel de agua (dentro del filtro de distritos): manzanas, conexiones y unidades de uso
    const kpi = AFECTACION.map(() => ({ mz: 0, cx: 0, udu: 0 }));
    for (const r of this.bloques || []) {
      if (this.conRiesgo(r)) add(gR, this.capas.colorDe(this.riesgo, r), r);
      if (!this.enFiltro(r)) continue;
      const c = kpi[r.afeK || 0]; c.mz++;
      if (r.cx) { c.cx += r.cx[0]; c.udu += r.cx[1]; }
      if (r.afeK > 0) { add(gA, AFECTACION[r.afeK].color, r); contorno.addPath(r.path); }
    }
    const sum = (k, desde = 0) => kpi.slice(desde).reduce((a, c) => a + c[k], 0);
    Object.assign(this, { gAfe: gA, gRiesgo: gR, contorno, kpi, cuentaAfe: kpi.map((c) => c.mz), nAfectadas: sum('mz', 1),
      total: { mz: sum('mz'), cx: sum('cx'), udu: sum('udu'), mzAf: sum('mz', 1), cxAf: sum('cx', 1), uduAf: sum('udu', 1) } });
  }

  // ------------------------------------------------------------------ dibujo
  dibujar() {
    if (!this.activo) return;
    if (this.pend) return;
    // requestAnimationFrame no corre con la pestaña oculta: un temporizador asegura el redibujo
    const ya = () => { if (!this.pend) return; cancelAnimationFrame(this.pend); clearTimeout(this.pendT); this.pend = 0; this.pintar(); };
    this.pend = requestAnimationFrame(ya); this.pendT = setTimeout(ya, 250);
  }

  pintar() {
    const g = this.g, k = this.k, dpr = this.dpr;
    if (!(k > 0) || !this.canvas.width) return;       // panel oculto o sin tamaño: nada que pintar
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#eef0f2'; g.fillRect(0, 0, this.canvas.width, this.canvas.height);
    g.setTransform(k * dpr, 0, 0, k * dpr, this.tx * dpr, this.ty * dpr);
    const px = 1 / k;                                 // 1 píxel de pantalla en metros
    if (BASES[this.fondo] && !necesitaClave(this.fondo)) this.pintarTeselas(g);
    else if (this.fondo === 'sat') {
      g.filter = 'grayscale(1) brightness(1.12) contrast(.85)'; g.globalAlpha = 0.8;
      g.drawImage(this.img, 0, 0, this.Wm, this.Hm); g.filter = 'none'; g.globalAlpha = 1;
    }
    g.imageSmoothingEnabled = false;
    if (this.susc && this.capas.ve2d(this.susc)) { g.globalAlpha = this.susc.relleno; g.drawImage(this.susc.raster.cv, 0, 0, this.Wm, this.Hm); g.globalAlpha = 1; }
    g.imageSmoothingEnabled = true;
    g.lineJoin = 'round';
    // 1) manzanas con agua: relleno según el nivel alcanzado y contorno blanco discontinuo (con halo oscuro)
    if (this.verManzanas) {
      g.globalAlpha = 0.85;
      for (const [col, p] of this.gAfe || []) { g.fillStyle = col; g.fill(p, 'evenodd'); }
      g.globalAlpha = 1;
      if (this.contorno && k > 0.06) {
        const w = (k > 0.5 ? 1.3 : 0.9) * px;
        g.strokeStyle = 'rgba(20,30,40,.5)'; g.lineWidth = w * 2.4; g.stroke(this.contorno);
        g.strokeStyle = '#fff'; g.lineWidth = w; g.setLineDash([4 * px, 3 * px]); g.stroke(this.contorno); g.setLineDash([]);
      }
    }
    // 2) nivel de riesgo del CENEPRED: contorno de color (sobre un trazo oscuro, para que el amarillo se lea)
    if (this.gRiesgo && this.gRiesgo.size) {
      const w = (k > 0.3 ? 2.2 : 1.4) * px;
      g.strokeStyle = 'rgba(30,30,30,.55)'; g.lineWidth = w + 1.6 * px;
      for (const [, p] of this.gRiesgo) g.stroke(p);
      g.lineWidth = w;
      for (const [col, p] of this.gRiesgo) { g.strokeStyle = col; g.stroke(p); }
    }
    // límites distritales
    for (const L of this.limites || []) {
      if (!L.visible) continue;
      g.strokeStyle = L.color; g.lineWidth = 2.5 * px;
      for (const r of L.rasgos) g.stroke(r.path);
    }
    // selección
    if (this.sel && this.sel.path) { g.strokeStyle = '#111'; g.lineWidth = 2.5 * px; g.stroke(this.sel.path); g.strokeStyle = '#fff'; g.lineWidth = 1 * px; g.stroke(this.sel.path); }
    // bypass
    if (this.bypass && this.capas.ve2d(this.bypass)) {
      for (const r of this.bypass.rasgos) {
        if (!this.capas.pasa(this.bypass, r)) continue;
        for (const p of r.partes) {
          if (p.t !== 'pto') continue;
          g.beginPath(); g.arc(p.p[0], p.p[1], 7 * px, 0, Math.PI * 2);
          g.fillStyle = this.capas.colorDe(this.bypass, r); g.fill();
          g.lineWidth = 2 * px; g.strokeStyle = '#fff'; g.stroke();
          g.fillStyle = '#fff'; g.font = `600 ${9 * px}px system-ui`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('B', p.p[0], p.p[1] + 0.5 * px);
        }
      }
    }
    // escala
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const objetivo = 120 / k, pot = 10 ** Math.floor(Math.log10(objetivo)), paso = [1, 2, 5].map((m) => m * pot).filter((v) => v <= objetivo).pop() || pot;
    const mg = this.margen ? this.margen() : { izq: 0 }, L = paso * k, x = mg.izq + 24, y = innerHeight - 22;
    g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(x - 8, y - 18, L + 16, 26);
    g.fillStyle = '#16212b'; g.fillRect(x, y, L, 3); g.font = '11px system-ui'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.fillText(paso >= 1000 ? `${paso / 1000} km` : `${paso} m`, x + L / 2, y - 4);
  }

  // ------------------------------------------------------------------ teselas de OpenStreetMap
  aLocal(lat, lon) { const u = aUTM(lat, lon, this.meta.epsg); return [u.E - this.meta.x0, this.Hm - (u.N - this.meta.y0)]; }
  deLocal(x, y) { return deUTM(x + this.meta.x0, this.meta.y0 + this.Hm - y, this.meta.epsg); }

  pintarTeselas(g) {
    const vw = innerWidth, vh = innerHeight, k = this.k;
    const esq = [[0, 0], [vw, 0], [0, vh], [vw, vh]].map(([sx, sy]) => this.deLocal((sx - this.tx) / k, (sy - this.ty) / k));
    const lat0 = Math.min(...esq.map((e) => e.lat)), lat1 = Math.max(...esq.map((e) => e.lat));
    const lon0 = Math.min(...esq.map((e) => e.lon)), lon1 = Math.max(...esq.map((e) => e.lon));
    const base = BASES[this.fondo], zIdeal = Math.ceil(Math.log2(156543.034 * COS_LAT * k));
    let z = Math.max(3, Math.min(base.max, zIdeal));
    const nCapas = zIdeal > base.max + 1 ? 1 : base.capas.length;   // de muy cerca, los nombres ampliados estorban
    const rango = (z) => {
      const n = 2 ** z, tx = (lon) => Math.floor((lon + 180) / 360 * n);
      const ty = (lat) => { const f = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(f) + 1 / Math.cos(f)) / Math.PI) / 2 * n); };
      return [tx(lon0), tx(lon1), ty(lat1), ty(lat0)];
    };
    let [x0, x1, y0, y1] = rango(z);
    while ((x1 - x0 + 1) * (y1 - y0 + 1) > 120 && z > 3) [x0, x1, y0, y1] = rango(--z);
    for (let c = 0; c < nCapas; c++) {
      const faltan = [], listas = [];
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const t = this.tesela(c, z, x, y);
        if (t.ok) listas.push(t); else faltan.push([z, x, y]);
      }
      // mientras cargan, sus «abuelas» ya cargadas cubren el hueco (solo en el fondo, no en los nombres)
      const vistas = new Set();
      if (c === 0) for (const [z0, x, y] of faltan) for (let d = 1; d <= 4 && z0 - d >= 3; d++) {
        const key = `${this.fondo}/${c}/${z0 - d}/${x >> d}/${y >> d}`, t = this.teselas.get(key);
        if (t && t.ok) { if (!vistas.has(key)) { vistas.add(key); this.ponerTesela(g, t); } break; }
      }
      for (const t of listas) this.ponerTesela(g, t);
    }
  }

  tesela(c, z, x, y) {
    const key = `${this.fondo}/${c}/${z}/${x}/${y}`;
    let t = this.teselas.get(key);
    if (t) { this.teselas.delete(key); this.teselas.set(key, t); return t; }     // recién usada al final
    const n = 2 ** z, ll = (tx, ty) => ({ lon: tx / n * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * ty / n))) * 180 / Math.PI });
    const esq = [ll(x, y), ll(x + 1, y), ll(x, y + 1)].map((p) => this.aLocal(p.lat, p.lon));
    t = { ok: false, error: false, img: new Image(), esq };
    t.img.crossOrigin = 'anonymous';
    t.img.onload = () => { t.ok = true; this.dibujar(); };
    t.img.onerror = () => { t.error = true; this.dibujar(); };
    t.img.src = BASES[this.fondo].capas[c](z, x, y);
    this.teselas.set(key, t);
    if (this.teselas.size > 700) this.teselas.delete(this.teselas.keys().next().value);
    return t;
  }

  ponerTesela(g, t) {
    const [nw, ne, sw] = t.esq;
    g.save();
    g.transform((ne[0] - nw[0]) / 256, (ne[1] - nw[1]) / 256, (sw[0] - nw[0]) / 256, (sw[1] - nw[1]) / 256, nw[0], nw[1]);
    g.drawImage(t.img, -0.4, -0.4, 256.8, 256.8);     // leve solape: sin costuras
    g.restore();
  }

  // ------------------------------------------------------------------ interacción
  aEscena(sx, sy) { return [(sx - this.tx) / this.k, (sy - this.ty) / this.k]; }

  eventos() {
    const cv = this.canvas;
    let arr = null, movido = false;
    cv.addEventListener('pointerdown', (e) => { arr = [e.clientX, e.clientY, this.tx, this.ty]; movido = false; cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', (e) => {
      if (!arr) return;
      const dx = e.clientX - arr[0], dy = e.clientY - arr[1];
      if (Math.abs(dx) + Math.abs(dy) > 3) movido = true;
      if (movido) { this.tx = arr[2] + dx; this.ty = arr[3] + dy; this.popup.hidden = true; this.dibujar(); }
    });
    cv.addEventListener('pointerup', (e) => { if (arr && !movido) this.consultar(e.clientX, e.clientY); arr = null; });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const f = Math.exp(-e.deltaY * 0.0015), [x, y] = this.aEscena(e.clientX, e.clientY);
      this.k = Math.min(20, Math.max(0.03, this.k * f));
      this.tx = e.clientX - x * this.k; this.ty = e.clientY - y * this.k;
      this.popup.hidden = true; this.dibujar();
    }, { passive: false });
    cv.addEventListener('dblclick', (e) => {
      const [x, y] = this.aEscena(e.clientX, e.clientY); this.k = Math.min(20, this.k * 2);
      this.tx = e.clientX - x * this.k; this.ty = e.clientY - y * this.k; this.dibujar();
    });
    addEventListener('resize', () => { if (this.activo) { this.ajustar(); this.dibujar(); } });
  }

  consultar(sx, sy) {
    const [x, y] = this.aEscena(sx, sy), P = this.popup;
    let html = '', sel = null;
    // bypass cercano
    if (this.bypass && this.capas.ve2d(this.bypass)) {
      for (const r of this.bypass.rasgos) {
        const p = r.partes[0];
        if (p && p.t === 'pto' && Math.hypot(p.p[0] - x, p.p[1] - y) <= 10 / this.k && this.capas.pasa(this.bypass, r)) {
          html += `<div class="t">Paso a desnivel / bypass</div><b>${esc(r.props['paso a desnivel / bypass'])}</b><div>${esc(r.props.distrito)} · <b>${esc(r.props['afectación'])}</b> por aniegos (CENEPRED)</div>`;
        }
      }
    }
    let base = null;
    for (const r of this.bloques || []) {
      const [x0, y0, x1, y1] = r.bbox;
      if (x < x0 || x > x1 || y < y0 || y > y1 || !((r.afeK > 0 && this.enFiltro(r)) || this.conRiesgo(r))) continue;
      if (r.partes.some((p) => p.t === 'pol' && dentroPoligono(x, y, p.anillos))) { base = r; break; }
    }
    if (base) {
      sel = base;
      const af = AFECTACION[base.afeK || 0], p = base.props, rg = base.esRiesgo && this.capas.ve2d(this.riesgo);
      html += `<div class="t">Manzana ${esc(p.manzana && base.esRiesgo ? p.manzana : p.id || '')}</div>
        <div>${esc(p.distrito || '')}</div>
        <div class="fila"><span>Nivel de agua</span><b>${af.color ? `<i style="background:${af.color}"></i>` : ''}${af.k}</b></div>
        <div class="fila"><span>Tirante máx. (manzana y frente)</span><b>${fmt(base.afe || 0, 2)} m</b></div>
        ${this.cx ? `<div class="fila"><span>Conexiones de agua · unidades de uso</span><b>${base.cx ? `${fmt(base.cx[0])} · ${fmt(base.cx[1])}` : '0'}</b></div>` : ''}`;
      if (rg) {
        html += `<div class="fila"><span>Riesgo CENEPRED</span><b><i style="background:${this.capas.colorDe(this.riesgo, base)}"></i>${esc(p.riesgo)}</b></div>
          <div class="fila"><span>Susceptibilidad · vulnerabilidad</span><b>${esc(p.susceptibilidad)} · ${esc(p.vulnerabilidad)}</b></div>
          <div class="fila"><span>Población · viviendas</span><b>${fmt(p['población'] || 0)} · ${fmt(p.viviendas || 0)}</b></div>
          <div class="fila"><span>Menores de 5 · mayores de 65</span><b>${fmt(p['menores de 5'] || 0)} · ${fmt(p['mayores de 65'] || 0)}</b></div>
          ${p['establec. de salud'] || p['instituciones educ.'] ? `<div class="fila"><span>Salud · educación</span><b>${fmt(p['establec. de salud'] || 0)} · ${fmt(p['instituciones educ.'] || 0)}</b></div>` : ''}`;
      } else if (!base.esRiesgo) html += '<div class="nota">Fuera del estudio de riesgo del CENEPRED.</div>';
    }
    if (this.susc && this.capas.ve2d(this.susc)) {
      const kk = this.capas.claseRaster(this.susc, x, y);
      if (kk) html += `<div class="fila"><span>Susceptibilidad (ráster)</span><b><i style="background:${kk.color}"></i>${esc(kk.etiqueta)}</b></div>`;
    }
    this.sel = sel; this.dibujar();
    if (!html) { P.hidden = true; return; }
    P.innerHTML = `<button class="x" aria-label="Cerrar">✕</button>${html}`;
    P.querySelector('.x').onclick = () => { P.hidden = true; this.sel = null; this.dibujar(); };
    P.style.left = Math.min(sx + 14, innerWidth - 300) + 'px'; P.style.top = Math.min(sy, innerHeight - 220) + 'px';
    P.hidden = false;
  }

  /** CSV por manzana: las que alcanzaron agua o tienen nivel de riesgo (filtrado). */
  csv() {
    const filas = [['manzana', 'distrito', 'tirante_max_m', 'nivel_agua', 'conexiones_agua', 'unidades_uso', 'riesgo', 'susceptibilidad', 'vulnerabilidad', 'poblacion', 'viviendas', 'menores_5', 'mayores_65']];
    for (const r of this.bloques) {
      const R = this.conRiesgo(r); if (!this.enFiltro(r) || !(r.afeK > 0 || R)) continue;
      const p = r.props, E = r.esRiesgo;
      filas.push([E ? p.manzana : p.id, p.distrito, (r.afe || 0).toFixed(3), AFECTACION[r.afeK || 0].k, r.cx ? r.cx[0] : 0, r.cx ? r.cx[1] : 0, E ? p.riesgo : 'sin nivel', E ? p.susceptibilidad : '', E ? p.vulnerabilidad : '',
        E ? p['población'] ?? '' : '', E ? p.viviendas ?? '' : '', E ? p['menores de 5'] ?? '' : '', E ? p['mayores de 65'] ?? '' : '']);
    }
    const txt = filas.map((f) => f.map((v) => (/[",;\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + txt], { type: 'text/csv' }));
    a.download = 'nivel_agua_por_manzana.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
}

function camino(r) {
  const p2 = new Path2D();
  for (const p of r.partes) {
    if (p.t !== 'pol') continue;
    for (const a of p.anillos) { p2.moveTo(a[0][0], a[0][1]); for (let i = 1; i < a.length; i++) p2.lineTo(a[i][0], a[i][1]); p2.closePath(); }
  }
  return p2;
}
