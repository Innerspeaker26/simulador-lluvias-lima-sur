"""Graba los pasos a desnivel (bypass) en el terreno: la vía que pasa por debajo baja en rampa hasta su fondo
y forma una zanja cerrada, como en la realidad (el GEM-15 de 15 m la promedia con muros y veredas).

Datos de cada bypass dados por el usuario: profundidad = altura de los pilares del puente, desde el punto más bajo
de la vía de abajo; vía de abajo y su ancho. Supuestos: rampa al 5 % y 1 m de losa y vigas sobre los pilares.
  · Rasante de la calle: recta entre las cotas del terreno a ambos lados, fuera de las rampas.
  · Puente: a la cota de la vía de arriba (mediana del terreno sobre ella a 20-80 m del cruce, fuera de la zanja).
  · Fondo: horizontal, a (puente − losa − altura de pilares), bajo la vía de arriba (su ancho se mide en
    calles.json) + 5 m a cada lado.
  · Rampas: el bypass es un valle. A ambos lados la calzada sube al 5 % desde el fondo hasta la rasante natural
    (recta por el nivel del puente con la pendiente que tiene la avenida a 150-380 m, donde el GEM no la suaviza);
    pasado ese borde baja al 5 % hasta encontrar la calle del GEM. El borde más bajo fija hasta dónde se llena.
  · Muros: una franja de celda y media a cada lado de la calzada, dentro del valle, se sube al menos al borde + 0,5 m (los muros de
    contención y taludes que se ven en el sitio), para que el agua no se escape de costado.
  · Celdas: las de centro a menos de max(ancho/2, C·(|cos|+|sen|)/2 + 0,5 m) del eje: la franja más angosta en la que
    las celdas se tocan por un lado (el agua del modelo no pasa por las esquinas). Pasado el borde del valle la
    calzada solo se rellena, nunca se excava (si no, quedan pozas sueltas más allá del bypass).
La calzada se fija al perfil (baja o rellena) y queda como vía (sin obstáculo de vivienda); los muros solo suben.

Salida: docs/data/<ciudad>/bypass_grabado.json  ({"bypass": [{nombre, ..., "celdas": [[índice, cota], ...], "muros": [...]}]})
El visor lo aplica al cargar y dibuja el puente encima (solo visual, el agua pasa por debajo);
con ?bypass=0 se carga el terreno original.
"""
import json
import sys
from pathlib import Path

import numpy as np
from pyproj import Transformer
from scipy.ndimage import map_coordinates

RAIZ = Path(__file__).resolve().parent.parent
PENDIENTE = 0.05            # rampa típica de paso a desnivel urbano (supuesta)
LOSA = 1.0                  # m de losa y vigas del puente sobre los pilares (supuesto)

BYPASS = [   # (nombre CENEPRED, vía de abajo en calles.json, vía de arriba, profundidad m, ancho m)
    ("Av. Separadora Industrial/ Juan Velasco Alvarado", "Avenida Juan Velasco Alvarado", ["Avenida Separadora Industrial"], 4.0, 15),
    ("Ovalo Pachacutec (Real Plaza) - Av. 26 de Noviembre", "Avenida Pachacútec", ["Avenida 26 de Noviembre", "Óvalo 26 de Noviembre"], 3.8, 15),
    # SJM · Bypass Av. Brigadier Mateo Pumacahua - Panamericana Sur: sin datos todavía
]


def main(ciudad="lima-sur"):
    D = RAIZ / "docs" / "data" / ciudad
    esc = json.loads((D / "escena.json").read_text(encoding="utf-8"))
    W, H, C = esc["W"], esc["H"], esc["celda"]
    z = np.fromfile(D / "dtm.u16", dtype="<u2").astype(np.float64).reshape(H, W) * esc["dtm"]["step"] - esc["dtm"]["off"]
    ca = json.loads((D / "calles.json").read_text(encoding="utf-8"))
    pts_bp = {f["properties"]["paso a desnivel / bypass"]: f["geometry"]["coordinates"]
              for f in json.loads((D / "cenepred_bypass.geojson").read_text(encoding="utf-8"))["features"]}
    tr = Transformer.from_crs(4326, 32718, always_xy=True)
    zxy = lambda x, y: map_coordinates(z, [H - np.atleast_1d(y) / C - 0.5, np.atleast_1d(x) / C - 0.5], order=1, mode="nearest")

    def lineas(nombres, px, py, radio):
        out = []
        for t in ca["c"]:
            if t[1] >= 0 and ca["nombres"][t[1]] in nombres:
                xy = np.array(t[2:]).reshape(-1, 2)
                if np.hypot(xy[:, 0] - px, xy[:, 1] - py).min() < radio: out.append(xy)
        return out

    def densificar(xy, paso=2.0):
        o = [xy[0]]
        for a, b in zip(xy[:-1], xy[1:]):
            n = max(1, int(np.hypot(*(b - a)) / paso)); o += list(a + (b - a) * (np.arange(1, n + 1) / n)[:, None])
        return np.array(o)

    cob = np.fromfile(D / "cobertura.u8", dtype=np.uint8).reshape(H, W)

    def encharque(z0, celdas, muros, cx, cy, zfondo, R=30):
        """Profundidad en el fondo y volumen que retiene la zanja (llenado de depresiones, viviendas densas como obstáculo)."""
        import heapq
        zz = z0.copy(); cc = cob.copy()
        for i, v in celdas: zz.flat[i] = v; cc.flat[i] = 0      # (vecinos en cruz, como el modelo hidráulico)
        for i, v in muros: zz.flat[i] = max(zz.flat[i], v)
        r0, c0 = int(H - cy / C), int(cx / C)
        a = (zz + np.where(cc >= 153, 8.0, 0.0))[r0 - R:r0 + R + 1, c0 - R:c0 + R + 1]
        h, w = a.shape; f = np.full_like(a, np.inf); pq = []
        for r in range(h):
            for c in range(w):
                if r in (0, h - 1) or c in (0, w - 1): f[r, c] = a[r, c]; heapq.heappush(pq, (a[r, c], r, c))
        while pq:
            v, r, c = heapq.heappop(pq)
            for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                rr, c2 = r + dr, c + dc
                if 0 <= rr < h and 0 <= c2 < w and f[rr, c2] == np.inf:
                    f[rr, c2] = max(a[rr, c2], v); heapq.heappush(pq, (f[rr, c2], rr, c2))
        p = f - a; mask = np.zeros_like(p, bool)
        for i, v in celdas:
            if v > zfondo + 0.01: continue
            r, c = divmod(i, W); r -= r0 - R; c -= c0 - R
            if 0 <= r < h and 0 <= c < w: mask[r, c] = True
        from scipy import ndimage
        lab, _ = ndimage.label(p > 0.01)
        ids = set(lab[mask & (p > 0.01)].tolist()) - {0}
        sel = np.isin(lab, list(ids))
        return (float(p[mask].max()) if mask.any() else 0.0, float(p[sel].sum() * C * C))

    salida = []
    for nombre, abajo, arriba, prof, ancho in BYPASS:
        lon, lat = pts_bp[nombre]; E, N = tr.transform(lon, lat); px, py = E - esc["x0"], N - esc["y0"]
        A = np.vstack([densificar(l) for l in lineas([abajo], px, py, 400)])
        B = np.vstack([densificar(l) for l in lineas(arriba, px, py, 200)])
        # cruce = par de puntos más cercanos entre la vía de abajo y la de arriba, cerca del punto del CENEPRED
        A = A[np.hypot(A[:, 0] - px, A[:, 1] - py) < 400]
        d = np.hypot(A[:, None, 0] - B[None, :, 0], A[:, None, 1] - B[None, :, 1])
        ia, ib = np.unravel_index(np.argmin(d + 0.2 * np.hypot(A[:, None, 0] - px, A[:, None, 1] - py)), d.shape)
        cx, cy = A[ia]
        # eje de la vía de abajo: dirección principal de sus puntos a menos de 250 m del cruce
        cerca = A[np.hypot(A[:, 0] - cx, A[:, 1] - cy) < 250]
        u = np.linalg.svd(cerca - cerca.mean(0))[2][0]
        # ancho de la vía de arriba a lo largo del eje (un óvalo ocupa más) -> fondo plano
        sB = (B - [cx, cy]) @ u; nB = (B - [cx, cy]) @ np.array([-u[1], u[0]])
        enEje = np.abs(nB) < 60
        medio = max(10.0, float(np.abs(sB[enEje]).max()) if enEje.any() else 10.0) if abajo == "Avenida Pachacútec" else 12.0
        medio = min(medio, 45.0) + 5.0
        rampa = prof / PENDIENTE; L = medio + rampa
        # rasante: recta entre las cotas a 25-45 m fuera de cada rampa (mediana sobre la vía)
        sA = (cerca - [cx, cy]) @ u
        def cota_en(s0, s1):
            m = (sA > s0) & (sA < s1)
            return float(np.median(zxy(cerca[m, 0], cerca[m, 1]))) if m.any() else float(zxy(cx + u[0] * (s0 + s1) / 2, cy + u[1] * (s0 + s1) / 2)[0])
        z1, z2 = cota_en(-L - 45, -L - 25), cota_en(L + 25, L + 45)
        rasante = lambda s: z1 + (z2 - z1) * (s + L + 35) / (2 * L + 70)
        # nivel del puente = vía de arriba en el cruce: recta entre sus cotas a 30-70 m a cada lado (fuera de la zanja)
        Bc = B[np.hypot(B[:, 0] - cx, B[:, 1] - cy) < 150]
        v = np.linalg.svd(Bc - Bc.mean(0))[2][0]; t = (Bc - [cx, cy]) @ v
        lados = [Bc[(t > -70) & (t < -30)], Bc[(t > 30) & (t < 70)]]
        if all(len(l) for l in lados):
            zc = float(np.mean([np.median(zxy(l[:, 0], l[:, 1])) for l in lados]))
        else:
            zc = float(np.median(zxy(Bc[np.abs(t) < 70, 0], Bc[np.abs(t) < 70, 1])))
        zfondo = zc - LOSA - prof
        # bypass en valle: la vía de abajo baja en rampa hasta el fondo y vuelve a subir a ambos lados hasta la
        # rasante natural (recta por el nivel del puente con la pendiente de la avenida lejos del bypass, donde el
        # GEM-15 no está suavizado). El punto donde la rampa alcanza esa rasante es el borde de la zanja.
        sAll = (A - [cx, cy]) @ u; lej = (np.abs(sAll) > 150) & (np.abs(sAll) < 380)
        pend = float(np.polyfit(sAll[lej], zxy(A[lej, 0], A[lej, 1]), 1)[0]) if lej.sum() > 10 else 0.0
        rasn = lambda s: zc + pend * s
        borde = {}
        for sg in (+1, -1):
            den = PENDIENTE - pend * sg
            x = (zc - zfondo + PENDIENTE * medio) / den if den > 0.005 else 300.0
            x = min(x, 300.0); borde[sg] = (x, zfondo + PENDIENTE * (x - medio))
        zlabio = min(b[1] for b in borde.values())           # nivel al que desborda (borde más bajo)

        def perfil(s):
            sg = 1 if s >= 0 else -1; x, zb = borde[sg]; a = abs(s)
            if a <= medio: return zfondo
            if a <= x: return zfondo + PENDIENTE * (a - medio)
            return zb - PENDIENTE * (a - x)                    # pasado el borde, baja hasta encontrar la calle
        # media franja mínima para que las celdas de la calzada se toquen por un lado (el modelo hidráulico no pasa
        # agua por las esquinas): C·(|cos|+|sen|)/2 según el ángulo del eje con la rejilla
        semi = max(ancho / 2, C * (abs(u[0]) + abs(u[1])) / 2 + 0.5)
        L = max(b[0] for b in borde.values()) + 120
        r0, c0 = int(H - cy / C), int(cx / C); R = int((L + 30) / C) + 2
        celdas, muros = [], []
        for r in range(max(0, r0 - R), min(H, r0 + R + 1)):
            for c in range(max(0, c0 - R), min(W, c0 + R + 1)):
                x, y = (c + 0.5) * C, (H - r - 0.5) * C
                s = (x - cx) * u[0] + (y - cy) * u[1]; n = -(x - cx) * u[1] + (y - cy) * u[0]
                if abs(s) > L: continue
                sg = 1 if s >= 0 else -1; dentro = abs(s) <= borde[sg][0] + C
                if abs(n) <= semi:                             # calzada
                    zp = perfil(s)
                    # lado que sube: solo se excava hasta encontrar la calle; lado que baja: se fija el perfil
                    # (excava el valle y rellena el borde, que el GEM-15 suaviza); pasado el borde solo rellena
                    if abs(s) > borde[sg][0]: cambia = zp > z[r, c] + 0.05          # pasado el borde: solo rellena
                    elif pend * sg > 0: cambia = zp < z[r, c] - 0.05             # rampa que sube: solo excava
                    else: cambia = abs(zp - z[r, c]) > 0.05                      # rampa que baja: perfil exacto
                    if cambia: celdas.append([r * W + c, round(zp, 2)])
                elif abs(n) <= semi + 1.5 * C and dentro:      # muros de contención a ambos lados
                    zm = max(zlabio + 0.5, min(rasn(s), zc))
                    if zm > z[r, c] + 0.05: muros.append([r * W + c, round(zm, 2)])
        capacidad = encharque(z, celdas, muros, cx, cy, zfondo)
        info = dict(nombre=nombre, via_abajo=abajo, profundidad_m=prof, ancho_m=ancho, pendiente=PENDIENTE,
                    fondo_plano_m=round(2 * medio), losa_m=LOSA, puente=round(zc, 2), fondo=round(zfondo, 2),
                    pendiente_avenida=round(pend, 4), bordes=[round(borde[-1][1], 2), round(borde[1][1], 2)],
                    capacidad_m=round(capacidad[0], 2), capacidad_m3=round(capacidad[1]),
                    cota_original_cruce=round(float(zxy(cx, cy)[0]), 2), cruce_xy=[round(cx, 1), round(cy, 1)],
                    eje=[round(float(u[0]), 4), round(float(u[1]), 4)],
                    # puente (solo visual en 3D): tablero a lo largo de la vía de arriba, sobre la zanja
                    eje_arriba=[round(float(v[0]), 4), round(float(v[1]), 4)], tablero_ancho_m=round(2 * medio - 10),
                    tablero_largo_m=round(2 * (semi + C)), celdas=celdas, muros=muros)
        salida.append(info)
        print(f"{nombre}\n   vía de abajo {abajo} · cruce a {np.hypot(cx - px, cy - py):.0f} m del punto CENEPRED · "
              f"puente {zc:.1f} → fondo {zfondo:.1f} m s.n.m. (terreno actual en el cruce {info['cota_original_cruce']:.1f})\n"
              f"   avenida con pendiente {pend:+.1%} · bordes del valle {borde[-1][1]:.1f} / {borde[1][1]:.1f} m "
              f"(a {borde[-1][0]:.0f} / {borde[1][0]:.0f} m del cruce) · {len(celdas)} celdas de calzada, {len(muros)} de muro\n"
              f"   agua que guarda antes de desbordar: {capacidad[0]:.2f} m en el fondo, {capacidad[1]:,.0f} m³")
    out = D / "bypass_grabado.json"
    out.write_text(json.dumps({"fuente": "Altura de pilares y ancho dados por el usuario; rampa al 5 % y losa de 1 m supuestas", "bypass": salida},
                              ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print("->", out)


if __name__ == "__main__":
    main(*sys.argv[1:])
