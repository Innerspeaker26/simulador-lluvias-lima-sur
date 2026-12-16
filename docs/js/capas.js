// Capas propias: GeoJSON y shapefiles cargados por el usuario, dibujados sobre el terreno 3D.
//
// · Lectura: GeoJSON (.geojson/.json) y shapefile (.zip con .shp/.dbf/.prj, o los archivos sueltos).
//   Los shapefiles los lee shpjs (global `shp`), que reproyecta a WGS 84 con el .prj.
//   Un GeoJSON con "crs" (o con coordenadas proyectadas) se reproyecta con proj4.
// · Dibujo: todas las capas visibles se pintan en un lienzo que se aplica como textura sobre el
//   terreno (queda pegado al relieve, como las calles).
// · Consulta: qué rasgos hay bajo un punto (polígono que lo contiene, línea o punto cercano).
// · Medir agua: compara un polígono con el tirante máximo simulado, celda a celda (15 m).
import * as THREE from 'three';
import { aUTM } from './utm.js';

const DEFS = {
  'EPSG:32717': '+proj=utm +zone=17 +south +datum=WGS84 +units=m +no_defs',
  'EPSG:32718': '+proj=utm +zone=18 +south +datum=WGS84 +units=m +no_defs',
  'EPSG:24877': '+proj=utm +zone=17 +south +ellps=intl +towgs84=-288,175,-376,0,0,0,0 +units=m +no_defs',   // PSAD56 / UTM 17S
  'EPSG:24878': '+proj=utm +zone=18 +south +ellps=intl +towgs84=-288,175,-376,0,0,0,0 +units=m +no_defs',   // PSAD56 / UTM 18S
};
const PALETA = ['#e5483b', '#7a3fd1', '#1f9d55', '#d97706', '#0e7490', '#c026d3', '#4d7c0f', '#b45309'];
const fmt = (v, d = 0) => v.toLocaleString('es-PE', { minimumFractionDigits: d, maximumFractionDigits: d });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class Capas {
  /** ctx: { meta, renderer, uniforme (THREE uniform {value}), lista (HTMLElement), aviso(texto), irA(xe, ys, dist), hidro,
   *        escena, zEn(xe, ys), uExag (uniform) — para los marcadores 3D de los puntos } */
  constructor(ctx) {
    Object.assign(this, ctx);
    const m = this.meta;
    this.W = m.W; this.H = m.H; this.C = m.celda; this.Wm = m.W * m.celda; this.Hm = m.H * m.celda;
    this.capas = []; this.sig = 1;
    this.paneles = this.paneles || {};             // nombre -> contenedor de una barra propia (p. ej. CENEPRED)
    this.apagados = new Set();                     // barras que no se dibujan sobre el 3D
    this.apagados2d = new Set();                   // barras cuyo grupo está desmarcado en el mapa 2D
    this.esc = Math.min(4096 / this.Wm, 4096 / this.Hm, 0.5);
    this.lienzo = document.createElement('canvas');
    this.lienzo.width = Math.round(this.Wm * this.esc); this.lienzo.height = Math.round(this.Hm * this.esc);
    this.textura = new THREE.CanvasTexture(this.lienzo);
    Object.assign(this.textura, { flipY: false, colorSpace: THREE.NoColorSpace, anisotropy: this.renderer.capabilities.getMaxAnisotropy() });
    if (typeof proj4 !== 'undefined') for (const [k, v] of Object.entries(DEFS)) proj4.defs(k, v);
    this.uniforme.value = this.textura;
    this.render();
  }

  // ------------------------------------------------------------------ lectura
  async cargarArchivos(lista) {
    const archivos = [...lista];
    if (!archivos.length) return;
    const porNombre = new Map();                 // agrupa .shp/.dbf/.prj/.cpg sueltos por nombre base
    const sueltos = [];
    for (const f of archivos) {
      const m = f.name.match(/^(.*)\.(shp|dbf|prj|cpg|shx)$/i);
      if (m) {
        const k = m[1].toLowerCase();
        if (!porNombre.has(k)) porNombre.set(k, { nombre: m[1] });
        porNombre.get(k)[m[2].toLowerCase()] = f;
      } else sueltos.push(f);
    }
    for (const f of sueltos) {
      try {
        if (/\.(geo)?json$/i.test(f.name)) this.agregar(f.name.replace(/\.(geo)?json$/i, ''), this.leerGeoJSON(JSON.parse(await f.text())));
        else if (/\.zip$/i.test(f.name)) {
          this.requiereShp();
          let r = await shp(await f.arrayBuffer());
          for (const fc of Array.isArray(r) ? r : [r]) {
            this.agregar(fc.fileName || f.name.replace(/\.zip$/i, ''), this.normalizar(fc, null, true));
          }
        } else this.aviso(`No sé leer «${f.name}». Usa GeoJSON, un .zip de shapefile o los archivos .shp, .dbf y .prj.`);
      } catch (e) {
        console.error(e);
        this.aviso(`No se pudo leer «${f.name}»: ${e.message}`);
      }
    }
    for (const g of porNombre.values()) {
      try {
        if (!g.shp) { this.aviso(`Falta el archivo .shp de «${g.nombre}».`); continue; }
        this.requiereShp();
        const prj = g.prj ? await g.prj.text() : undefined;
        const geoms = shp.parseShp(await g.shp.arrayBuffer(), prj);
        const props = g.dbf ? shp.parseDbf(await g.dbf.arrayBuffer(), g.cpg ? await g.cpg.text() : undefined) : null;
        const fc = shp.combine([geoms, props || geoms.map(() => ({}))]);
        this.agregar(g.nombre, this.normalizar(fc, null, true));
        if (!g.dbf) this.aviso(`«${g.nombre}» se cargó sin atributos (falta el .dbf).`);
      } catch (e) {
        console.error(e);
        this.aviso(`No se pudo leer el shapefile «${g.nombre}»: ${e.message}`);
      }
    }
  }

  requiereShp() { if (typeof shp === 'undefined') throw new Error('no cargó la librería para shapefiles (se necesita internet la primera vez)'); }

  leerGeoJSON(gj) {
    let crs = null;
    const nombre = gj.crs && gj.crs.properties && gj.crs.properties.name;
    if (nombre) {
      const m = String(nombre).match(/EPSG:{1,2}(\d+)/i) || String(nombre).match(/CRS84/i);
      crs = m && m[1] ? `EPSG:${m[1]}` : null;
    }
    if (gj.type === 'Feature') gj = { type: 'FeatureCollection', features: [gj] };
    else if (gj.type !== 'FeatureCollection') gj = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: gj }] };
    return this.normalizar(gj, crs, true);
  }

  /** Lleva la colección a coordenadas locales de la escena. */
  normalizar(fc, crs, detectar) {
    let conv = null, nota = null;
    const muestra = this.primeraCoord(fc);
    const proyectada = muestra && (Math.abs(muestra[0]) > 180 || Math.abs(muestra[1]) > 90);
    if (crs && crs !== 'EPSG:4326') {
      if (typeof proj4 === 'undefined') throw new Error('no cargó la librería de proyecciones');
      if (!proj4.defs(crs)) throw new Error(`sistema de coordenadas ${crs} no reconocido`);
      conv = proj4(crs, 'EPSG:4326');
    } else if (proyectada && detectar) {
      if (typeof proj4 === 'undefined') throw new Error('no cargó la librería de proyecciones');
      // Coordenadas en metros sin sistema declarado: en la costa norte lo usual es WGS 84 / UTM 17S
      const zona = this.meta.epsg === 32718 ? 'EPSG:32718' : 'EPSG:32717';
      conv = proj4(zona, 'EPSG:4326');
      nota = `Sin sistema de coordenadas declarado: se asumió ${zona === 'EPSG:32718' ? 'UTM 18S' : 'UTM 17S'} (WGS 84).`;
    }
    const aLocal = (c) => {
      const [lon, lat] = conv ? conv.forward([c[0], c[1]]) : c;
      const u = aUTM(lat, lon, this.meta.epsg);
      return [u.E - this.meta.x0, this.Hm - (u.N - this.meta.y0)];   // xe (este), ys (sur)
    };
    const rasgos = [];
    for (const f of fc.features || []) {
      if (!f || !f.geometry) continue;
      const g = f.geometry, partes = [];
      const anillos = (rs) => rs.map((r) => r.map(aLocal));
      if (g.type === 'Polygon') partes.push({ t: 'pol', anillos: anillos(g.coordinates) });
      else if (g.type === 'MultiPolygon') for (const p of g.coordinates) partes.push({ t: 'pol', anillos: anillos(p) });
      else if (g.type === 'LineString') partes.push({ t: 'lin', pts: g.coordinates.map(aLocal) });
      else if (g.type === 'MultiLineString') for (const l of g.coordinates) partes.push({ t: 'lin', pts: l.map(aLocal) });
      else if (g.type === 'Point') partes.push({ t: 'pto', p: aLocal(g.coordinates) });
      else if (g.type === 'MultiPoint') for (const p of g.coordinates) partes.push({ t: 'pto', p: aLocal(p) });
      if (!partes.length) continue;
      const xs = [], ys = [];
      for (const p of partes) for (const c of p.t === 'pol' ? p.anillos[0] : p.t === 'lin' ? p.pts : [p.p]) { xs.push(c[0]); ys.push(c[1]); }
      rasgos.push({ props: f.properties || {}, partes, bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
    }
    return { rasgos, nota };
  }

  primeraCoord(fc) {
    for (const f of fc.features || []) {
      let c = f && f.geometry && f.geometry.coordinates;
      while (Array.isArray(c) && Array.isArray(c[0])) c = c[0];
      if (Array.isArray(c) && c.length >= 2) return c;
    }
    return null;
  }

  agregar(nombre, { rasgos, nota }, op = {}) {
    if (!rasgos.length) { this.aviso(`«${nombre}» no tiene geometrías.`); return; }
    const tipos = new Set(rasgos.flatMap((r) => r.partes.map((p) => p.t)));
    const bb = [Math.min(...rasgos.map((r) => r.bbox[0])), Math.min(...rasgos.map((r) => r.bbox[1])), Math.max(...rasgos.map((r) => r.bbox[2])), Math.max(...rasgos.map((r) => r.bbox[3]))];
    // rasgos que caen dentro de la escena (una capa nacional puede traer solo unos pocos de esta ciudad)
    const enEscena = (b) => b[2] >= 0 && b[0] <= this.Wm && b[3] >= 0 && b[1] <= this.Hm;
    const adentro = rasgos.filter((r) => enEscena(r.bbox));
    const dentro = adentro.length > 0;
    const bbIn = dentro ? [Math.min(...adentro.map((r) => r.bbox[0])), Math.min(...adentro.map((r) => r.bbox[1])), Math.max(...adentro.map((r) => r.bbox[2])), Math.max(...adentro.map((r) => r.bbox[3]))] : bb;
    const capa = { id: this.sig++, nombre, rasgos, tipos, bb, visible: op.visible !== false, color: op.color || PALETA[(this.sig - 2) % PALETA.length], relleno: op.relleno ?? 0.35, grosor: op.grosor || 1, discontinuo: !!op.discontinuo, medicion: null,
      estilo: op.estilo || null, filtros: prepararFiltros(op.filtros), sumas: op.sumas || null, nota: op.nota || null, abierta: !!op.abierta, panel: op.panel || null };
    this.capas.push(capa);
    this.dibujar(); this.render();
    if (op.silencioso) return;
    const msg = [`«${nombre}»: ${fmt(rasgos.length)} ${rasgos.length === 1 ? 'elemento' : 'elementos'} cargados.`];
    if (dentro && adentro.length < rasgos.length) msg.push(`${fmt(adentro.length)} ${adentro.length === 1 ? 'cae' : 'caen'} dentro de esta escena; los otros ${fmt(rasgos.length - adentro.length)} están fuera.`);
    if (nota) msg.push(nota);
    if (!dentro) msg.push('Ojo: ninguno cae dentro de la escena de esta ciudad.');
    this.aviso(msg.join(' '), !dentro || !!nota || adentro.length < rasgos.length);
    const b = bbIn;
    if (dentro && op.volar !== false) this.irA((Math.max(0, b[0]) + Math.min(this.Wm, b[2])) / 2, (Math.max(0, b[1]) + Math.min(this.Hm, b[3])) / 2, Math.min(9000, Math.max(1200, Math.max(b[2] - b[0], b[3] - b[1]) * 1.3)));
  }

  quitar(id) { this.capas = this.capas.filter((c) => c.id !== id); this.dibujar(); this.render(); }

  /** Capa visible de verdad: su casilla y la del grupo de su barra. */
  ve(c) { return c.visible && !(c.panel && this.apagados.has(c.panel)); }
  apagarPanel(nombre, apagado) { if (apagado) this.apagados.add(nombre); else this.apagados.delete(nombre); this.dibujar(); }
  /** Visible en el mapa 2D: su casilla y la de los grupos de su barra. */
  ve2d(c) { return !!c && c.visible && !(c.panel && this.apagados2d.has(c.panel)); }
  apagarPanel2d(nombre, apagado) { if (apagado) this.apagados2d.add(nombre); else this.apagados2d.delete(nombre); this.dibujar(); }

  /** ¿El rasgo pasa los filtros activos de su capa? */
  pasa(c, r) { return !c.filtros || c.filtros.every((f) => f.activos.has(String(r.props[f.campo]))); }
  /** Color del rasgo: el de su clase si la capa tiene estilo por atributo. */
  colorDe(c, r) { return (c.estilo && c.estilo.colores[String(r.props[c.estilo.campo])]) || c.color; }

  /**
   * Ráster de clases (PNG en grises: 0 sin dato, 1..n clase) que cubre toda la escena.
   * op: { clases: [{ valor, etiqueta, color }], campo, opacidad, visible, nota }
   */
  async agregarRaster(nombre, url, op = {}) {
    const img = await new Promise((ok, mal) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => mal(new Error('no se pudo leer ' + url)); i.src = url; });
    const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
    const g = cv.getContext('2d'); g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, cv.width, cv.height).data, clase = new Uint8Array(cv.width * cv.height);
    for (let i = 0; i < clase.length; i++) clase[i] = px[4 * i];
    const campo = op.campo || 'clase';
    const capa = { id: this.sig++, nombre, rasgos: [], tipos: new Set(['ras']), bb: [0, 0, this.Wm, this.Hm], visible: op.visible !== false,
      color: op.clases[0].color, relleno: op.opacidad ?? 0.5, raster: { iw: cv.width, ih: cv.height, clase, cv, campo, clases: op.clases },
      estilo: { campo, colores: Object.fromEntries(op.clases.map((k) => [String(k.etiqueta), k.color])) },
      filtros: prepararFiltros([{ campo, etiqueta: op.etiqueta || campo, valores: op.clases.map((k) => k.etiqueta) }]),
      nota: op.nota || null, medicion: null, abierta: !!op.abierta, panel: op.panel || null };
    this.pintarRaster(capa);
    this.capas.unshift(capa);                       // los ráster van debajo de los vectores
    this.dibujar(); this.render();
  }

  /** Rehace el lienzo del ráster con las clases activas y sus colores (alfa 255 = clase visible). */
  pintarRaster(c) {
    const R = c.raster, g = R.cv.getContext('2d'), im = g.createImageData(R.iw, R.ih), d = im.data;
    const lut = new Array(256).fill(null);
    for (const k of R.clases) if (c.filtros[0].activos.has(String(k.etiqueta))) lut[k.valor] = hexRGB(c.estilo.colores[String(k.etiqueta)]);
    for (let i = 0; i < R.clase.length; i++) {
      const col = lut[R.clase[i]];
      if (col) { d[4 * i] = col[0]; d[4 * i + 1] = col[1]; d[4 * i + 2] = col[2]; d[4 * i + 3] = 255; }
    }
    g.putImageData(im, 0, 0);
  }

  claseRaster(c, xe, ys) {
    const R = c.raster, ix = Math.floor((xe / this.Wm) * R.iw), iy = Math.floor((ys / this.Hm) * R.ih);
    if (ix < 0 || iy < 0 || ix >= R.iw || iy >= R.ih) return null;
    const v = R.clase[iy * R.iw + ix], k = R.clases.find((x) => x.valor === v);
    return k && c.filtros[0].activos.has(String(k.etiqueta)) ? k : null;
  }

  // ------------------------------------------------------------------ dibujo
  dibujar() {
    const g = this.lienzo.getContext('2d'), s = this.esc;
    g.clearRect(0, 0, this.lienzo.width, this.lienzo.height);
    g.lineJoin = 'round'; g.lineCap = 'round';
    const camino = (pts) => { g.moveTo(pts[0][0] * s, pts[0][1] * s); for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0] * s, pts[i][1] * s); };
    for (const c of this.capas) {
      if (!this.ve(c) || !c.raster) continue;
      g.globalAlpha = c.relleno; g.imageSmoothingEnabled = false;
      g.drawImage(c.raster.cv, 0, 0, this.Wm * s, this.Hm * s);
    }
    for (const pasada of ['pol', 'lin', 'pto']) {
      for (const c of this.capas) {
        if (!this.ve(c) || c.raster) continue;
        g.fillStyle = c.color; g.strokeStyle = c.color;
        for (const r of c.rasgos) {
          if (c.filtros && !this.pasa(c, r)) continue;
          if (c.estilo) { const k = this.colorDe(c, r); g.fillStyle = k; g.strokeStyle = k; }
          for (const p of r.partes) {
          if (p.t !== pasada) continue;
          if (p.t === 'pol') {
            g.beginPath(); for (const a of p.anillos) { camino(a); g.closePath(); }
            g.globalAlpha = c.relleno; g.fill('evenodd');
            g.globalAlpha = 0.95; g.lineWidth = Math.max(1.5, 3 * s) * c.grosor;
            g.setLineDash(c.discontinuo ? [Math.max(3, 14 * s), Math.max(2, 10 * s)] : []);   // trazo de ~14 m y espacio de ~10 m
            g.stroke(); g.setLineDash([]);
          } else if (p.t === 'lin') {
            g.globalAlpha = 0.95; g.lineWidth = Math.max(2, 6 * s);
            g.beginPath(); camino(p.pts); g.stroke();
          } else {
            g.globalAlpha = 1; g.beginPath(); g.arc(p.p[0] * s, p.p[1] * s, Math.max(4, 10 * s), 0, Math.PI * 2); g.fill();
            g.lineWidth = 1.5; g.strokeStyle = '#ffffff'; g.stroke(); g.strokeStyle = g.fillStyle;
          }
          }
        }
      }
    }
    g.globalAlpha = 1;
    this.textura.needsUpdate = true;
    this.marcadores3d();
    if (this.alDibujar) this.alDibujar();
  }

  /**
   * Los puntos pintados sobre el terreno miden ~16 m y quedan bajo los techos: en 3D se dibujan además como
   * marcadores de tamaño fijo en pantalla (color de la capa con borde blanco), siempre visibles.
   */
  marcadores3d() {
    if (!this.escena || !this.zEn) return;
    const pos = [], col = [];
    for (const c of this.capas) {
      if (!this.ve(c) || c.raster || !c.tipos.has('pto')) continue;
      for (const r of c.rasgos) {
        if (c.filtros && !this.pasa(c, r)) continue;
        const k = hexRGB(this.colorDe(c, r));                // sRGB tal cual (el shader no convierte)
        for (const p of r.partes) {
          if (p.t !== 'pto') continue;
          const [xe, ys] = p.p;
          if (xe < 0 || ys < 0 || xe >= this.Wm || ys >= this.Hm) continue;
          pos.push(xe - this.Wm / 2, this.zEn(xe, ys), ys - this.Hm / 2); col.push(k[0] / 255, k[1] / 255, k[2] / 255);
        }
      }
    }
    if (!this.puntos3d) {
      this.puntos3d = new THREE.Points(new THREE.BufferGeometry(), new THREE.ShaderMaterial({
        uniforms: { uExag: this.uExag || { value: 1 }, uPx: { value: Math.min(2, devicePixelRatio || 1) } },
        vertexShader: /* glsl */`
          attribute vec3 color; uniform float uExag, uPx; varying vec3 vC;
          void main(){ vC = color; gl_Position = projectionMatrix * modelViewMatrix * vec4(position.x, position.y*uExag + 3.0, position.z, 1.0); gl_PointSize = 16.0 * uPx; }`,
        fragmentShader: /* glsl */`
          varying vec3 vC;
          void main(){ float r = length(gl_PointCoord*2.0 - 1.0); if (r > 1.0) discard; gl_FragColor = vec4(r > 0.68 ? vec3(1.0) : vC, 1.0); }`,
        depthTest: false, depthWrite: false,
      }));
      this.puntos3d.frustumCulled = false; this.puntos3d.renderOrder = 15;
      this.escena.add(this.puntos3d);
    }
    const g = this.puntos3d.geometry;
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setDrawRange(0, pos.length / 3);
    this.puntos3d.visible = pos.length > 0;
  }

  // ------------------------------------------------------------------ consulta
  consultar(xe, ys, radio = 18) {
    const out = [];
    for (const c of this.capas) {
      if (!this.ve(c)) continue;
      if (c.raster) {
        const k = this.claseRaster(c, xe, ys);
        if (k) out.push({ capa: c, props: { [c.filtros[0].etiqueta]: k.etiqueta }, color: c.estilo.colores[String(k.etiqueta)] });
        continue;
      }
      for (const r of c.rasgos) {
        if (c.filtros && !this.pasa(c, r)) continue;
        const [x0, y0, x1, y1] = r.bbox;
        if (xe < x0 - radio || xe > x1 + radio || ys < y0 - radio || ys > y1 + radio) continue;
        if (r.partes.some((p) => (p.t === 'pol' ? dentroPoligono(xe, ys, p.anillos) : p.t === 'lin' ? distLinea(xe, ys, p.pts) <= radio : Math.hypot(xe - p.p[0], ys - p.p[1]) <= radio * 1.5))) {
          out.push({ capa: c, props: r.props, color: this.colorDe(c, r) });
          break;
        }
      }
    }
    return out;
  }

  /** HTML (escapado) con los atributos de lo que hay bajo el punto. */
  htmlConsulta(xe, ys) {
    const hits = this.consultar(xe, ys);
    if (!hits.length) return '';
    return hits.slice(0, 4).map(({ capa, props, color }) => {
      const kv = Object.entries(props).filter(([, v]) => v !== null && v !== '').slice(0, 8)
        .map(([k, v]) => `<div class="kv-c"><span>${esc(k)}</span> <b>${esc(typeof v === 'number' ? fmt(v, Number.isInteger(v) ? 0 : 2) : v)}</b></div>`).join('');
      return `<div class="capa-hit"><i style="background:${color || capa.color}"></i><b>${capa.panel ? esc(capa.panel.toUpperCase()) + ' · ' : ''}${esc(capa.nombre)}</b>${kv || '<div class="kv-c"><span>sin atributos</span></div>'}</div>`;
    }).join('');
  }

  // ------------------------------------------------------------------ medir agua dentro de polígonos
  medirAgua(id, umbral = 0.10) {
    const c = this.capas.find((x) => x.id === id);
    if (!c) return;
    const cv = document.createElement('canvas'); cv.width = this.W; cv.height = this.H;
    const g = cv.getContext('2d'), s = 1 / this.C;
    if (c.raster) { g.imageSmoothingEnabled = false; g.drawImage(c.raster.cv, 0, 0, this.W, this.H); }
    else {
      g.fillStyle = '#fff'; g.beginPath();
      for (const r of c.rasgos) {
        if (c.filtros && !this.pasa(c, r)) continue;
        for (const p of r.partes) {
          if (p.t !== 'pol') continue;
          for (const a of p.anillos) { g.moveTo(a[0][0] * s, a[0][1] * s); for (let i = 1; i < a.length; i++) g.lineTo(a[i][0] * s, a[i][1] * s); g.closePath(); }
        }
      }
      g.fill('evenodd');
    }
    const px = g.getImageData(0, 0, this.W, this.H).data;
    const dmax = this.hidro.rejilla(3);
    let capa = 0, ambos = 0, soloCapa = 0, soloSim = 0, suma = 0;
    for (let i = 0; i < dmax.length; i++) {
      const enCapa = px[4 * i + 3] > 127, mojado = dmax[i] > umbral;
      if (enCapa) { capa++; suma += dmax[i]; }
      if (enCapa && mojado) ambos++; else if (enCapa) soloCapa++; else if (mojado) soloSim++;
    }
    const ha = this.C * this.C / 1e4;
    c.medicion = {
      umbral, capa_ha: capa * ha, ambos_ha: ambos * ha, solo_capa_ha: soloCapa * ha, solo_sim_ha: soloSim * ha,
      pct: capa ? (ambos / capa) * 100 : 0, csi: ambos / Math.max(1, ambos + soloCapa + soloSim), tirante_medio: capa ? suma / capa : 0,
    };
    this.render();
  }

  // ------------------------------------------------------------------ lista en el panel
  render() {
    const L = this.lista; L.innerHTML = '';
    const generales = this.capas.filter((c) => !c.panel);
    if (!generales.length) L.innerHTML = '<p class="vacio">Aún no hay capas. Carga un GeoJSON o un shapefile, o arrástralo sobre el mapa.</p>';
    for (const c of generales) L.appendChild(this.tarjeta(c, false));
    for (const [nombre, el] of Object.entries(this.paneles)) {
      el.innerHTML = '';
      for (const c of this.capas.filter((x) => x.panel === nombre)) el.appendChild(this.tarjeta(c, true));
    }
  }

  /** Tarjeta de una capa: en el panel general (arbol = false) o como nodo desplegable de una barra (arbol = true). */
  tarjeta(c, arbol) {
    const el = document.createElement('div'); el.className = arbol ? 'capa nodo' : 'capa';
    const tipos = [...c.tipos].map((t) => ({ pol: 'polígonos', lin: 'líneas', pto: 'puntos', ras: 'ráster' }[t])).join(', ');
    const vis = c.filtros && !c.raster ? c.rasgos.filter((r) => this.pasa(c, r)) : c.rasgos;
    const m = c.medicion;
    const cab = arbol
      ? `<div class="capa-h"><input type="checkbox" data-a="ver" ${c.visible ? 'checked' : ''} aria-label="Mostrar ${esc(c.nombre)}">
          <b title="${esc(c.nombre)}">${esc(c.nombre)}</b></div>`
      : `<div class="capa-h">
          <input type="checkbox" data-a="ver" ${c.visible ? 'checked' : ''} aria-label="Mostrar ${esc(c.nombre)}">
          ${c.estilo ? '' : `<input type="color" value="${c.color}" aria-label="Color de ${esc(c.nombre)}">`}
          <b title="${esc(c.nombre)}">${esc(c.nombre)}</b>
          <button class="mini" data-a="ir" title="Ir a la capa">Ir</button>
          <button class="mini" data-a="x" title="Quitar la capa" aria-label="Quitar ${esc(c.nombre)}">✕</button>
        </div>`;
    el.innerHTML = `${cab}
      <div class="capa-b">
        <div class="capa-s">${c.raster ? 'ráster · 7,5 m' : `${c.filtros ? `${fmt(vis.length)} de ` : ''}${fmt(c.rasgos.length)} ${c.rasgos.length === 1 ? 'elemento' : 'elementos'} · ${tipos}`}</div>
        ${c.nota ? `<div class="capa-s">${esc(c.nota)}</div>` : ''}
        ${c.filtros ? c.filtros.map((f, i) => `<div class="capa-f"><span>${esc(f.etiqueta)}</span><div>${f.valores.map((v) => `<label title="${esc(v)}"><input type="checkbox" data-f="${i}" value="${esc(v)}" ${f.activos.has(String(v)) ? 'checked' : ''}>${c.estilo && c.estilo.campo === f.campo ? `<i style="background:${c.estilo.colores[String(v)]}"></i>` : ''}${esc(v)}</label>`).join('')}</div></div>`).join('') : ''}
        ${c.sumas ? `<div class="capa-m">${c.sumas.map((k) => `<div><span>${esc(k.etiqueta)}</span><b>${fmt(vis.reduce((a, r) => a + (+r.props[k.campo] || 0), 0))}</b></div>`).join('')}</div>` : ''}
        ${(c.tipos.has('pol') && !arbol) || c.raster ? `<div class="capa-r"><label>${c.raster ? 'Opacidad' : 'Relleno'}</label><input type="range" min="0" max="0.9" step="0.05" value="${c.relleno}" aria-label="Opacidad del relleno"></div>
        ${arbol ? '' : `<button class="btn wide" data-a="medir" title="Compara ${c.filtros ? 'lo filtrado' : 'los polígonos'} con el tirante máximo simulado (celdas de 15 m)">Medir agua dentro (tirante máx. &gt; 10 cm)</button>`}` : ''}
        ${m ? `<div class="capa-m">
          <div><span>Área de la capa</span><b>${fmt(m.capa_ha, 1)} ha</b></div>
          <div><span>Con agua en la simulación</span><b>${fmt(m.ambos_ha, 1)} ha · ${fmt(m.pct, 0)} %</b></div>
          <div><span>Tirante máximo medio dentro</span><b>${fmt(m.tirante_medio, 2)} m</b></div>
          <div><span>Agua simulada fuera de la capa</span><b>${fmt(m.solo_sim_ha, 1)} ha</b></div>
          <div><span>Coincidencia (CSI)</span><b>${fmt(m.csi, 2)}</b></div></div>` : ''}
      </div>`;
    const q = (a) => el.querySelector(`[data-a=${a}]`);
    const ver = q('ver'), col = el.querySelector('input[type=color]');
    ver.onchange = () => { c.visible = ver.checked; this.dibujar(); };
    if (col) col.oninput = () => { c.color = col.value; this.dibujar(); };
    if (q('tg')) q('tg').onclick = () => { c.abierta = !c.abierta; this.render(); };
    el.querySelectorAll('input[data-f]').forEach((x) => { x.onchange = () => {
      const f = c.filtros[+x.dataset.f]; if (x.checked) f.activos.add(x.value); else f.activos.delete(x.value);
      if (c.raster) this.pintarRaster(c);
      c.medicion = null; this.dibujar(); this.render();
    }; });
    const rel = el.querySelector('input[type=range]');
    if (rel) rel.oninput = () => { c.relleno = +rel.value; this.dibujar(); };
    if (q('x')) q('x').onclick = () => this.quitar(c.id);
    if (q('ir')) q('ir').onclick = () => {
      const b = c.bb; this.irA((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, Math.min(9000, Math.max(800, Math.max(b[2] - b[0], b[3] - b[1]) * 1.1)));
    };
    if (q('medir')) q('medir').onclick = () => this.medirAgua(c.id);
    return el;
  }
}

export function dentroPoligono(x, y, anillos) {
  let dentro = false;
  for (const a of anillos) {
    for (let i = 0, j = a.length - 1; i < a.length; j = i++) {
      const [xi, yi] = a[i], [xj, yj] = a[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) dentro = !dentro;
    }
  }
  return dentro;
}

export function distLinea(x, y, pts) {
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], dx = x1 - x0, dy = y1 - y0;
    const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy || 1)));
    d = Math.min(d, Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy)));
  }
  return d;
}

function prepararFiltros(fs) {
  if (!fs || !fs.length) return null;
  return fs.map((f) => ({ ...f, valores: f.valores.map(String), activos: new Set((f.activos || f.valores).map(String)) }));
}

function hexRGB(h) {
  const n = parseInt(h.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
