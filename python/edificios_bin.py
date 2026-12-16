"""Edificaciones en binario, con los techos ya triangulados, para que el visor no tenga que leer 22 MB de JSON
ni triangular ~300 000 polígonos al abrir.

Entrada: lista de edificaciones [[altura, tipo, x1, y1, x2, y2, ...], ...] en coordenadas locales (m, norte arriba),
         como la arma preparar_escena.py (o un edificios.json ya existente).
Salida:  docs/data/<ciudad>/edificios.bin  (little-endian, cada bloque alineado a su tipo)

  cabecera  'EDF1' · Uint32 nB (edificaciones) · Uint32 nV (vértices) · Uint32 nI (índices de techo)
  Int32   [2·nB]       primer vértice de cada edificación, en décimas de m, como diferencia con el de la anterior
  Int16   [2·(nV−nB)]  los demás vértices, en décimas de m, como diferencia con el vértice anterior
  Uint16  [nB]         altura en décimas de m
  Uint8   [nB]         número de vértices de cada edificación (3 a 255)
  Uint8   [nI]         techo: n−2 triángulos por edificación, índices locales a su contorno

preparar_escena.py lo escribe directamente. Para convertir un edificios.json ya existente:
      python python/edificios_bin.py lima-sur python/cache/edificios_lima-sur.json
"""
import json
import sys
from pathlib import Path

import numpy as np

RAIZ = Path(__file__).resolve().parent.parent


def triangular(xy):
    """Corte de orejas de un polígono simple; devuelve exactamente n−2 triángulos (índices locales)."""
    n = len(xy)
    if n == 3: return [(0, 1, 2)]
    x, y = xy[:, 0], xy[:, 1]
    sentido = 1.0 if (np.dot(x, np.roll(y, -1)) - np.dot(np.roll(x, -1), y)) >= 0 else -1.0
    cruz = lambda a, b, c: ((xy[b, 0] - xy[a, 0]) * (xy[c, 1] - xy[a, 1]) - (xy[b, 1] - xy[a, 1]) * (xy[c, 0] - xy[a, 0])) * sentido
    if n == 4:                                         # cuadriláteros (la gran mayoría): la diagonal que queda dentro
        return [(0, 1, 2), (0, 2, 3)] if cruz(0, 1, 2) > 0 and cruz(0, 2, 3) > 0 else [(1, 2, 3), (1, 3, 0)]
    idx, tris = list(range(n)), []
    while len(idx) > 3:
        m = len(idx)
        for k in range(m):
            a, b, c = idx[k - 1], idx[k], idx[(k + 1) % m]
            if cruz(a, b, c) <= 1e-9: continue
            if any(j not in (a, b, c) and cruz(a, b, j) >= 0 and cruz(b, c, j) >= 0 and cruz(c, a, j) >= 0 for j in idx):
                continue
            tris.append((a, b, c)); idx.pop(k); break
        else:                                          # polígono degenerado o que se corta: abanico con lo que queda
            tris += [(idx[0], idx[i], idx[i + 1]) for i in range(1, len(idx) - 1)]; idx = idx[:3]; break
    if len(idx) == 3 and len(tris) < n - 2: tris.append(tuple(idx))
    return (tris + [(0, 0, 0)] * (n - 2))[: n - 2]


def escribir(edif, ruta):
    nB = len(edif)
    ns = np.array([(len(b) - 2) // 2 for b in edif], np.int64)
    assert ns.min() >= 3 and ns.max() <= 255, "edificaciones con menos de 3 o más de 255 vértices"
    nV, nI = int(ns.sum()), int(3 * (ns - 2).sum())
    q = [np.rint(np.array(b[2:], np.float64).reshape(-1, 2) * 10).astype(np.int64) for b in edif]
    primeros = np.array([p[0] for p in q])
    d0 = np.diff(primeros, axis=0, prepend=[[0, 0]]).astype(np.int32)
    resto = np.concatenate([np.diff(p, axis=0) for p in q]).astype(np.int64)
    assert np.abs(resto).max() < 32768, "lado de edificación de más de 3 km"
    alt = np.rint(np.array([b[0] for b in edif]) * 10).astype(np.uint16)
    techos = np.fromiter((i for p in q for t in triangular(p.astype(np.float64)) for i in t), np.uint8, count=nI)
    with open(ruta, "wb") as f:
        f.write(b"EDF1"); f.write(np.array([nB, nV, nI], "<u4").tobytes())
        f.write(d0.astype("<i4").tobytes()); f.write(resto.astype("<i2").tobytes())
        f.write(alt.astype("<u2").tobytes()); f.write(ns.astype(np.uint8).tobytes()); f.write(techos.tobytes())
    return nB, nV, nI


if __name__ == "__main__":
    ciudad = sys.argv[1] if len(sys.argv) > 1 else "lima-sur"
    D = RAIZ / "docs" / "data" / ciudad
    origen = Path(sys.argv[2]) if len(sys.argv) > 2 else RAIZ / "python" / "cache" / f"edificios_{ciudad}.json"
    edif = json.loads(origen.read_text())
    nB, nV, nI = escribir(edif, D / "edificios.bin")
    print(f"{nB:,} edificaciones · {nV:,} vértices · {nI // 3:,} triángulos de techo -> {D / 'edificios.bin'} "
          f"({(D / 'edificios.bin').stat().st_size / 1e6:.1f} MB)")
