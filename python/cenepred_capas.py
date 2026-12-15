"""
Capas del «Estudio de escenario de riesgo por inundaciones en Lima Metropolitana y el Callao en el marco del
FEN 2026-2027» (CENEPRED, 2026) para el visor Lima Sur. Salen del SIGRID, servicio
sigrid/Informacion_CENEPRED/MapServer, grupo «Nivel Lima Metropolitana y Callao»:

  302070301  Paso a desnivel / bypass  (puntos)      -> docs/data/lima-sur/cenepred_bypass.geojson
  302070303  Mapa de susceptibilidad   (ráster)      -> docs/data/lima-sur/cenepred_susceptibilidad.png
  302070304  Nivel de riesgo           (manzanas)    -> docs/data/lima-sur/cenepred_riesgo.geojson

El servicio pide el token que el visor público del SIGRID genera para el usuario PUBLICO, así que los datos se
bajaron desde esa página (consultas /query y /export) y quedaron en python/fuentes_cenepred/:

  riesgo_atributos.json     atributos de las 1 523 manzanas con riesgo que tocan la escena
  riesgo_geom_extra.json    geometría de las manzanas de riesgo que no están en manzanas_inei_2025 (subdivisiones)
  bypass.json               bypass dentro o junto a la escena
  susceptibilidad_export.png  /export del ráster, 1680 x 2186 px = la escena (UTM 18S) a 7,5 m por píxel

La geometría de las demás manzanas de riesgo es la de manzanas_inei_2025.gpkg (mismo idmanzana, Censos 2025).

Uso: python cenepred_capas.py <ruta a manzanas_inei_2025.gpkg>
"""
import json
import sys
from pathlib import Path

import numpy as np
import pyogrio
from PIL import Image
from shapely.geometry import Point, Polygon, box, mapping, shape
from shapely.ops import unary_union

RAIZ = Path(__file__).resolve().parent
FUENTES = RAIZ / "fuentes_cenepred"
SALIDA = RAIZ.parent / "docs" / "data" / "lima-sur"

DIST = {"08": "Chorrillos", "14": "La Molina", "19": "Lurín", "23": "Pachacámac", "30": "San Borja",
        "33": "San Juan de Miraflores", "40": "Santiago de Surco", "41": "Surquillo", "42": "Villa El Salvador",
        "43": "Villa María del Triunfo"}
RIESGO = {1: "Bajo", 2: "Medio", 3: "Alto", 4: "Muy alto"}
FEM = {1: "Baja", 2: "Media", 3: "Alta", 4: "Muy alta"}
# colores de la leyenda del SIGRID (exactos en el /export del ráster)
COLOR_CLASE = {(255, 0, 0): 4, (255, 170, 0): 3, (255, 255, 0): 2, (56, 168, 0): 1}


def num(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def decodificar(cadena):
    anillos = []
    for r in cadena.split("/"):
        pts, x, y = [], 0, 0
        for i, par in enumerate(r.split(",")):
            a, b = (int(t) for t in par.split())
            x, y = (a, b) if i == 0 else (x + a, y + b)
            pts.append((x / 1e5, y / 1e5))
        if len(pts) >= 4:
            anillos.append(pts)
    # cada anillo de ArcGIS es exterior (horario) o hueco (antihorario)
    ext = [a for a in anillos if Polygon(a).exterior.is_ccw is False]
    huecos = [a for a in anillos if Polygon(a).exterior.is_ccw is True]
    polys = [Polygon(e, [h for h in huecos if Polygon(e).contains(Point(h[0]))]) for e in (ext or anillos)]
    return unary_union([p.buffer(0) for p in polys])


def redondear(c):
    return [round(c[0], 6), round(c[1], 6)] if isinstance(c[0], float) else [redondear(x) for x in c]


def main():
    gpkg = sys.argv[1]
    meta = json.loads((SALIDA / "escena.json").read_text(encoding="utf-8"))
    bb = meta["bbox"]
    escena = box(*bb)

    # ---------------------------------------------------------------- nivel de riesgo por manzana
    filas = json.loads((FUENTES / "riesgo_atributos.json").read_text(encoding="utf-8"))["filas"]
    extra = json.loads((FUENTES / "riesgo_geom_extra.json").read_text(encoding="utf-8"))["geom"]
    df = pyogrio.read_dataframe(gpkg, layer="manzanas", bbox=tuple(bb), columns=["idmanzana"])
    inei = dict(zip(df["idmanzana"], df.geometry))
    feats, sin = [], 0
    for idm, ub, s, v, r, pob, viv, e05, e65, eess, iiee in filas:
        g = inei.get(idm)
        if g is None and idm in extra:
            g = decodificar(extra[idm])
        if g is None or g.is_empty or not g.intersects(escena):
            sin += 1
            continue
        g = g.simplify(0.000003)
        feats.append({"type": "Feature", "geometry": {**mapping(g), "coordinates": redondear(json.loads(json.dumps(mapping(g)["coordinates"])))},
                      "properties": {"riesgo": RIESGO[int(r)], "susceptibilidad": FEM[int(s)], "vulnerabilidad": FEM[int(v)],
                                     "distrito": DIST.get(ub, ub), "manzana": idm, "población": num(pob), "viviendas": num(viv),
                                     "menores de 5": num(e05), "mayores de 65": num(e65), "establec. de salud": num(eess),
                                     "instituciones educ.": num(iiee)}})
    out = {"type": "FeatureCollection", "fuente": "CENEPRED (2026), SIGRID · Nivel de riesgo por inundaciones, FEN 2026-2027", "features": feats}
    (SALIDA / "cenepred_riesgo.geojson").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"riesgo: {len(feats)} manzanas en la escena ({sin} fuera)")
    tabla = {}
    for f in feats:
        p = f["properties"]
        t = tabla.setdefault(p["distrito"], {})
        t[p["riesgo"]] = t.get(p["riesgo"], 0) + (p["población"] or 0)
    for d, t in sorted(tabla.items()):
        print(f"  {d}: " + ", ".join(f"{k} {t.get(k, 0):,}" for k in ("Muy alto", "Alto", "Medio", "Bajo")))

    # ---------------------------------------------------------------- bypass
    bp = json.loads((FUENTES / "bypass.json").read_text(encoding="utf-8"))
    pf = [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [x, y]},
           "properties": {"paso a desnivel / bypass": nombre, "afectación": af, "distrito": dist.title()}}
          for dist, nombre, af, x, y in bp if escena.contains(Point(x, y))]
    (SALIDA / "cenepred_bypass.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": pf}, ensure_ascii=False), encoding="utf-8")
    print(f"bypass: {len(pf)} en la escena")

    # ---------------------------------------------------------------- susceptibilidad (ráster de clases)
    a = np.array(Image.open(FUENTES / "susceptibilidad_export.png").convert("RGBA"))
    clase = np.zeros(a.shape[:2], np.uint8)
    for rgb, k in COLOR_CLASE.items():
        clase[(a[..., 0] == rgb[0]) & (a[..., 1] == rgb[1]) & (a[..., 2] == rgb[2]) & (a[..., 3] > 0)] = k
    # PNG en escala de grises: 0 sin dato, 1 baja ... 4 muy alta (el visor lo colorea y filtra)
    Image.fromarray(clase, "L").save(SALIDA / "cenepred_susceptibilidad.png", optimize=True)
    px = (meta["W"] * meta["celda"] / a.shape[1]) ** 2 / 1e4
    print("susceptibilidad (ha): " + ", ".join(f"{FEM[k]} {np.sum(clase == k) * px:,.0f}" for k in (4, 3, 2, 1)))


if __name__ == "__main__":
    main()
