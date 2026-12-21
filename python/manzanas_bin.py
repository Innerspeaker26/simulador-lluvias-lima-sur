"""
Manzanas del INEI en binario (docs/data/<ciudad>/manzanas.bin), para que el visor no tenga que leer y proyectar
un GeoJSON de 8 MB: pesa 1,7 MB (0,6 MB comprimido) y ya viene en metros de la escena.

Formato 'MZN1' (little endian):
  cabecera  'MZN1' · Uint32 n.º de manzanas (nB) · Uint32 n.º de vértices (nV) · Uint32 bytes del JSON (nJ)
  Int32  [2·nB]      primer vértice de cada manzana: Δ con el primero de la anterior, en dm (este, norte)
  Int16  [2·(nV-nB)] demás vértices: Δ con el anterior, en dm
  Uint16 [nB]        vértices por manzana (anillo exterior sin repetir el primero; las manzanas no tienen huecos)
  JSON   [nJ]        {"fuente", "distritos": [...], "d": [índice de distrito], "id": [...], "area": [m²]}
Coordenadas: UTM de la escena relativas a (x0, y0). El código de manzana es ubigeo (6) + zona (5) + manzana (3-4).

Uso como conversor (desde un GeoJSON en WGS 84):  python python/manzanas_bin.py <manzanas.geojson> [ciudad]
"""
import json
import struct
import sys
from pathlib import Path

import numpy as np
from pyproj import Transformer

RAIZ = Path(__file__).resolve().parent.parent
FUENTE = "INEI 2025, manzanas (manzanas_inei_2025.gpkg)"


def escribir(datos, anillos_lonlat, props, fuente=FUENTE):
    """anillos_lonlat: lista de anillos exteriores [(lon, lat), ...]; props: dicts con id, distrito y área (m²)."""
    datos = Path(datos)
    esc = json.loads((datos / "escena.json").read_text(encoding="utf-8"))
    t = Transformer.from_crs(4326, esc["epsg"], always_xy=True)
    d0, dv, ns, px, py = [], [], [], 0, 0
    for a in anillos_lonlat:
        a = np.asarray(a, float)
        if len(a) > 1 and np.allclose(a[0], a[-1]):
            a = a[:-1]
        E, N = t.transform(a[:, 0], a[:, 1])
        x = np.round((E - esc["x0"]) * 10).astype(np.int64)
        y = np.round((N - esc["y0"]) * 10).astype(np.int64)
        d0 += [x[0] - px, y[0] - py]; px, py = x[0], y[0]
        dv.append(np.stack([np.diff(x), np.diff(y)], 1).ravel())
        ns.append(len(x))
    dv = np.concatenate(dv) if dv else np.zeros(0, np.int64)
    assert np.abs(dv).max() < 32768 and max(ns) < 65536, "tramo demasiado largo para Int16"
    distritos = sorted({p["distrito"] for p in props})
    js = json.dumps({"fuente": fuente, "distritos": distritos, "d": [distritos.index(p["distrito"]) for p in props],
                     "id": [p["id"] for p in props], "area": [p.get("área (m²)") or 0 for p in props]},
                    ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    nB, nV = len(ns), int(sum(ns))
    out = datos / "manzanas.bin"
    out.write_bytes(b"MZN1" + struct.pack("<3I", nB, nV, len(js)) + np.asarray(d0, "<i4").tobytes()
                    + dv.astype("<i2").tobytes() + np.asarray(ns, "<u2").tobytes() + js)
    return out


def leer(datos):
    """Devuelve (props, anillos): props con id, manzana, zona, distrito, ubigeo y área; anillos como arreglos
    (n, 2) en UTM de la escena (este, norte), sin repetir el primer vértice."""
    datos = Path(datos)
    esc = json.loads((datos / "escena.json").read_text(encoding="utf-8"))
    b = (datos / "manzanas.bin").read_bytes()
    assert b[:4] == b"MZN1", "manzanas.bin con formato desconocido"
    nB, nV, nJ = struct.unpack_from("<3I", b, 4); o = 16
    d0 = np.frombuffer(b, "<i4", 2 * nB, o).reshape(-1, 2).astype(np.int64); o += 8 * nB
    dv = np.frombuffer(b, "<i2", 2 * (nV - nB), o).reshape(-1, 2).astype(np.int64); o += 4 * (nV - nB)
    ns = np.frombuffer(b, "<u2", nB, o); o += 2 * nB
    P = json.loads(b[o:o + nJ].decode("utf-8"))
    primeros = np.cumsum(d0, axis=0)
    anillos, r = [], 0
    for i, n in enumerate(ns.tolist()):
        q = np.vstack([primeros[i], primeros[i] + np.cumsum(dv[r:r + n - 1], axis=0)]); r += n - 1
        anillos.append(q / 10.0 + [esc["x0"], esc["y0"]])
    props = [{"id": c, "manzana": c[11:], "zona": c[6:11], "distrito": P["distritos"][d], "ubigeo": c[:6],
              "área (m²)": a} for c, d, a in zip(P["id"], P["d"], P["area"])]
    return props, anillos


def geodataframe(datos):
    """Las manzanas como GeoDataFrame en el UTM de la escena."""
    import geopandas as gpd
    from shapely.geometry import Polygon
    esc = json.loads((Path(datos) / "escena.json").read_text(encoding="utf-8"))
    props, anillos = leer(datos)
    return gpd.GeoDataFrame(props, geometry=[Polygon(a) for a in anillos], crs=esc["epsg"])


if __name__ == "__main__":
    gj = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    ciudad = sys.argv[2] if len(sys.argv) > 2 else "lima-sur"
    an, pr = [], []
    for f in gj["features"]:
        g = f["geometry"]
        assert g["type"] == "Polygon" and len(g["coordinates"]) == 1, "solo polígonos sin huecos"
        an.append(g["coordinates"][0]); pr.append(f["properties"])
    out = escribir(RAIZ / "docs" / "data" / ciudad, an, pr, gj.get("fuente", FUENTE))
    print(f"{len(pr):,} manzanas -> {out} ({out.stat().st_size / 1e6:.2f} MB)")
