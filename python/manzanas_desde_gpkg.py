"""
Recorta las manzanas del INEI 2025 (GeoPackage nacional, capa «manzanas», EPSG:4326) a la escena y las guarda
como docs/data/<ciudad>/manzanas.geojson, que el visor carga con contorno discontinuo.

Uso: python manzanas_desde_gpkg.py <ruta a manzanas_inei_2025.gpkg> [lima-sur]
"""
import json
import sys
from pathlib import Path

import pyogrio
from shapely.geometry import box, mapping

GPKG = sys.argv[1]
CIUDAD = sys.argv[2] if len(sys.argv) > 2 else "lima-sur"
SALIDA = Path(__file__).resolve().parent.parent / "docs" / "data" / CIUDAD
DISTRITOS = {"150143": "Villa María del Triunfo", "150142": "Villa El Salvador", "150133": "San Juan de Miraflores",
             "150140": "Santiago de Surco", "150119": "Lurín", "150123": "Pachacámac", "150108": "Chorrillos",
             "150114": "La Molina", "150103": "Ate", "150141": "Surquillo", "150122": "Miraflores",
             "150104": "Barranco", "150124": "Pucusana", "150127": "Punta Negra", "150126": "Punta Hermosa", "150130": "San Borja"}


def main():
    meta = json.loads((SALIDA / "escena.json").read_text(encoding="utf-8"))
    bb = meta["bbox"]
    df = pyogrio.read_dataframe(GPKG, layer="manzanas", bbox=tuple(bb))
    df = df[df.geometry.intersects(box(*bb))]
    feats = []
    for _, f in df.iterrows():
        g = f.geometry
        if g is None or g.is_empty:
            continue
        ub = str(f["ubigeo"])
        feats.append({"type": "Feature", "geometry": json.loads(json.dumps(mapping(g.simplify(0.000003)))),
                      "properties": {"id": f["idmanzana"], "manzana": f["manzana"], "zona": f["zona"],
                                     "distrito": DISTRITOS.get(ub, ub), "ubigeo": ub,
                                     "área (m²)": round(float(f["area_m2"]), 0) if f["area_m2"] == f["area_m2"] else None}})

    def redondear(c):
        return [round(c[0], 6), round(c[1], 6)] if isinstance(c[0], float) else [redondear(x) for x in c]
    for f in feats:
        f["geometry"]["coordinates"] = redondear(f["geometry"]["coordinates"])
    out = {"type": "FeatureCollection", "fuente": "INEI 2025, manzanas (manzanas_inei_2025.gpkg)", "features": feats}
    (SALIDA / "manzanas.geojson").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    cuenta = {}
    for f in feats:
        cuenta[f["properties"]["distrito"]] = cuenta.get(f["properties"]["distrito"], 0) + 1
    print(f"{len(feats)} manzanas -> {SALIDA / 'manzanas.geojson'}")
    for k, v in sorted(cuenta.items(), key=lambda x: -x[1]):
        print(f"  {k}: {v}")


if __name__ == "__main__":
    main()
