"""
OBSOLETO: el visor ya no usa manzanas.geojson; las manzanas salen del INEI 2025 con manzanas_desde_gpkg.py
(-> manzanas.bin).

Descarga las manzanas de Lima Metropolitana que caen en la escena, desde el servicio público del Instituto
Metropolitano de Planificación (IMP, visor SIM del PLANMET 2040):
  https://services5.arcgis.com/bHvzrGGxW8wP6Utm/arcgis/rest/services/Manzanas_LM/FeatureServer/2
(capa «Manzanas_LM»; el catálogo del PLANMET la atribuye a la cartografía del Censo INEI 2017).

Salida: docs/data/<ciudad>/manzanas.geojson (WGS 84), con los campos codmzna, nom_hab y nombdist.

Uso: python descargar_manzanas.py [lima-sur]
"""
import json
import sys
import time
from pathlib import Path

import requests

URL = "https://services5.arcgis.com/bHvzrGGxW8wP6Utm/arcgis/rest/services/Manzanas_LM/FeatureServer/2/query"
CIUDAD = sys.argv[1] if len(sys.argv) > 1 else "lima-sur"
SALIDA = Path(__file__).resolve().parent.parent / "docs" / "data" / CIUDAD
PAGINA = 2000


def main():
    meta = json.loads((SALIDA / "escena.json").read_text(encoding="utf-8"))
    o, s, e, n = meta["bbox"]
    base = dict(where="1=1", geometry=f"{o},{s},{e},{n}", geometryType="esriGeometryEnvelope", inSR=4326,
                spatialRel="esriSpatialRelIntersects", outFields="codmzna,nom_hab,nombdist", outSR=4326,
                geometryPrecision=6, orderByFields="OBJECTID", f="geojson")
    feats, desde = [], 0
    while True:
        for intento in range(4):
            try:
                r = requests.get(URL, params={**base, "resultOffset": desde, "resultRecordCount": PAGINA}, timeout=120)
                fc = r.json(); break
            except (requests.RequestException, ValueError):
                if intento == 3: raise
                time.sleep(3 * (intento + 1))
        lote = fc.get("features", [])
        for f in lote:
            p = f.get("properties") or {}
            f["properties"] = {"manzana": p.get("codmzna"), "habilitación": p.get("nom_hab"), "distrito": p.get("nombdist")}
            f.pop("id", None)
        feats += lote
        print(f"  {len(feats)} manzanas…", flush=True)
        if len(lote) < PAGINA and not fc.get("exceededTransferLimit"):
            break
        desde += len(lote)
    out = {"type": "FeatureCollection",
           "fuente": "IMP – Manzanas_LM (visor SIM PLANMET 2040), cartografía INEI 2017", "features": feats}
    (SALIDA / "manzanas.geojson").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Listo: {len(feats)} manzanas -> {SALIDA / 'manzanas.geojson'}")


if __name__ == "__main__":
    main()
