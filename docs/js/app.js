// Simulador de lluvias 3D – costa norte del Perú.
// Relieve GEM-15 (15 m) + Sentinel-2 + edificaciones Overture, con un modelo hidrodinámico 2D en GPU.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Hidro } from './hidro.js';
import { Escorrentia, Lluvia3D } from './efectos.js';
import { Calles, TIPO_VIA } from './calles.js';
import { Pines } from './pines.js';
import { Capas } from './capas.js';
import { Mapa2D, AFECTACION, teselado, necesitaClave } from './mapa2d.js';
import * as ESC from './escenarios.js';

const $ = (id) => document.getElementById(id);
const fmt = (v, d = 0) => v.toLocaleString('es-PE', { minimumFractionDigits: d, maximumFractionDigits: d });
const carga = (t) => { $('cargaTxt').textContent = t; };

const UMBRAL_OBST = 0.6 * 255;   // celda bloqueada si ≥ 60 % está construida
const ALTO_OBST = 8;             // m que se suman al terreno en celdas bloqueadas

// ---------------------------------------------------------------------------
// Carga de datos
// ---------------------------------------------------------------------------
const ciudad = new URLSearchParams(location.search).get('ciudad') || 'lima-sur';
const base = `data/${ciudad}/`;

async function bin(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.arrayBuffer();
}

async function cargar() {
  carga('Cargando metadatos…');
  const meta = await (await fetch(base + 'escena.json')).json();
  carga('Cargando relieve GEM-15…');
  const [dtmB, aguaB, cobB] = await Promise.all([bin(base + 'dtm.u16'), bin(base + 'agua.u8'), bin(base + 'cobertura.u8')]);
  // parques (1) y cruces de avenidas (2) de python/parques_cruces.py; opcional
  const zonasB = await fetch(base + 'zonas.u8').then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
  // las edificaciones (edificios.bin, ~10 MB) ya no se esperan aquí: se bajan al acercar la cámara (ver pedirEdificios)
  carga('Cargando calles…');
  const calles = await fetch(base + 'calles.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const lluvia = await fetch(base + 'lluvia.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  // pasos a desnivel grabados en el terreno (python/grabar_bypass.py); ?bypass=0 usa el terreno original
  const bypass = new URLSearchParams(location.search).get('bypass') === '0' ? null
    : await fetch(base + 'bypass_grabado.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  carga('Cargando imagen Sentinel-2…');
  const img = new Image();
  await new Promise((ok, mal) => { img.onload = ok; img.onerror = () => mal(new Error('textura.jpg')); img.src = base + 'textura.jpg'; });
  return { meta, dtmB, aguaB, cobB, zonasB, img, calles, lluvia, bypass };
}

function poblarCiudades() {
  fetch('data/ciudades.json').then((r) => r.json()).then((idx) => {
    const s = $('sCiudad');
    for (const [k, v] of Object.entries(idx)) {
      const o = document.createElement('option'); o.value = k; o.textContent = v.nombre; o.selected = k === ciudad; s.appendChild(o);
    }
    s.hidden = s.options.length < 2;
    s.addEventListener('change', () => { location.search = '?ciudad=' + s.value; });
  }).catch(() => { $('sCiudad').hidden = true; });
}

// ---------------------------------------------------------------------------
async function main() {
  poblarCiudades();
  let datos;
  try { datos = await cargar(); } catch (e) {
    const c = $('cargando'); c.classList.add('error');
    carga(`No se pudo cargar la escena "${ciudad}".\n${e.message}\n\nSirve la carpeta web con un servidor local (python -m http.server) ` +
      `y genera los datos con python/preparar_escena.py ${ciudad}.`);
    throw e;
  }
  const { meta, dtmB, aguaB, cobB, img } = datos;
  const params = new URLSearchParams(location.search);
  const W = meta.W, H = meta.H, C = meta.celda, Wm = W * C, Hm = H * C, N = W * H;

  // Textos
  document.title = `${meta.nombre} bajo la lluvia – Simulador 3D`;
  $('tCiudad').textContent = `${meta.nombre} bajo la lluvia`;
  $('tSub').textContent = meta.subtitulo;
  $('nb').textContent = fmt(meta.n_edificios);
  $('zr').textContent = `${Math.round(meta.zmin)} a ${Math.round(meta.zmax)} m s.n.m.`;
  $('cred').textContent = meta.creditos;
  // el alto del título cambia con el texto y el ancho de la ventana: el panel de controles no debe taparlo
  const bajoTitulo = () => { const t = $('title'); document.documentElement.style.setProperty('--bajo-titulo', `${t.offsetTop + t.offsetHeight + 10}px`); };
  new ResizeObserver(bajoTitulo).observe($('title')); bajoTitulo();

  // Rejillas
  const u16 = new Uint16Array(dtmB), z = new Float32Array(N);
  for (let i = 0; i < N; i++) z[i] = u16[i] * meta.dtm.step - meta.dtm.off;
  const agua = new Uint8Array(aguaB), cob = new Uint8Array(cobB);
  const zonas = datos.zonasB && datos.zonasB.byteLength === N ? new Uint8Array(datos.zonasB) : new Uint8Array(N);
  // bypass en valle: la calzada de la vía de abajo toma el perfil grabado (son vía, no vivienda) y los muros
  // de contención a sus costados suben al menos hasta el borde del valle
  const enBypass = new Uint8Array(N);
  for (const b of (datos.bypass && datos.bypass.bypass) || []) {
    for (const [i, v] of b.celdas) { z[i] = v; cob[i] = 0; enBypass[i] = 1; }
    for (const [i, v] of b.muros || []) if (v > z[i]) z[i] = v;
  }

  // Coordenadas: xe hacia el este y ys hacia el sur, en metros desde la esquina NO.
  // Mundo 3D: X = xe - Wm/2, Z = ys - Hm/2, Y arriba.
  function zEn(xe, ys) {
    const c = Math.min(Math.max(xe / C - 0.5, 0), W - 1.001), r = Math.min(Math.max(ys / C - 0.5, 0), H - 1.001);
    const c0 = c | 0, r0 = r | 0, fc = c - c0, fr = r - r0, i = r0 * W + c0;
    return (z[i] * (1 - fc) + z[i + 1] * fc) * (1 - fr) + (z[i + W] * (1 - fc) + z[i + W + 1] * fc) * fr;
  }

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------
  const canvas = $('c');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  if (!renderer.capabilities.isWebGL2 || !renderer.extensions.has('EXT_color_buffer_float')) {
    const c = $('cargando'); c.classList.add('error');
    carga('Este navegador no admite WebGL2 con texturas de punto flotante, necesarias para la simulación.');
    return;
  }
  const CIELO = new THREE.Color(0xc9d1d0), TORMENTA = new THREE.Color(0x98a2a8), fondo = CIELO.clone();
  const scene = new THREE.Scene();
  scene.background = fondo;
  const camera = new THREE.PerspectiveCamera(38, 1, 20, 120000);
  const controls = new OrbitControls(camera, canvas);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.08, maxPolarAngle: 1.48, minDistance: 120, maxDistance: 45000, screenSpacePanning: false });

  // Texturas base
  const tex = new THREE.Texture(img);
  Object.assign(tex, { colorSpace: THREE.NoColorSpace, flipY: false, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: renderer.capabilities.getMaxAnisotropy(), needsUpdate: true });
  const zTex = new THREE.DataTexture(z, W, H, THREE.RedFormat, THREE.FloatType);
  zTex.minFilter = zTex.magFilter = THREE.NearestFilter; zTex.needsUpdate = true;

  // Hidráulica
  const hidro = new Hidro(renderer, W, H, C);

  // Gradiente del relieve suavizado (para las gotas en terreno seco) + obstáculos
  const gradArr = new Float32Array(N * 4);
  const gradTex = new THREE.DataTexture(gradArr, W, H, THREE.RGBAFormat, THREE.FloatType);
  gradTex.minFilter = gradTex.magFilter = THREE.NearestFilter;
  const suav = new Float32Array(N), tmp = new Float32Array(N), zEf = new Float32Array(N);
  function caja3(src, dst) {
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      let s = 0, k = 0;
      for (let dr = -1; dr <= 1; dr++) { const rr = r + dr; if (rr < 0 || rr >= H) continue;
        for (let dc = -1; dc <= 1; dc++) { const cc = c + dc; if (cc < 0 || cc >= W) continue; s += src[rr * W + cc]; k++; } }
      dst[r * W + c] = s / k;
    }
  }
  caja3(z, tmp); caja3(tmp, suav);
  function aplicarObstaculos(on) {
    for (let i = 0; i < N; i++) {
      const o = on && cob[i] >= UMBRAL_OBST;
      zEf[i] = z[i] + (o ? ALTO_OBST : 0);
      tmp[i] = suav[i] + (o ? 7 : 0);
      gradArr[4 * i + 2] = o ? 1 : 0;
    }
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      const i = r * W + c;
      gradArr[4 * i] = (tmp[r * W + Math.min(c + 1, W - 1)] - tmp[r * W + Math.max(c - 1, 0)]) / (2 * C);
      gradArr[4 * i + 1] = (tmp[Math.min(r + 1, H - 1) * W + c] - tmp[Math.max(r - 1, 0) * W + c]) / (2 * C);
    }
    gradTex.needsUpdate = true;
    if (on) { acondicionarCalles(); drenarTechos(); }
    hidro.setTerreno(zEf);
  }
  // Cola de prioridad (montículo binario) sobre zEf, para los rellenos de depresiones.
  function monticulo(zq = zEf) {
    const heap = new Int32Array(N); let n = 0;
    const menor = (a, b) => zq[heap[a]] < zq[heap[b]];
    return {
      get n() { return n; },
      push(i) { let k = n++; heap[k] = i; while (k) { const p = (k - 1) >> 1; if (!menor(k, p)) break; [heap[k], heap[p]] = [heap[p], heap[k]]; k = p; } },
      pop() { const top = heap[0]; heap[0] = heap[--n]; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < n && menor(l, m)) m = l; if (r < n && menor(r, m)) m = r; if (m === k) break; [heap[k], heap[m]] = [heap[m], heap[k]]; k = m; } return top; },
    };
  }
  const vecinos = (i, out) => { const r = (i / W) | 0, c = i - r * W; out[0] = c > 0 ? i - 1 : -1; out[1] = c < W - 1 ? i + 1 : -1; out[2] = r > 0 ? i - W : -1; out[3] = r < H - 1 ? i + W : -1; return out; };
  // Calles sin baches del relieve: con las manzanas como muros, la calle es un canal de una celda y cada
  // hondonada de GEM-15 (15 m, ruido de decenas de cm) atrapaba el agua. Se rellenan las depresiones de las
  // celdas abiertas de hasta POZO_MAX de profundidad, las de hasta POZO_CELDAS celdas a cualquier profundidad
  // (muescas entre manzanas cerradas por techos en tres lados) y las urbanas a cualquier profundidad (al menos la
  // mitad de sus celdas junto a un techo: calles encerradas entre manzanas, como la del Sector 1 de VES).
  // Quedan el bypass, los bajos hondos en terreno abierto (cerros, canteras, arenales) y, a cualquier profundidad,
  // las hondonadas cuyo punto más bajo está en un cruce de avenidas o en un parque (zonas.u8) y que existen en el
  // suelo desnudo (sin contar los techos) con al menos POZO_SUELO de hondura: ahí manda el desnivel del suelo.
  // Se conserva solo esa hondura: si los techos de alrededor cierran la salida natural, el fondo se levanta para
  // que la poza no sea más honda que el hoyo del suelo.
  // Un parque en ladera con manzanas cuesta abajo queda «encajonado» por los techos, pero no es un hoyo del
  // suelo: ese se rellena como un bache de calle.
  const POZO_MAX = 0.5, POZO_CELDAS = 4, POZO_URBANO = 0.5, POZO_SUELO = 0.1;
  const juntoTecho = (i) => { for (const j of vecinos(i, v4b)) if (j >= 0 && gradArr[4 * j + 2]) return 1; return 0; };
  const v4b = [0, 0, 0, 0];
  // Relleno de depresiones del suelo desnudo (relieve sin techos), sembrado desde el mar y los bordes.
  function rellenoSuelo() {
    const G = new Float32Array(N), vis = new Uint8Array(N), q = monticulo(G), v4 = [0, 0, 0, 0];
    for (let i = 0; i < N; i++) G[i] = zEf[i] - (gradArr[4 * i + 2] ? ALTO_OBST : 0);
    for (let i = 0; i < N; i++) {
      const r = (i / W) | 0, c = i - r * W;
      if ((agua[i] && z[i] < 1.5) || r === 0 || c === 0 || r === H - 1 || c === W - 1) { vis[i] = 1; q.push(i); }
    }
    while (q.n) {
      const i = q.pop();
      for (const j of vecinos(i, v4)) { if (j < 0 || vis[j]) continue; vis[j] = 1; if (G[j] < G[i]) G[j] = G[i]; q.push(j); }
    }
    for (let i = 0; i < N; i++) G[i] -= zEf[i] - (gradArr[4 * i + 2] ? ALTO_OBST : 0);   // hondura en el suelo desnudo
    return G;
  }
  function acondicionarCalles() {
    const hondSuelo = rellenoSuelo();
    const F = Float32Array.from(zEf), vis = new Uint8Array(N), q = monticulo(), v4 = [0, 0, 0, 0];
    const zz = zEf; // el montículo compara zEf: se rellena sobre una copia y se restaura
    for (let i = 0; i < N; i++) {
      const r = (i / W) | 0, c = i - r * W;
      if ((agua[i] && z[i] < 1.5) || r === 0 || c === 0 || r === H - 1 || c === W - 1) { vis[i] = 1; q.push(i); }
    }
    while (q.n) {
      const i = q.pop();
      for (const j of vecinos(i, v4)) { if (j < 0 || vis[j]) continue; vis[j] = 1; if (zz[j] < zz[i]) zz[j] = zz[i]; q.push(j); }
    }
    // zEf quedó relleno; F guarda el original. Por depresión (celdas abiertas conectadas con relleno > 0):
    const lab = new Int32Array(N).fill(-1), cola = new Int32Array(N), conservadas = [0, 0, 0];
    for (let s0 = 0; s0 < N; s0++) {
      if (lab[s0] >= 0 || gradArr[4 * s0 + 2] || zz[s0] - F[s0] <= 1e-4) continue;
      let ini = 0, fin = 0, prof = 0, hondo = s0, bp = 0, urb = 0; cola[fin++] = s0; lab[s0] = s0;
      while (ini < fin) {
        const i = cola[ini++]; if (zz[i] - F[i] > prof) { prof = zz[i] - F[i]; hondo = i; } bp |= enBypass[i]; urb += juntoTecho(i);
        for (const j of vecinos(i, v4)) if (j >= 0 && lab[j] < 0 && !gradArr[4 * j + 2] && zz[j] - F[j] > 1e-4) { lab[j] = s0; cola[fin++] = j; }
      }
      const porRelieve = zonas[hondo] > 0 && hondSuelo[hondo] >= POZO_SUELO;   // fondo en un cruce o parque, hoyo real del suelo
      if (porRelieve) { conservadas[zonas[hondo]]++; }
      if ((prof > POZO_MAX && fin > POZO_CELDAS && urb < POZO_URBANO * fin) || bp) for (let k = 0; k < fin; k++) zz[cola[k]] = F[cola[k]];   // bajo real: se deja
      else if (porRelieve) for (let k = 0; k < fin; k++) { const i = cola[k]; zz[i] = Math.max(F[i], zz[i] - hondSuelo[i]); }   // solo la hondura del suelo
    }
    for (let i = 0; i < N; i++) if (gradArr[4 * i + 2]) zz[i] = F[i];                      // techos: los drena drenarTechos
    window.__hondonadas = { parques: conservadas[1], cruces: conservadas[2] };
  }
  // Techos sin charcos: los obstáculos siguen el relieve (z + 8 m), así que una hondonada del terreno dentro de una
  // manzana dejaba agua retenida sobre el «techo». Relleno de depresiones (priority-flood) solo en celdas de techo,
  // sembrado desde las celdas abiertas: cada techo queda con una bajada mínima (1 mm por celda) hacia la calle.
  function drenarTechos() {
    const vis = new Uint8Array(N), q = monticulo(), v4 = [0, 0, 0, 0];
    for (let i = 0; i < N; i++) {
      const r = (i / W) | 0, c = i - r * W, ob = gradArr[4 * i + 2];
      if (!ob) { vis[i] = 1; if ((c > 0 && gradArr[4 * (i - 1) + 2]) || (c < W - 1 && gradArr[4 * (i + 1) + 2]) || (r > 0 && gradArr[4 * (i - W) + 2]) || (r < H - 1 && gradArr[4 * (i + W) + 2])) q.push(i); }
      else if (r === 0 || c === 0 || r === H - 1 || c === W - 1) { vis[i] = 1; q.push(i); }
    }
    while (q.n) {
      const i = q.pop();
      for (const j of vecinos(i, v4)) {
        if (j < 0 || vis[j] || !gradArr[4 * j + 2]) continue;
        vis[j] = 1; if (zEf[j] < zEf[i] + 0.001) zEf[j] = zEf[i] + 0.001; q.push(j);
      }
    }
  }


  // Entrada del río: componente de "agua" (huecos de GEM-15) que cruza el dominio;
  // se inyecta el caudal en sus celdas de borde más altas (aguas arriba).
  const rio = meta.sin_rio ? [] : meta.rio_entrada ? celdasCauce(meta.rio_entrada, z, W, H, C) : ampliarCauce(detectarRio(agua, z, W, H), z, W, H, C);
  const aporte = new Float32Array(N), perm = new Float32Array(N);
  // Agua de GEM-15 a menos de 1,5 m s.n.m. = mar: actúa como sumidero (el agua sale del dominio)
  for (let i = 0; i < N; i++) perm[i] = agua[i] ? (z[i] < 1.5 ? -1 : 1) : 1 - 0.85 * cob[i] / 255;
  function aplicarRio(Q) {
    aporte.fill(0);
    if (rio.length) { const q = Q / (rio.length * C * C); for (const i of rio) aporte[i] = q; }
    hidro.setFuentes(aporte, perm);
  }
  if (!rio.length) $('ctlRio').hidden = true;

  const escorrentia = new Escorrentia(renderer, meta, hidro, gradTex);
  const lluvia3d = new Lluvia3D();
  scene.add(lluvia3d.obj);

  // Calles (Overture)
  let calles = null;
  const sinCalles = new THREE.DataTexture(new Uint8Array(4), 1, 1); sinCalles.needsUpdate = true;
  if (datos.calles && datos.calles.c.length) {
    carga('Dibujando calles…');
    await new Promise((r) => setTimeout(r, 0));
    calles = new Calles(datos.calles, meta, renderer);
    hidro.setCalles(calles.longitud);
    $('secCalles').hidden = false;
    document.querySelectorAll('.kc').forEach((e) => { e.hidden = false; });
    $('nCalles').textContent = `${fmt(calles.km)} km de vías y ${fmt(calles.nombres.length)} nombres de calles (Overture Maps).`;
    const dl = $('dlCalles');
    for (const n of calles.nombres.slice().sort((a, b) => a.localeCompare(b, 'es'))) { const o = document.createElement('option'); o.value = n; dl.appendChild(o); }
  }

  // -------------------------------------------------------------------------
  // Terreno
  // -------------------------------------------------------------------------
  const sol = new THREE.Vector3(0.35, 0.8, 0.5).normalize();
  const U = {
    uZ: { value: zTex }, uAgua: { value: hidro.textura }, uSat: { value: tex }, uTrz: { value: escorrentia.textura },
    uExag: { value: 3 }, uCelda: { value: C }, uDom: { value: new THREE.Vector2(Wm, Hm) }, uGrid: { value: new Int32Array([W, H]) },
    uSol: { value: sol }, uNiebla: { value: fondo }, uNieblaD: { value: 1.2e-5 },
    uVerAgua: { value: 1 }, uMapa: { value: 0 }, uVerTrz: { value: 1 }, uLuz: { value: 1 },
    uCalles: { value: calles ? calles.textura : sinCalles }, uVerCalles: { value: calles ? 1 : 0 },
    uCapas: { value: sinCalles },
  };
  const terrGeo = new THREE.BufferGeometry();
  {
    const pos = new Float32Array(N * 3);
    for (let r = 0, k = 0; r < H; r++) for (let c = 0; c < W; c++) { pos[k++] = c; pos[k++] = 0; pos[k++] = r; }
    const idx = new Uint32Array((W - 1) * (H - 1) * 6);
    let n = 0;
    for (let r = 0; r < H - 1; r++) for (let c = 0; c < W - 1; c++) {
      const a = r * W + c, b = a + 1, d = a + W, e = d + 1;
      idx[n++] = a; idx[n++] = d; idx[n++] = b; idx[n++] = b; idx[n++] = d; idx[n++] = e;
    }
    terrGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    terrGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  const RAMPA = /* glsl */`
    vec3 rampa(float d){
      vec3 c0 = vec3(0.624,0.878,0.976), c1 = vec3(0.290,0.627,0.949), c2 = vec3(0.102,0.333,0.800), c3 = vec3(0.051,0.149,0.502);
      if (d < 0.3) return mix(c0, c1, clamp((d-0.05)/0.25, 0.0, 1.0));
      if (d < 1.0) return mix(c1, c2, (d-0.3)/0.7);
      return mix(c2, c3, clamp(d-1.0, 0.0, 1.0));
    }`;
  const terrMat = new THREE.ShaderMaterial({
    uniforms: U,
    vertexShader: /* glsl */`
      uniform sampler2D uZ; uniform sampler2D uAgua; uniform float uExag, uCelda, uVerAgua, uMapa; uniform vec2 uDom; uniform ivec2 uGrid;
      varying vec2 vUv; varying vec3 vN; varying vec3 vW; varying float vD;
      float dA(ivec2 p){ vec4 a = texelFetch(uAgua, p, 0); float d = mix(a.r, a.a, uMapa); return d > 0.02 ? d * uVerAgua : 0.0; }
      float eta(ivec2 p){ return texelFetch(uZ, p, 0).r + dA(p); }
      void main(){
        ivec2 ij = ivec2(position.xz); ivec2 mx = uGrid - 1;
        float h = texelFetch(uZ, ij, 0).r;
        float d = dA(ij);
        float eE = eta(ivec2(min(ij.x+1, mx.x), ij.y)), eW = eta(ivec2(max(ij.x-1, 0), ij.y));
        float eN = eta(ivec2(ij.x, max(ij.y-1, 0))), eS = eta(ivec2(ij.x, min(ij.y+1, mx.y)));
        vN = normalize(vec3(-(eE-eW)*uExag/(2.0*uCelda), 1.0, -(eS-eN)*uExag/(2.0*uCelda)));
        vec3 p = vec3((position.x + 0.5)*uCelda - uDom.x*0.5, (h + d)*uExag, (position.z + 0.5)*uCelda - uDom.y*0.5);
        vUv = (position.xz + 0.5) / vec2(uGrid);
        vD = d; vW = p;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: RAMPA + /* glsl */`
      uniform sampler2D uSat; uniform sampler2D uTrz; uniform sampler2D uCalles; uniform sampler2D uCapas; uniform vec3 uSol; uniform vec3 uNiebla; uniform float uNieblaD, uVerTrz, uLuz, uVerCalles;
      varying vec2 vUv; varying vec3 vN; varying vec3 vW; varying float vD;
      void main(){
        vec3 sat = pow(texture2D(uSat, vUv).rgb, vec3(1.18)) * 0.93;   // la costa desértica sale muy clara
        vec3 n = normalize(vN);
        float dif = max(dot(n, uSol), 0.0);
        vec3 col = sat * (0.50 + 0.80*dif) * 1.12 * uLuz;
        vec4 cs = texture2D(uCalles, vUv);
        col = mix(col, cs.rgb * (0.80 + 0.25*dif) * uLuz, cs.a * 0.72 * uVerCalles);
        if (vD > 0.02){
          float a = smoothstep(0.02, 0.12, vD);
          vec3 v = normalize(cameraPosition - vW);
          float sp = pow(max(dot(n, normalize(uSol + v)), 0.0), 80.0) * 0.45;
          col = mix(col, rampa(vD) * (0.78 + 0.32*dif) * uLuz, a*0.88) + sp*a;
        }
        float I = texture2D(uTrz, vUv).r * uVerTrz;
        float a2 = smoothstep(0.10, 1.10, I) * (1.0 - 0.75*smoothstep(0.3, 1.5, vD));
        vec3 tc = mix(vec3(0.13,0.47,0.97), vec3(0.74,0.91,1.0), clamp((I-1.0)*1.3, 0.0, 1.0));
        col = mix(col, tc, a2*0.85);
        vec4 cp = texture2D(uCapas, vUv);          // capas propias (GeoJSON / shapefile)
        col = mix(col, cp.rgb, cp.a);
        float dist = distance(vW, cameraPosition);
        col = mix(col, uNiebla, 1.0 - exp(-dist*uNieblaD));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const terreno = new THREE.Mesh(terrGeo, terrMat);
  terreno.frustumCulled = false;
  scene.add(terreno);

  // -------------------------------------------------------------------------
  // Edificaciones: anillo inferior + anillo superior compartidos; normales planas en el
  // fragment shader (derivadas), así cada vivienda usa sólo 2·n vértices.
  // -------------------------------------------------------------------------
  // Para aligerar la vista 3D: edificios.bin se descarga recién cuando la cámara baja de ED_PEDIR m, se arma en
  // tramos cortos (sin congelar la página) y las viviendas solo se dibujan por debajo de ED_VER m; al cruzar el
  // umbral crecen desde el suelo o se hunden (uCrece). Ocultarlas no cambia la simulación: el agua choca con
  // cobertura.u8, no con esta malla.
  const ED_PEDIR = 8000, ED_VER = 4000, ED_OCULTAR = 4800;      // m de la cámara al punto mirado
  const UB = { uExag: U.uExag, uHE: { value: 1 }, uCrece: { value: 0 }, uSol: U.uSol, uNiebla: U.uNiebla, uNieblaD: U.uNieblaD, uLuz: U.uLuz };
  const ED = { estado: meta.n_edificios ? 'nada' : 'sin', f: 0, cerca: false };
  let edificios = null;
  const avisoBld = (t) => { const e = $('eBld'); if (e) e.textContent = t ?? (meta.n_edificios ? `Aparecen al acercarte a menos de ${fmt(ED_VER / 1000)} km.` : ''); };
  avisoBld();
  async function pedirEdificios() {
    ED.estado = 'bajando'; avisoBld('Cargando edificaciones…');
    try {
      const edif = await bin(base + 'edificios.bin');
      avisoBld('Armando edificaciones 3D…');
      await construirEdificios(edif);
      ED.estado = 'listo'; avisoBld();
    } catch (e) {
      ED.estado = 'error'; avisoBld('No se pudieron cargar las edificaciones.'); console.warn(e);
    }
  }
  async function construirEdificios(edif) {
    // edificios.bin: cabecera 'EDF1' nB nV nI · Int32 primer vértice (Δ con la anterior, dm) · Int16 demás
    // vértices (Δ con el anterior, dm) · Uint16 altura (dm) · Uint8 n.º de vértices · Uint8 techos (índices locales)
    const [nB, nV, nI] = new Uint32Array(edif, 4, 3);
    let o = 16;
    const d0 = new Int32Array(edif, o, 2 * nB); o += 8 * nB;
    const dv = new Int16Array(edif, o, 2 * (nV - nB)); o += 4 * (nV - nB);
    const alt = new Uint16Array(edif, o, nB); o += 2 * nB;
    const ns = new Uint8Array(edif, o, nB); o += nB;
    const techo = new Uint8Array(edif, o, nI);
    const nv = 2 * nV;
    const pos = new Float32Array(nv * 3), aH = new Float32Array(nv), aHB = new Float32Array(nv), idx = new Uint32Array(nI + 6 * nV);
    const xs = new Float32Array(256), yn = new Float32Array(256), gs = new Float32Array(256);
    let v = 0, k = 0, r = 0, t = 0, px = 0, py = 0, t0 = performance.now();
    for (let i = 0; i < nB; i++) {
      if ((i & 2047) === 0 && performance.now() - t0 > 12) { await new Promise((ok) => setTimeout(ok, 0)); t0 = performance.now(); }
      const n = ns[i], h = alt[i] / 10, v0 = v;
      px += d0[2 * i]; py += d0[2 * i + 1];
      let qx = px, qy = py, gmax = -1e9;
      for (let j = 0; j < n; j++) {
        if (j) { qx += dv[2 * r]; qy += dv[2 * r + 1]; r++; }
        xs[j] = qx / 10; yn[j] = qy / 10; gs[j] = zEn(xs[j], Hm - yn[j]); if (gs[j] > gmax) gmax = gs[j];
      }
      for (let j = 0; j < n; j++) {                       // anillo inferior
        pos[3 * v] = xs[j] - Wm / 2; pos[3 * v + 1] = gs[j] - 1; pos[3 * v + 2] = Hm / 2 - yn[j]; aH[v] = 0; aHB[v] = h; v++;
      }
      for (let j = 0; j < n; j++) {                       // anillo superior
        pos[3 * v] = xs[j] - Wm / 2; pos[3 * v + 1] = gmax + 0.2; pos[3 * v + 2] = Hm / 2 - yn[j]; aH[v] = h; aHB[v] = h; v++;
      }
      for (let m = 0, nt = 3 * (n - 2); m < nt; m++) idx[k++] = v0 + n + techo[t++];   // techo
      for (let j = 0; j < n; j++) {                       // muros
        const a = v0 + j, b2 = v0 + (j + 1) % n, c = b2 + n, d = a + n;
        idx[k++] = a; idx[k++] = b2; idx[k++] = c; idx[k++] = a; idx[k++] = c; idx[k++] = d;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aH', new THREE.BufferAttribute(aH, 1));
    g.setAttribute('aHB', new THREE.BufferAttribute(aHB, 1));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const m = new THREE.ShaderMaterial({
      uniforms: UB, side: THREE.DoubleSide,
      vertexShader: /* glsl */`
        attribute float aH; attribute float aHB; uniform float uExag, uHE, uCrece;
        varying vec3 vW; varying float vHB;
        void main(){
          vec3 p = vec3(position.x, position.y*uExag + aH*uHE*uCrece, position.z);
          vW = p; vHB = aHB;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: /* glsl */`
        uniform vec3 uSol; uniform vec3 uNiebla; uniform float uNieblaD, uLuz;
        varying vec3 vW; varying float vHB;
        void main(){
          vec3 n = normalize(cross(dFdx(vW), dFdy(vW)));
          if (dot(n, cameraPosition - vW) < 0.0) n = -n;
          bool techo = abs(n.y) > 0.6;
          float alto = smoothstep(9.0, 25.0, vHB);
          vec3 base = techo ? mix(vec3(0.95,0.91,0.83), vec3(0.80,0.84,0.90), alto) : mix(vec3(0.86,0.74,0.60), vec3(0.62,0.68,0.78), alto);
          float dif = max(dot(n, uSol), 0.0);
          vec3 col = base * (0.55 + 0.6*dif) * uLuz;
          col = mix(col, uNiebla, 1.0 - exp(-distance(vW, cameraPosition)*uNieblaD));
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    edificios = new THREE.Mesh(g, m);
    edificios.frustumCulled = false;
    edificios.visible = false;
    scene.add(edificios);
  }

  // -------------------------------------------------------------------------
  // Puentes de los bypass grabados: solo visuales (el modelo hidráulico no los ve; el agua pasa por debajo).
  // Tablero a lo largo de la vía de arriba, barandas y tres filas de columnas: a ambos lados de la vía de
  // abajo y en su separador central.
  // -------------------------------------------------------------------------
  if (datos.bypass && datos.bypass.bypass.length) {
    const pos = [];
    // caja con centro (x, y) local (norte arriba), ejes unitarios a y b, largo la, ancho lb, entre las cotas z0 y z1
    const caja = (x, y, a, la, b, lb, z0, z1) => {
      const P = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [
        x + a[0] * i * la / 2 + b[0] * j * lb / 2 - Wm / 2, Hm / 2 - (y + a[1] * i * la / 2 + b[1] * j * lb / 2)]);
      const v = (i, zz) => [P[i][0], zz, P[i][1]];
      const cara = (p, q, r, t) => pos.push(...p, ...q, ...r, ...p, ...r, ...t);
      cara(v(0, z1), v(1, z1), v(2, z1), v(3, z1)); cara(v(0, z0), v(3, z0), v(2, z0), v(1, z0));
      for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; cara(v(i, z0), v(j, z0), v(j, z1), v(i, z1)); }
    };
    for (const p of datos.bypass.bypass) {
      if (!p.eje_arriba) continue;
      const [cx, cy] = p.cruce_xy, u = p.eje, w = p.eje_arriba;
      const L = p.tablero_largo_m, A = p.tablero_ancho_m, zt = p.puente, zl = p.puente - p.losa_m;
      caja(cx, cy, w, L, u, A, zl, zt);                                   // tablero
      for (const j of [-1, 1]) {                                          // barandas
        const d = j * (A / 2 - 0.15);
        caja(cx + u[0] * d, cy + u[1] * d, w, L, u, 0.3, zt, zt + 1.1);
      }
      const nc = Math.max(2, Math.round((A - 2) / 4) + 1);                // columnas cada ~4 m bajo el tablero
      for (const t of [-(p.ancho_m / 2 + 0.6), 0, p.ancho_m / 2 + 0.6]) {
        for (let k = 0; k < nc; k++) {
          const sa = -A / 2 + 1 + k * (A - 2) / (nc - 1);
          caja(cx + w[0] * t + u[0] * sa, cy + w[1] * t + u[1] * sa, w, 0.9, u, 0.9, p.fondo - 0.5, zl);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    const puentes = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { uExag: U.uExag, uSol: U.uSol, uNiebla: U.uNiebla, uNieblaD: U.uNieblaD, uLuz: U.uLuz },
      vertexShader: /* glsl */`
        uniform float uExag; varying vec3 vW;
        void main(){ vec3 p = vec3(position.x, position.y*uExag, position.z); vW = p; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
      fragmentShader: /* glsl */`
        uniform vec3 uSol; uniform vec3 uNiebla; uniform float uNieblaD, uLuz; varying vec3 vW;
        void main(){
          vec3 n = normalize(cross(dFdx(vW), dFdy(vW)));
          if (dot(n, cameraPosition - vW) < 0.0) n = -n;
          vec3 base = abs(n.y) > 0.6 ? vec3(0.62, 0.62, 0.60) : vec3(0.80, 0.79, 0.75);   // asfalto arriba, concreto
          vec3 col = base * (0.55 + 0.6*max(dot(n, uSol), 0.0)) * uLuz;
          col = mix(col, uNiebla, 1.0 - exp(-distance(vW, cameraPosition)*uNieblaD));
          gl_FragColor = vec4(col, 1.0);
        }`,
      side: THREE.DoubleSide,
    }));
    puentes.frustumCulled = false;
    scene.add(puentes);
  }

  // -------------------------------------------------------------------------
  // Estado de la simulación y controles
  // -------------------------------------------------------------------------
  const S = { I: 1, dur: 6, loss: 0.5, rio: 0, vel: 12, n: 0.035, pausa: false, t: 0, dt: 2, est: { volumen: 0, max: 0, area10: 0, area50: 0, calles10: 0, calles30: 0 }, lluvia3d: true,
    tipo: datos.lluvia ? (datos.lluvia.tipo_inicial || 'diseno') : 'libre', hieto: null };
  const LL = datos.lluvia;

  let pines = null, capas = null;
  function reiniciar() {
    S.t = 0; S.est = { volumen: 0, max: 0, area10: 0, area50: 0, calles10: 0, calles30: 0 };
    S.corrida = (S.corrida || 0) + 1;                // el mapa 2D vuelve a leer tras un reinicio
    hidro.limpiar(); escorrentia.reiniciar(); if (pines) pines.reiniciarSeries();
  }

  function slider(id, out, f, set) {
    const s = $(id), o = $(out);
    const upd = (manual) => { const v = parseFloat(s.value); o.textContent = f(v); set(v, manual); };
    s.addEventListener('input', () => upd(true)); upd(false);
    return (v) => { s.value = v; upd(false); };
  }
  slider('rI', 'oI', (v) => `${fmt(v, 1)} mm/h`, (v, m) => { S.I = v; if (m) armarEscenario(); });
  slider('rDur', 'oDur', (v) => `${fmt(v, 1)} h`, (v, m) => { S.dur = v; if (m) armarEscenario(); });
  slider('rLoss', 'oLoss', (v) => `${fmt(v, 1)} mm/h`, (v) => { S.loss = v; });
  slider('rRio', 'oRio', (v) => `${fmt(v)} m³/s`, (v) => { S.rio = v; aplicarRio(v); });
  slider('rVel', 'oVel', (v) => `${v} pasos`, (v) => { S.vel = v; });
  slider('rN', 'oN', (v) => v.toFixed(3), (v) => { S.n = v; });
  slider('rDens', 'oDens', (v) => `${fmt(v / 1000)} mil`, (v) => { escorrentia.cuantas = v; });
  slider('rTrail', 'oTrail', (v) => `${v.toFixed(1)} s`, (v) => { escorrentia.estelaS = v; });
  slider('rExag', 'oExag', (v) => `${v.toFixed(1)}×`, (v) => { U.uExag.value = v; });
  slider('rBld', 'oBld', (v) => `${v.toFixed(1)}×`, (v) => { UB.uHE.value = v; });

  // ---- Escenarios de lluvia (IDF de SENAMHI, PISCOp o libre) --------------------------
  function armarEscenario() {
    const v = (id) => $(id).value;
    if (S.tipo === 'diseno' && LL) S.hieto = ESC.diseno(LL, { T: +v('sT'), D: +v('sD'), clima: v('sClima'), banda: v('sBanda'), arf: $('cArf').checked });
    else if (S.tipo === 'historico' && LL) S.hieto = ESC.historico(LL, v('sEvento'));
    else S.hieto = ESC.libre(LL, { I: S.I, D: S.dur, clima: LL ? v('sClima') : 'actual' });
    $('tEsc').textContent = S.hieto.titulo;
    $('nEsc').textContent = S.hieto.detalle;
    ESC.dibujarHietograma($('gHieto'), S.hieto, 0);
    reiniciar();
  }
  if (LL) {
    for (const e of LL.pisco.eventos) {
      const o = document.createElement('option'); o.value = e.id;
      o.textContent = `${e.nombre} · ${e.periodo} · ${fmt(e.total_mm, 1)} mm`; $('sEvento').appendChild(o);
    }
    if (LL.evento_inicial) $('sEvento').value = LL.evento_inicial;
  } else {
    document.querySelectorAll('#segTipo [data-tipo="diseno"], #segTipo [data-tipo="historico"]').forEach((b) => { b.disabled = true; b.title = 'Sin datos de lluvia para esta ciudad'; });
  }
  const paneles = { diseno: 'pDiseno', historico: 'pHistorico', libre: 'pLibre' };
  function elegirTipo(t) {
    S.tipo = t;
    document.querySelectorAll('#segTipo [data-tipo]').forEach((b) => { b.classList.toggle('on', b.dataset.tipo === t); b.setAttribute('aria-checked', b.dataset.tipo === t); });
    for (const [k, id] of Object.entries(paneles)) $(id).hidden = k !== t;
    armarEscenario();
  }
  document.querySelectorAll('#segTipo [data-tipo]').forEach((b) => b.addEventListener('click', () => elegirTipo(b.dataset.tipo)));
  for (const id of ['sT', 'sD', 'sClima', 'sBanda', 'cArf', 'sEvento']) $(id).addEventListener('change', armarEscenario);
  addEventListener('resize', () => ESC.dibujarHietograma($('gHieto'), S.hieto, S.t));
  $('cObs').addEventListener('change', (e) => aplicarObstaculos(e.target.checked));
  $('cWater').addEventListener('change', (e) => { U.uVerAgua.value = e.target.checked ? 1 : 0; });
  $('cTraz').addEventListener('change', (e) => { U.uVerTrz.value = e.target.checked ? 1 : 0; });
  $('cLluvia3d').addEventListener('change', (e) => { S.lluvia3d = e.target.checked; });
  document.querySelectorAll('[data-mapa]').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('[data-mapa]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
    U.uMapa.value = +b.dataset.mapa;
  }));
  $('bPause').addEventListener('click', (e) => {
    S.pausa = !S.pausa;
    e.currentTarget.textContent = S.pausa ? 'Reanudar' : 'Pausar';
    e.currentTarget.setAttribute('aria-pressed', S.pausa);
  });
  $('bReset').addEventListener('click', reiniciar);
  $('tPanel').addEventListener('click', () => {
    const p = $('panel'); p.classList.toggle('closed'); $('tPanel').setAttribute('aria-expanded', !p.classList.contains('closed'));
  });
  $('bExp').addEventListener('click', () => exportarASC(hidro, meta, ciudad));

  aplicarObstaculos(true);
  aplicarRio(0);

  // -------------------------------------------------------------------------
  // Vistas
  // -------------------------------------------------------------------------
  const zMedia = z.reduce((a, b) => a + b, 0) / N;
  const vistas = { general: null };
  const vb = $('views');
  const boton = (key, txt) => {
    const b = document.createElement('button'); b.className = 'btn'; b.dataset.view = key; b.textContent = txt; vb.appendChild(b);
    b.addEventListener('click', () => { vb.querySelectorAll('.btn').forEach((x) => x.classList.toggle('on', x === b)); irA(key, false); });
    return b;
  };
  boton('general', 'General').classList.add('on');
  meta.vistas.forEach((v, i) => { vistas['v' + i] = v; boton('v' + i, v.nombre); });

  let anim = null;
  function irA(key, inmediato) {
    const ex = U.uExag.value, L = Math.max(Wm, Hm);
    let t, p;
    if (key === 'general') { t = new THREE.Vector3(0, zMedia * ex, 0); p = t.clone().add(new THREE.Vector3(0, L * 0.42, L * 0.72)); }
    else {
      const v = vistas[key], xe = v.x, ys = Hm - v.y;
      t = new THREE.Vector3(xe - Wm / 2, zEn(xe, ys) * ex, ys - Hm / 2);
      p = t.clone().add(new THREE.Vector3(0, v.dist * 0.62, v.dist));
    }
    if (inmediato) { camera.position.copy(p); controls.target.copy(t); controls.update(); anim = null; return; }
    anim = { p0: camera.position.clone(), t0: controls.target.clone(), p1: p, t1: t, k: 0 };
  }
  function volarA(xe, ys, dist = 900) {
    const ex = U.uExag.value, t = new THREE.Vector3(xe - Wm / 2, zEn(xe, ys) * ex, ys - Hm / 2);
    anim = { p0: camera.position.clone(), t0: controls.target.clone(), p1: t.clone().add(new THREE.Vector3(0, dist * 0.62, dist)), t1: t, k: 0 };
    vb.querySelectorAll('.btn').forEach((x) => x.classList.remove('on'));
  }
  function animar(dt) {
    if (!anim) return;
    anim.k = Math.min(1, anim.k + dt / 1.6);
    const k = anim.k, e = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
    camera.position.lerpVectors(anim.p0, anim.p1, e); controls.target.lerpVectors(anim.t0, anim.t1, e);
    if (anim.k >= 1) anim = null;
  }

  // -------------------------------------------------------------------------
  // Sonda: clic en el terreno → cota y tirante
  // -------------------------------------------------------------------------
  const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
  let sonda = null, down = null;
  canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || e.button !== 0) { down = null; return; }
    down = null;
    const rc = canvas.getBoundingClientRect();
    ptr.set(((e.clientX - rc.left) / rc.width) * 2 - 1, -((e.clientY - rc.top) / rc.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const hit = intersectarTerreno(ray.ray);
    if (!hit) { sonda = null; $('sonda').hidden = true; return; }
    sonda = { ...hit, sx: e.clientX, sy: e.clientY };
    actualizarSonda();
  });
  function intersectarTerreno(r) {
    const ex = U.uExag.value, o = r.origin, d = r.direction, paso = C * 0.5;
    let prev = null;
    for (let t = 0; t < 120000; t += paso) {
      const x = o.x + d.x * t, y = o.y + d.y * t, zz = o.z + d.z * t;
      const xe = x + Wm / 2, ys = zz + Hm / 2;
      const dentro = xe >= 0 && ys >= 0 && xe < Wm && ys < Hm;
      if (dentro && y <= zEn(xe, ys) * ex) return { xe, ys };
      if (!dentro && prev && (y < meta.zmin * ex)) return null;
      prev = dentro;
    }
    return null;
  }
  function actualizarSonda() {
    if (!sonda) return;
    const c = Math.min(W - 1, Math.floor(sonda.xe / C)), r = Math.min(H - 1, Math.floor(sonda.ys / C));
    const w = hidro.celda(c, r), i = r * W + c, g = pines.coords(sonda.xe, sonda.ys);
    const via = calles && calles.cercana(sonda.xe, sonda.ys);
    const el = $('sonda');
    if (!sonda.html) {
      el.innerHTML = `<button class="x" aria-label="Cerrar">✕</button>` +
        (via ? `<div class="calle">${via.nombre || 'Vía sin nombre'} <span class="muted">· ${TIPO_VIA[via.nivel]}</span></div>` : '') +
        `Terreno <b>${fmt(z[i], 1)} m s.n.m.</b>${agua[i] ? ' · cauce' : ''}${cob[i] >= UMBRAL_OBST ? ' · manzana' : ''}<br>` +
        `Tirante actual <b data-s="d"></b><br>Tirante máximo <b data-s="m"></b><br>` +
        `<span class="muted">${g.lat.toFixed(6)}, ${g.lon.toFixed(6)}<br>UTM 18S ${fmt(g.E, 0)} E · ${fmt(g.N, 0)} N</span><br>` +
        (capas ? capas.htmlConsulta(sonda.xe, sonda.ys) : '') +
        `<button class="btn primary">📍 Fijar pin aquí</button>`;
      el.querySelector('.x').onclick = () => { sonda = null; el.hidden = true; };
      el.querySelector('.btn').onclick = () => { pines.agregar(sonda.xe, sonda.ys); sonda = null; el.hidden = true; abrirPanel(); };
      sonda.html = true;
    }
    el.querySelector('[data-s=d]').textContent = `${fmt(w.d, 2)} m`;
    el.querySelector('[data-s=m]').textContent = `${fmt(w.dmax, 2)} m`;
    el.style.left = Math.min(sonda.sx, innerWidth - 250) + 'px'; el.style.top = sonda.sy + 'px'; el.hidden = false;
  }
  function abrirPanel() { const p = $('cPines'); if (p.classList.contains('closed')) $('tPines').click(); }
  $('tPines').addEventListener('click', () => {
    const p = $('cPines'), cerrado = p.classList.toggle('closed');
    $('tPines').textContent = cerrado ? 'Mostrar' : 'Ocultar'; $('tPines').setAttribute('aria-expanded', !cerrado);
  });

  // Nombre de la calle bajo el cursor
  let ultimoMov = 0;
  canvas.addEventListener('pointermove', (e) => {
    const et = $('etiqueta');
    if (!calles || !U.uVerCalles.value || e.buttons) { et.hidden = true; return; }
    const ahora = performance.now(); if (ahora - ultimoMov < 90) return; ultimoMov = ahora;
    const rc = canvas.getBoundingClientRect();
    ptr.set(((e.clientX - rc.left) / rc.width) * 2 - 1, -((e.clientY - rc.top) / rc.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const hit = camera.position.distanceTo(controls.target) < 6000 ? intersectarTerreno(ray.ray) : null;
    const via = hit && calles.cercana(hit.xe, hit.ys);
    if (!via || !via.nombre) { et.hidden = true; return; }
    et.textContent = via.nombre; et.style.left = e.clientX + 'px'; et.style.top = e.clientY + 'px'; et.hidden = false;
  });
  canvas.addEventListener('pointerleave', () => { $('etiqueta').hidden = true; });

  // Pines
  pines = new Pines({
    scene, meta, ciudad, z, zEn, hidro, calles, exag: () => U.uExag.value, lista: $('pines'),
    irA: (xe, ys, d) => volarA(xe, ys, d),
    aviso: (t) => avisoIr(t),
  });
  pines.render();

  // Capas propias: GeoJSON y shapefiles del usuario
  capas = new Capas({
    meta, renderer, hidro, uniforme: U.uCapas, lista: $('capas'), paneles: { cenepred: $('capasCen') },
    escena: scene, zEn, uExag: U.uExag,
    irA: (xe, ys, d) => volarA(xe, ys, d),
    aviso: (t, alerta) => { const n = $('nCapas'); n.textContent = t; n.classList.toggle('alerta', !!alerta); },
  });
  // Límites distritales de la escena (si los trae): una capa por distrito, solo contorno
  // y manzanas (INEI 2025) con contorno discontinuo blanco, debajo de los límites
  const leer = (f) => fetch(base + f).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const leerBin = (f) => fetch(base + f).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
  // manzanas.bin (python/manzanas_bin.py): vértices en dm relativos a (x0, y0) y Δ entre vértices; ya en metros de
  // la escena, así que no hay que proyectar 166 mil coordenadas. Devuelve lo mismo que capas.leerGeoJSON.
  function manzanasBin(buf) {
    if (new TextDecoder().decode(new Uint8Array(buf, 0, 4)) !== 'MZN1') throw new Error('manzanas.bin con formato desconocido');
    const [nB, nV, nJ] = new Uint32Array(buf, 4, 3);
    let o = 16;
    const d0 = new Int32Array(buf, o, 2 * nB); o += 8 * nB;
    const dv = new Int16Array(buf, o, 2 * (nV - nB)); o += 4 * (nV - nB);
    const ns = new Uint16Array(buf, o, nB); o += 2 * nB;
    const P = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, o, nJ)));
    const rasgos = [];
    let px = 0, py = 0, r = 0;
    for (let i = 0; i < nB; i++) {
      px += d0[2 * i]; py += d0[2 * i + 1];
      let qx = px, qy = py, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      const an = new Array(ns[i] + 1);
      for (let j = 0; j < ns[i]; j++) {
        if (j) { qx += dv[2 * r]; qy += dv[2 * r + 1]; r++; }
        const xe = qx / 10, ys = Hm - qy / 10;
        an[j] = [xe, ys];
        if (xe < x0) x0 = xe; if (xe > x1) x1 = xe; if (ys < y0) y0 = ys; if (ys > y1) y1 = ys;
      }
      an[ns[i]] = an[0];                                   // anillo cerrado, como en GeoJSON
      const id = P.id[i];
      rasgos.push({ props: { id, manzana: id.slice(11), zona: id.slice(6, 11), distrito: P.distritos[P.d[i]], ubigeo: id.slice(0, 6), 'área (m²)': P.area[i] },
        partes: [{ t: 'pol', anillos: [an] }], bbox: [x0, y0, x1, y1] });
    }
    return { rasgos, nota: null };
  }
  // Capas del CENEPRED (SIGRID · escenario de riesgo por inundaciones, FEN 2026-2027), con filtros por nivel
  const NIV = ['Muy alto', 'Alto', 'Medio', 'Bajo'], NIVF = ['Muy alta', 'Alta', 'Media', 'Baja'];
  const COLN = ['#ff0000', '#ffaa00', '#ffff00', '#38a800'];          // colores de la leyenda del SIGRID
  const colores = (vals) => Object.fromEntries(vals.map((v, i) => [v, COLN[i]]));
  const cargarCenepred = async (rg, bp) => {
    try {
      await capas.agregarRaster('Mapa de susceptibilidad', base + 'cenepred_susceptibilidad.png', {
        campo: 'susceptibilidad', etiqueta: 'Susceptibilidad', opacidad: 0.45, panel: 'cenepred', visible: false,
        clases: NIVF.map((v, i) => ({ valor: 4 - i, etiqueta: v, color: COLN[i] })),
        nota: 'Inundaciones y aniegos por lluvias intensas (FEN 2026-2027): pendiente, altura sobre el drenaje (HAND) y número de curva.' });
    } catch (e) { console.warn(e); }
    if (rg) {
      const dist = [...new Set(rg.features.map((f) => f.properties.distrito))].sort((a, b) => a.localeCompare(b, 'es'));
      capas.agregar('Nivel de riesgo', capas.leerGeoJSON(rg), {
        relleno: 0.55, grosor: 0.5, volar: false, silencioso: true, panel: 'cenepred', abierta: true,
        estilo: { campo: 'riesgo', colores: colores(NIV) },
        filtros: [{ campo: 'riesgo', etiqueta: 'Riesgo', valores: NIV },
          { campo: 'susceptibilidad', etiqueta: 'Susceptibilidad', valores: NIVF },
          { campo: 'vulnerabilidad', etiqueta: 'Vulnerabilidad', valores: NIVF },
          { campo: 'distrito', etiqueta: 'Distrito', valores: dist }],
        sumas: [{ campo: 'población', etiqueta: 'Población' }, { campo: 'viviendas', etiqueta: 'Viviendas' },
          { campo: 'menores de 5', etiqueta: 'Menores de 5 años' }, { campo: 'mayores de 65', etiqueta: 'Mayores de 65 años' },
          { campo: 'establec. de salud', etiqueta: 'Establecimientos de salud' }, { campo: 'instituciones educ.', etiqueta: 'Instituciones educativas' }],
        nota: 'Riesgo = susceptibilidad ∩ vulnerabilidad, por manzana censal (Censos 2025).' });
    }
    if (bp) capas.agregar('Paso a desnivel / bypass', capas.leerGeoJSON(bp), {
      volar: false, silencioso: true, panel: 'cenepred',
      estilo: { campo: 'afectación', colores: { 'Posible afectación': '#d4145a', 'Sin afectación': '#2563eb' } },
      filtros: [{ campo: 'afectación', etiqueta: 'Aniegos', valores: ['Posible afectación', 'Sin afectación'] }] });
  };
  // Mapa 2D: barra de simulación (izquierda) y barra del CENEPRED (derecha), sobre OpenStreetMap
  const bSim = $('barraSim'), bCen = $('barraCen');
  const abiertas = { sim: true, cen: true };
  const margen = () => ({
    izq: !bSim.hidden ? bSim.getBoundingClientRect().right : 0,
    der: !bCen.hidden ? innerWidth - bCen.getBoundingClientRect().left : 0,
  });
  const m2d = new Mapa2D({ meta, hidro, capas, canvas: $('c2d'), popup: $('sonda2d'), tiempo: () => S.t, alCambiar: (msg) => pintarM2d(msg), margen });
  // En el 2D no se simula: al entrar se pausa (y se reanuda al volver si corría) y el 3D deja de dibujarse
  let en2d = false, corria = false;
  const aplicarVista = () => {
    bSim.hidden = !(en2d && abiertas.sim); $('bsAbrir').hidden = !(en2d && !abiertas.sim);
    bCen.hidden = !(en2d && abiertas.cen); $('bcAbrir').hidden = !(en2d && !abiertas.cen);
    for (const id of ['panel', 'title', 'derecha', 'esquina', 'hint']) if ($(id)) $(id).hidden = en2d;
    atribucion();
    $('osmAttr').style.right = (margen().der + 8) + 'px';
    if (en2d) {
      $('sonda').hidden = true;
      if (m2d.corrida !== S.corrida) { m2d.calculado = null; m2d.corrida = S.corrida; }
      m2d.abrir();
    } else m2d.cerrar();
    document.querySelectorAll('#vista [data-v]').forEach((b) => { const on = (b.dataset.v === '2d') === en2d; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
  };
  document.querySelectorAll('#vista [data-v]').forEach((b) => { b.onclick = () => {
    const a2d = b.dataset.v === '2d'; if (a2d === en2d) return;
    if (a2d) { corria = !S.pausa; if (corria) $('bPause').click(); }
    else if (corria && S.pausa) $('bPause').click();
    en2d = a2d; aplicarVista();
  }; });
  $('bsCerrar').onclick = () => { abiertas.sim = false; aplicarVista(); };
  $('bsAbrir').onclick = () => { abiertas.sim = true; aplicarVista(); };
  $('bcCerrar').onclick = () => { abiertas.cen = false; aplicarVista(); };
  $('bcAbrir').onclick = () => { abiertas.cen = true; aplicarVista(); };
  const redibujar = () => { m2d.agrupar(); m2d.dibujar(); pintarM2d(); };
  $('m2dAct').onclick = () => m2d.calcular();
  // «Correr hasta el final»: mismos pasos que el bucle del 3D, en tandas y sin dibujar, hasta que termina la lluvia
  let corriendoFin = false;
  const finLluvia = () => ESC.duracionS(S.hieto);
  const botonFin = () => {
    const b = $('m2dFin'), fin = S.t >= finLluvia();
    b.textContent = corriendoFin ? 'Detener' : fin ? 'La lluvia ya terminó' : `Correr hasta el final (${hora(finLluvia())} h)`;
    b.disabled = !corriendoFin && fin;
  };
  $('m2dFin').onclick = async () => {
    if (corriendoFin) { corriendoFin = false; return; }
    corriendoFin = true; botonFin(); $('m2dProg').hidden = false;
    const tFin = finLluvia(), t0 = S.t, perdida = S.loss / 3.6e6;
    let tanda = 60;
    while (corriendoFin && en2d && S.t < tFin) {
      const r0 = performance.now();
      for (let k = 0; k < tanda && S.t < tFin; k++) {
        const hmax = Math.max(S.est.max, 0.05) + (S.rio > 0 ? 2 : 0);
        S.dt = Math.min(3, Math.max(0.2, 0.6 * C / (Math.sqrt(9.81 * hmax) + 1)));
        hidro.pasos(1, S.dt, ESC.tasa(S.hieto, S.t) / 3.6e6, perdida, S.n);
        S.t += S.dt;
      }
      S.est = hidro.estadisticas();                    // lectura de la GPU: también marca el ritmo
      if (!isFinite(S.est.max) || !isFinite(S.est.volumen)) { console.warn('Simulación inestable: se detiene'); break; }
      const ms = performance.now() - r0;
      tanda = Math.max(20, Math.min(4000, Math.round(tanda * 250 / Math.max(ms, 1))));  // ~¼ s por tanda: menos esperas a la GPU
      $('m2dProg').firstElementChild.style.width = `${(100 * (S.t - t0) / Math.max(1, tFin - t0)).toFixed(1)}%`;
      $('m2dInfo').textContent = `Simulando sin dibujar… ${hora(S.t)} de ${hora(tFin)} h`;
      await new Promise((ok) => setTimeout(ok, 0));
    }
    corriendoFin = false; $('m2dProg').hidden = true;
    await m2d.calcular(); botonFin();
  };
  $('m2dMz').onchange = (e) => { m2d.verManzanas = e.target.checked; m2d.dibujar(); };
  const atribucion = () => {
    const A = $('osmAttr'); A.hidden = !(en2d && teselado(m2d.fondo));
    const osm = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">colaboradores de OpenStreetMap</a>';
    A.innerHTML = m2d.fondo === 'esri' ? 'Esri, HERE, Garmin, ' + osm : m2d.fondo === 'carto' ? osm + ' © <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>' : osm;
    $('m2dClave').hidden = !necesitaClave(m2d.fondo);
  };
  $('m2dFondo').value = m2d.fondo;
  $('m2dFondo').onchange = (e) => { m2d.fondo = e.target.value; atribucion(); m2d.dibujar(); };
  $('m2dClaveOk').onclick = () => {
    const v = $('m2dClaveTxt').value.trim(); if (!v) return;
    try { localStorage.setItem('cartoKey', v); } catch (e) { /* sin almacenamiento */ }
    $('m2dClaveTxt').value = ''; atribucion(); m2d.dibujar();
  };
  $('m2dCSV').onclick = () => m2d.csv();
  $('m2dEnc').onclick = () => { m2d.ajustar(true); m2d.dibujar(); };
  capas.alDibujar = () => { if (m2d.activo) redibujar(); };
  const chip = (c) => `<i class="ch" style="background:${c}"></i>`;
  const n0 = (v) => v.toLocaleString('es-PE');
  const hora = (t) => `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}`;
  function pintarM2d(msg) {
    if (msg) { $('m2dInfo').textContent = msg; return; }
    botonFin();
    $('m2dInfo').textContent = m2d.calculado == null ? 'Aún no se lee la simulación.'
      : m2d.calculado === 0 ? 'La simulación aún no empieza: córrela en «Simulación 3D» y vuelve.'
      : `Tirante máximo alcanzado hasta las ${hora(m2d.calculado)} h de la simulación (${$('tEsc').textContent}), en la manzana o a menos de 8 m de su borde.`;
    const T = m2d.total || { mz: 0, cx: 0, udu: 0, mzAf: 0, cxAf: 0, uduAf: 0 }, K = m2d.kpi || AFECTACION.map(() => ({ mz: 0, cx: 0, udu: 0 }));
    const pct = (a, b) => (b ? `${(100 * a / b).toLocaleString('es-PE', { maximumFractionDigits: 1 })} %` : '—');
    const hayCx = !!m2d.cx;
    $('m2dKpi').innerHTML = `<div class="kpi"><span>Manzanas inundadas</span><b>${n0(T.mzAf)}</b><small>${pct(T.mzAf, T.mz)} de ${n0(T.mz)} manzanas</small></div>` +
      (hayCx ? `<div class="kpi"><span>Conexiones afectadas</span><b>${n0(T.cxAf)}</b><small>${pct(T.cxAf, T.cx)} de ${n0(T.cx)} · ${n0(T.uduAf)} unidades de uso</small></div>`
        : '<div class="kpi"><span>Conexiones afectadas</span><b>—</b><small>sin datos de conexiones</small></div>');
    $('m2dSimLey').innerHTML = `<table><thead><tr><th>Nivel de agua (≥ 10 cm)</th><th>Manzanas</th>${hayCx ? '<th>Conexiones</th>' : ''}</tr></thead><tbody>` +
      AFECTACION.slice(1).map((a, i) => `<tr><td>${chip(a.color)}${a.k}<small>${a.rango}</small></td><td>${n0(K[i + 1].mz)}</td>${hayCx ? `<td>${n0(K[i + 1].cx)}</td>` : ''}</tr>`).join('') +
      `<tr class="tot"><td>Total afectado</td><td>${n0(T.mzAf)}</td>${hayCx ? `<td>${n0(T.cxAf)}</td>` : ''}</tr></tbody></table>`;
  }

  // filtro de distritos de la barra de nivel de agua (manzanas pintadas y KPI)
  function armarDistritos() {
    const conteo = new Map();
    for (const r of m2d.bloques || []) conteo.set(r.props.distrito, (conteo.get(r.props.distrito) || 0) + 1);
    const lista = [...conteo.keys()].filter(Boolean).sort((a, b) => conteo.get(b) - conteo.get(a));
    // desplegable: todos los distritos o uno a la vez (los demás quedan en distritosOff)
    const el = $('m2dDist');
    el.innerHTML = '<option value="">Todos los distritos</option>' + lista.map((d) => `<option value="${d}">${d}</option>`).join('');
    el.onchange = () => {
      m2d.distritosOff = new Set(el.value ? lista.filter((d) => d !== el.value) : []);
      redibujar();
    };
  }

  Promise.all([leerBin('manzanas.bin'), leer('limite.geojson'), leer('cenepred_riesgo.geojson'), leer('cenepred_bypass.geojson'), leer('conexiones_manzana.json')]).then(async ([mz, gj, rg, bp, cx]) => {
    await cargarCenepred(rg, bp);
    capas.apagarPanel('cenepred', true);            // el CENEPRED no se dibuja sobre el 3D: vive en el mapa 2D
    if (mz) capas.agregar('Manzanas (INEI 2025)', manzanasBin(mz),
      { color: '#ffffff', relleno: 0, grosor: 0.8, discontinuo: true, volar: false, silencioso: true });
    const COL = ['#e0245e', '#7a3fd1', '#d97706', '#0e7490'];
    if (gj) (gj.features || []).forEach((f, i) => capas.agregar((f.properties && f.properties.nombre) || 'Límite', capas.leerGeoJSON(f),
      { color: COL[i % COL.length], relleno: 0, grosor: 4, volar: false, silencioso: true }));
    const por = (f) => capas.capas.find(f);
    m2d.usar({ manzanas: por((c) => c.nombre === 'Manzanas (INEI 2025)'), riesgo: por((c) => c.panel === 'cenepred' && c.nombre === 'Nivel de riesgo'),
      bypass: por((c) => c.panel === 'cenepred' && /bypass/.test(c.nombre)), susc: por((c) => c.panel === 'cenepred' && c.raster),
      limites: capas.capas.filter((c) => !c.panel && c.grosor === 4) });
    if (cx && cx.manzanas) m2d.ponerConexiones(cx);
    armarDistritos();
    if (!capas.capas.some((c) => c.panel === 'cenepred')) { $('vista').remove(); bSim.remove(); bCen.remove(); $('bcAbrir').remove(); $('bsAbrir').remove(); }
    aplicarVista();
    setTimeout(() => m2d.prepararCeldas(), 3000);   // en segundo plano, para que el 2D abra al instante
  });
  $('fCapas').addEventListener('change', async (e) => { await capas.cargarArchivos(e.target.files); e.target.value = ''; });
  $('bCapas').addEventListener('click', () => $('fCapas').click());
  let arrastre = 0;
  addEventListener('dragenter', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { arrastre++; $('soltar').hidden = false; } });
  addEventListener('dragleave', () => { arrastre = Math.max(0, arrastre - 1); if (!arrastre) $('soltar').hidden = true; });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', async (e) => {
    e.preventDefault(); arrastre = 0; $('soltar').hidden = true;
    if (e.dataTransfer && e.dataTransfer.files.length) { abrirSeccionCapas(); await capas.cargarArchivos(e.dataTransfer.files); }
  });
  function abrirSeccionCapas() { const p = $('panel'); if (p.classList.contains('closed')) $('tPanel').click(); $('secCapas').scrollIntoView({ block: 'nearest' }); }
  function avisoIr(t) {
    const n = $('nIr'), orig = n.dataset.orig || (n.dataset.orig = n.textContent);
    n.textContent = t; n.style.color = '#b4540a';
    clearTimeout(avisoIr.t); avisoIr.t = setTimeout(() => { n.textContent = orig; n.style.color = ''; }, 3500);
  }
  $('fIr').addEventListener('submit', (e) => {
    e.preventDefault();
    const txt = $('tIr').value.trim();
    if (!txt) return;
    const nums = txt.match(/-?\d+(?:\.\d+)?/g);
    let pos = null;
    if (nums && nums.length === 2 && /^[-\d\s.,;°NSEOW]+$/i.test(txt)) {
      let [a, b] = nums.map(Number);
      if (Math.abs(a) <= 90 && Math.abs(b) <= 180) {               // lat, lon (acepta lon, lat)
        if (Math.abs(a) > 20 && Math.abs(b) < 20) [a, b] = [b, a];
        pos = pines.desdeGeo(a, b);
      } else {                                                       // UTM: Este Norte (acepta Norte Este)
        if (a > 1e6 && b < 1e6) [a, b] = [b, a];
        pos = pines.desdeUTM(a, b);
      }
      if (!pos) return avisoIr('Esa coordenada está fuera de la escena de ' + meta.nombre + '.');
    } else if (calles) {
      const r = calles.buscar(txt, 1);
      if (!r.length) return avisoIr('No encontré una calle con ese nombre.');
      pos = calles.ubicar(r[0]); $('tIr').value = r[0];
    } else return avisoIr('Escribe coordenadas: latitud, longitud o Este Norte (UTM 18S).');
    pines.agregar(pos.xe, pos.ys); volarA(pos.xe, pos.ys, 900);
  });
  pines.alCambiar = (n) => { $('nPines').textContent = n ? `(${n})` : ''; if (n) abrirPanel(); };
  $('bPinCSV').onclick = () => pines.exportarCSV();
  $('bPinGJ').onclick = () => pines.exportarGeoJSON();
  $('bPinSerie').onclick = () => pines.exportarSerie();
  $('bPinLink').onclick = (e) => {
    const b = e.currentTarget;
    const ok = () => { b.textContent = '¡Copiado!'; setTimeout(() => (b.textContent = 'Copiar enlace'), 1500); };
    if (navigator.clipboard) navigator.clipboard.writeText(pines.enlace()).then(ok, () => prompt('Copia este enlace:', pines.enlace()));
    else prompt('Copia este enlace:', pines.enlace());
  };

  // Nombres de calles sobre el terreno (se cargan aparte: si el CDN falla, el resto sigue funcionando)
  let etiquetas = null;
  if (calles) {
    import('./etiquetas.js').then((m) => {
      etiquetas = new m.Etiquetas({ calles, zEn, Wm, Hm, exag: () => U.uExag.value, camera, canvas });
      etiquetas.visible = $('cNombres').checked;
      scene.add(etiquetas.grupo);
    }).catch((e) => { console.warn('Nombres de calles no disponibles:', e); $('cNombres').parentElement.hidden = true; });
    $('cNombres').addEventListener('change', (e) => { if (etiquetas) etiquetas.visible = e.target.checked; });
  }

  // Calles: mostrar / más afectadas
  if (calles) {
    $('cCalles').addEventListener('change', (e) => { U.uVerCalles.value = e.target.checked ? 1 : 0; });
    $('bAfect').addEventListener('click', () => {
      const lista = calles.afectadas(hidro.rejilla(3), 0.3, 10), ol = $('lAfect');
      ol.innerHTML = lista.length ? '' : '<li class="muted" style="cursor:default">Ninguna calle con nombre supera 30 cm todavía.</li>';
      for (const a of lista) {
        const li = document.createElement('li');
        li.innerHTML = `<b>${a.nombre}</b> <span>${fmt(a.km, 2)} km · máx ${fmt(a.dmax, 2)} m</span>`;
        li.title = 'Ir al punto más profundo de esta calle';
        li.onclick = () => volarA(a.xe, a.ys, 800);
        ol.appendChild(li);
      }
    });
  }

  controls.addEventListener('start', () => { sonda = null; $('sonda').hidden = true; });

  // -------------------------------------------------------------------------
  // Bucle
  // -------------------------------------------------------------------------
  function redimensionar() {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  addEventListener('resize', redimensionar); redimensionar();
  irA('general', true);
  if (params.get('pin') && pines.desdeURL(params.get('pin'))) {
    const p0 = pines.pines[0]; volarA(p0.xe, p0.ys, 1100); abrirPanel();
  }
  $('cargando').classList.add('oculto');

  const reloj = new THREE.Clock();
  let acum = 0, cuadros = 0, tStats = 0, tReal = 0, factorLluvia = 0;
  const hud = { T: $('hT'), P: $('hP'), V: $('hV'), A10: $('hA10'), A50: $('hA50'), M: $('hMax'), F: $('hFase'), fps: $('fps'), C10: $('hC10'), C30: $('hC30'), R: $('hR') };

  function cuadro() {
    requestAnimationFrame(cuadro);
    if (en2d) { reloj.getDelta(); return; }              // en el mapa 2D ni se simula ni se dibuja el 3D
    const dt = Math.min(reloj.getDelta(), 0.05);
    tReal += dt;
    animar(dt);
    const durS = ESC.duracionS(S.hieto);
    const tasaAhora = ESC.tasa(S.hieto, S.t);             // mm/h en este instante
    const lloviendo = !S.pausa && tasaAhora > 0;

    if (!S.pausa) {
      // Paso de tiempo adaptativo (condición CFL del esquema de inercia local)
      const hmax = Math.max(S.est.max, 0.05) + (S.rio > 0 ? 2 : 0);
      S.dt = Math.min(3, Math.max(0.2, 0.6 * C / (Math.sqrt(9.81 * hmax) + 1)));
      const perdida = S.loss / 3.6e6;
      for (let k = 0; k < S.vel; k++) {                    // la intensidad cambia con el hietograma
        hidro.pasos(1, S.dt, ESC.tasa(S.hieto, S.t) / 3.6e6, perdida, S.n);
        S.t += S.dt;
      }
      escorrentia.avanzar(dt, lloviendo);
    }

    // Ambiente: cielo de tormenta y lluvia 3D
    const objetivo = lloviendo ? Math.min(1, 0.35 + tasaAhora / 80) : 0;
    factorLluvia += (objetivo - factorLluvia) * Math.min(1, dt * 1.5);
    fondo.copy(CIELO).lerp(TORMENTA, factorLluvia); U.uLuz.value = 1 - 0.18 * factorLluvia;
    renderer.setClearColor(fondo);
    lluvia3d.actualizar(tReal, controls.target, camera.position.distanceTo(controls.target), S.lluvia3d ? factorLluvia * Math.min(0.7, Math.max(0.08, tasaAhora / 110)) : 0);

    controls.update();
    const dist = camera.position.distanceTo(controls.target), near = Math.max(8, dist * 0.02);
    if (Math.abs(near - camera.near) / camera.near > 0.1) { camera.near = near; camera.updateProjectionMatrix(); }
    // edificaciones según el zoom: se piden al acercarse y crecen o se hunden en ~0,6 s al cruzar el umbral
    if (ED.estado === 'nada' && dist < ED_PEDIR) pedirEdificios();
    ED.cerca = dist < (ED.cerca ? ED_OCULTAR : ED_VER);
    if (edificios) {
      const meta1 = ED.cerca && $('cBld').checked && UB.uHE.value > 0 ? 1 : 0;
      ED.f = meta1 ? Math.min(1, ED.f + dt / 0.6) : Math.max(0, ED.f - dt / 0.4);
      UB.uCrece.value = ED.f * ED.f * (3 - 2 * ED.f);
      edificios.visible = ED.f > 0.01;
    }
    pines.posicionar();
    if (etiquetas) etiquetas.actualizar(dt);
    renderer.render(scene, camera);

    acum += dt; cuadros++; tStats += dt;
    if (tStats > 0.3) {
      tStats = 0;
      S.est = hidro.estadisticas();
      if (!isFinite(S.est.max) || !isFinite(S.est.volumen)) {     // inestabilidad numérica: se reinicia
        console.warn('Simulación inestable: se reinicia el agua');
        reiniciar(); S.est = hidro.estadisticas();
      }
      const h = Math.floor(S.t / 3600), m = Math.floor((S.t % 3600) / 60);
      hud.T.textContent = `${h}:${String(m).padStart(2, '0')} h`;
      hud.P.textContent = `${fmt(ESC.acumulada(S.hieto, S.t))} mm`;
      hud.R.textContent = `${fmt(tasaAhora, 1)} mm/h`;
      ESC.dibujarHietograma($('gHieto'), S.hieto, S.t);
      hud.V.textContent = S.est.volumen > 1e6 ? `${fmt(S.est.volumen / 1e6, 2)} hm³` : `${fmt(S.est.volumen / 1000)} mil m³`;
      hud.A10.textContent = `${fmt(S.est.area10 / 1e4)} ha`;
      hud.A50.textContent = `${fmt(S.est.area50 / 1e4)} ha`;
      hud.M.textContent = `${fmt(S.est.max, 2)} m`;
      if (calles) { hud.C10.textContent = `${fmt(S.est.calles10 / 1000, 1)} km`; hud.C30.textContent = `${fmt(S.est.calles30 / 1000, 1)} km`; }
      pines.actualizar(S.t, !S.pausa);
      const fase = S.pausa ? 'pausa' : S.t >= durS ? 'seco' : tasaAhora > 0 ? 'lluvia' : 'tregua';
      hud.F.textContent = { pausa: 'En pausa', seco: 'Escurrimiento', lluvia: 'Lloviendo', tregua: 'Sin lluvia por ahora' }[fase];
      hud.F.className = 'pill' + (fase === 'pausa' ? ' pausa' : fase === 'lluvia' ? '' : ' seco');
      actualizarSonda();
    }
    if (acum > 0.5) { hud.fps.textContent = Math.round(cuadros / acum); acum = 0; cuadros = 0; }
  }
  window.__simulador = { S, hidro, meta, pines, calles, rio, lluvia: LL, ESC, capas, m2d };
  elegirTipo(S.tipo);
  cuadro();
}

// ---------------------------------------------------------------------------
// Celdas del cauce alrededor del punto de entrada del río (las más bajas en ~90 m a la redonda).
function celdasCauce(p, z, W, H, C) {
  const c0 = Math.round(p.x / C - 0.5), r0 = Math.round((H * C - p.y) / C - 0.5), R = 6;
  const cand = [];
  for (let r = Math.max(0, r0 - R); r <= Math.min(H - 1, r0 + R); r++)
    for (let c = Math.max(0, c0 - R); c <= Math.min(W - 1, c0 + R); c++)
      if (Math.hypot(r - r0, c - c0) <= R) cand.push(r * W + c);
  // Las celdas más bajas (el cauce): al menos 24, para que el caudal no entre por un punto
  // y el nivel suba más rápido de lo que el paso de tiempo puede seguir (cauces angostos).
  const orden = cand.sort((a, b) => z[a] - z[b]);
  const n = Math.max(24, orden.filter((i) => z[i] < z[orden[0]] + 1.0).length);
  return orden.slice(0, n);
}

// Un cauce detectado automáticamente puede quedar en muy pocas celdas: se toman las 24+ más bajas
// alrededor de su centro, igual que con un punto de entrada fijo.
function ampliarCauce(celdas, z, W, H, C) {
  if (!celdas.length || celdas.length >= 24) return celdas;
  const r = d3mean(celdas.map((i) => (i / W) | 0)), c = d3mean(celdas.map((i) => i % W));
  return celdasCauce({ x: (c + 0.5) * C, y: H * C - (r + 0.5) * C }, z, W, H, C);
}
const d3mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;

function detectarRio(agua0, z, W, H) {
  // El cauce viene como "sin dato" en GEM-15, pero con cortes: se dilata la máscara 3 celdas
  // y se buscan componentes conexas (4-vecinos) que crucen el dominio (tocan ≥ 2 bordes).
  let agua = agua0;
  for (let it = 0; it < 3; it++) {
    const d = new Uint8Array(W * H);
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      const i = r * W + c;
      d[i] = agua[i] || (c > 0 && agua[i - 1]) || (c < W - 1 && agua[i + 1]) || (r > 0 && agua[i - W]) || (r < H - 1 && agua[i + W]) ? 1 : 0;
    }
    agua = d;
  }
  const comp = new Int32Array(W * H).fill(-1), info = [];
  const cola = new Int32Array(W * H);
  for (let s = 0; s < W * H; s++) {
    if (!agua[s] || comp[s] >= 0) continue;
    const id = info.length; let a = 0, b = 0; cola[b++] = s; comp[s] = id;
    const lados = new Set(), borde = [];
    while (a < b) {
      const i = cola[a++], r = (i / W) | 0, c = i % W;
      if (r === 0) lados.add('N'); if (r === H - 1) lados.add('S'); if (c === 0) lados.add('O'); if (c === W - 1) lados.add('E');
      if ((r === 0 || r === H - 1 || c === 0 || c === W - 1) && agua0[i]) borde.push(i);
      if (c > 0 && agua[i - 1] && comp[i - 1] < 0) { comp[i - 1] = id; cola[b++] = i - 1; }
      if (c < W - 1 && agua[i + 1] && comp[i + 1] < 0) { comp[i + 1] = id; cola[b++] = i + 1; }
      if (r > 0 && agua[i - W] && comp[i - W] < 0) { comp[i - W] = id; cola[b++] = i - W; }
      if (r < H - 1 && agua[i + W] && comp[i + W] < 0) { comp[i + W] = id; cola[b++] = i + W; }
    }
    info.push({ n: b, lados: lados.size, borde, zmax: borde.reduce((m, i) => Math.max(m, z[i]), -1e9) });
  }
  // descarta el mar (todo el borde por debajo de 3 m)
  const rios = info.filter((x) => x.lados >= 2 && x.borde.length && x.zmax > 3).sort((p, q) => q.n - p.n);
  if (!rios.length) return [];
  const borde = rios[0].borde;
  let imax = borde[0];
  for (const i of borde) if (z[i] > z[imax]) imax = i;
  const r0 = (imax / W) | 0, c0 = imax % W;
  return borde.filter((i) => z[i] > z[imax] - 1.5 && Math.hypot(((i / W) | 0) - r0, (i % W) - c0) < 25);
}

function exportarASC(hidro, meta, ciudad) {
  const d = hidro.rejilla(3), W = meta.W, H = meta.H;
  const filas = [`ncols ${W}`, `nrows ${H}`, `xllcorner ${meta.x0}`, `yllcorner ${meta.y0}`, `cellsize ${meta.celda}`, 'NODATA_value -9999'];
  for (let r = 0; r < H; r++) {
    const f = new Array(W);
    for (let c = 0; c < W; c++) { const v = d[r * W + c]; f[c] = v < 0.01 ? '0' : v.toFixed(3); }
    filas.push(f.join(' '));
  }
  const prj = 'PROJCS["WGS_1984_UTM_Zone_18S",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],' +
    'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],' +
    'PARAMETER["False_Northing",10000000.0],PARAMETER["Central_Meridian",-75.0],PARAMETER["Scale_Factor",0.9996],' +
    'PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';
  const bajar = (txt, nombre) => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain' }));
    a.download = nombre; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const nombre = `tirante_max_${ciudad}`;
  bajar(filas.join('\n'), nombre + '.asc');
  setTimeout(() => bajar(prj, nombre + '.prj'), 400);
}

main();
