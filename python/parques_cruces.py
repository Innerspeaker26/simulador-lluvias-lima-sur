"""
Parques y cruces de avenidas en la rejilla de la escena -> docs/data/<ciudad>/zonas.u8 (uint8, H x W).

  1 = parque o área verde (Overture base/land_use: parque, césped, cancha, jardín, juegos, área recreativa):
      techos_manzanas.py no la convierte en techo aunque esté dentro de una manzana del INEI; queda como suelo
      abierto, absorbe lluvia y puede juntar agua si está más baja que su entorno.
  2 = cruce de avenidas (dos vías de nivel 0-1 o con nombre «Avenida», de nombres distintos, que se cruzan):
      el visor no rellena las hondonadas del relieve que tocan un cruce; ahí manda el desnivel del suelo.
  0 = lo demás.

    python python/parques_cruces.py lima-sur

Las áreas verdes se guardan en python/cache/parques_<ciudad>.geojson (consulta a Overture: unos minutos).
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from pyproj import Transformer

RAIZ = Path(__file__).resolve().parent.parent
OVERTURE_RELEASE = "2026-11-18.0"
CLASES_VERDES = ("park", "village_green", "grass", "pitch", "recreation_ground", "playground", "track", "garden")
K = 5                  # supermuestreo: subceldas de 3 m
FRAC_PARQUE = 0.5      # celda de parque si al menos la mitad cae en áreas verdes
R_CRUCE = 20.0         # m alrededor del punto de cruce


def parques(ciudad, esc):
    cache = RAIZ / "python" / "cache" / f"parques_{ciudad}.geojson"
    if cache.exists():
        return json.loads(cache.read_text(encoding="utf-8"))
    import duckdb
    b = esc["bbox"]
    con = duckdb.connect()
    for ext in ("httpfs", "spatial"):
        con.execute(f"INSTALL {ext}; LOAD {ext};")
    con.execute("SET s3_region='us-west-2';")
    url = f"s3://overturemaps-us-west-2/release/{OVERTURE_RELEASE}/theme=base/type=land_use/*"
    clases = ",".join(f"'{c}'" for c in CLASES_VERDES)
    filas = con.execute(f"""
        SELECT class, names.primary, ST_AsGeoJSON(geometry)
        FROM read_parquet('{url}', hive_partitioning=1)
        WHERE bbox.xmin < {b[2]} AND bbox.xmax > {b[0]} AND bbox.ymin < {b[3]} AND bbox.ymax > {b[1]}
          AND class IN ({clases}) AND ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON')
    """).fetchall()
    gj = {"type": "FeatureCollection", "fuente": f"Overture Maps {OVERTURE_RELEASE}, base/land_use",
          "features": [{"type": "Feature", "properties": {"clase": c, "nombre": n}, "geometry": json.loads(g)} for c, n, g in filas]}
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(gj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return gj


def main(ciudad):
    from shapely.geometry import LineString, Point
    from shapely.strtree import STRtree

    datos = RAIZ / "docs" / "data" / ciudad
    esc = json.loads((datos / "escena.json").read_text(encoding="utf-8"))
    W, H, C = esc["W"], esc["H"], esc["celda"]
    t = Transformer.from_crs(4326, esc["epsg"], always_xy=True)

    # 1) áreas verdes, rasterizadas con subceldas de 3 m
    gj = parques(ciudad, esc)
    img = Image.new("L", (W * K, H * K), 0); dib = ImageDraw.Draw(img)
    for f in gj["features"]:
        g = f["geometry"]
        for poli in ([g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]):
            for j, anillo in enumerate(poli):
                a = np.asarray(anillo)[:, :2]; E, N = t.transform(a[:, 0], a[:, 1])
                pts = list(zip((E - esc["x0"]) / C * K, (H * C - (N - esc["y0"])) / C * K))
                if len(pts) >= 3: dib.polygon(pts, fill=0 if j else 1)
    frac = np.asarray(img, np.float32).reshape(H, K, W, K).mean(axis=(1, 3))
    zonas = np.where(frac >= FRAC_PARQUE, 1, 0).astype(np.uint8)

    # 2) cruces de avenidas: intersecciones entre ejes de avenidas de nombre distinto
    cal = json.loads((datos / "calles.json").read_text(encoding="utf-8"))
    nombres = cal["nombres"]
    av, nom = [], []
    for s in cal["c"]:
        n = nombres[s[1]] if s[1] is not None and s[1] >= 0 else ""
        if s[0] <= 1 or n.startswith("Avenida"):
            xy = np.asarray(s[2:], float).reshape(-1, 2)
            if len(xy) >= 2: av.append(LineString(xy)); nom.append(n or f"_sin_nombre_{len(av)}")
    arbol = STRtree(av)
    puntos = []
    for i, ln in enumerate(av):
        for j in arbol.query(ln, predicate="intersects"):
            if j <= i or nom[i] == nom[j]: continue
            x = ln.intersection(av[j])
            for p in getattr(x, "geoms", [x]):
                if p.geom_type == "Point": puntos.append((p.x, p.y))
                elif not p.is_empty: puntos.append(p.representative_point().coords[0])
    puntos = np.unique(np.round(np.asarray(puntos), 0), axis=0) if puntos else np.zeros((0, 2))
    cy, cx = np.mgrid[0:H, 0:W]
    k = int(np.ceil(R_CRUCE / C)) + 1
    ncruce = 0
    for x, y in puntos:                       # x al este, y al norte, en m desde (x0, y0)
        c0, r0 = int(x // C), int(H - y // C - 1)
        rs, cs = slice(max(r0 - k, 0), min(r0 + k + 1, H)), slice(max(c0 - k, 0), min(c0 + k + 1, W))
        d = np.hypot((cx[rs, cs] + 0.5) * C - x, (H - cy[rs, cs] - 0.5) * C - y)
        sub = zonas[rs, cs]; m = (d <= R_CRUCE) & (sub != 1)
        ncruce += int((m & (sub != 2)).sum()); sub[m] = 2
    (datos / "zonas.u8").write_bytes(zonas.tobytes())
    print(f"{ciudad}: {len(gj['features']):,} áreas verdes de Overture -> {(zonas == 1).sum():,} celdas de parque "
          f"({(zonas == 1).sum() * C * C / 1e4:,.0f} ha); {len(puntos):,} cruces de avenidas -> {ncruce:,} celdas")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "lima-sur")
