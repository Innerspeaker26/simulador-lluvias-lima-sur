"""
Escenarios de lluvia para Lima Sur (Villa María del Triunfo, Villa El Salvador y San Juan de Miraflores).

Fuentes:
  * IDF de SENAMHI ...... igual que preparar_lluvia.py (curvas IDF de idesep.senamhi.gob.pe/dhi-idf).
  * PISCOp v3.0 ......... lluvia diaria 1981-2025 de SENAMHI, la misma base que usa SONICS (Sistema de
                          Observación de Inundaciones Potenciales de SENAMHI) para sus umbrales de lluvia:
                          percentiles 75, 90, 95 y 99 de los acumulados de 1, 5 y 10 días. Aquí se calculan
                          sobre los días con lluvia (≥ 0,1 mm), porque en Lima casi todos los días son secos y
                          los percentiles de todos los días darían 0 mm.
                          Se promedian las celdas de 0,1° que cubren los tres distritos.
  * Evento observado .... 4-5 de noviembre de 2026: la estación de SENAMHI en Villa María del Triunfo registró
                          10,4 mm entre las 16:00 del 4 y las 06:00 del 5, y 11,7 mm en 24 h (La República,
                          05/11/2026). Inundó viviendas en VES, el bypass de la av. Pachacútec (VMT) y la
                          av. Los Héroes (SJM).
  * Referencias ......... 17 mm (lluvia de 1970 que cita SENAMHI) y 20 mm (lo que SENAMHI considera posible en un
                          episodio del verano 2027).

Salida: docs/data/lima-sur/lluvia.json  (mismo formato que el proyecto de escenarios, más «sonics» y eventos
con hietograma propio: campos mmh, paso_h y detalle).

Uso: python preparar_lluvia_lima.py
"""
from __future__ import annotations

import datetime as dt
import json
import re
import sys
import time
from pathlib import Path

import numpy as np
import requests

AQUI = Path(__file__).resolve().parent
sys.path.insert(0, str(AQUI))
import preparar_lluvia as pl  # noqa: E402
from preparar_escena import CIUDADES  # noqa: E402

CIUDAD = "lima-sur"
SALIDA = AQUI.parent / "docs" / "data" / CIUDAD
pl.CACHE = AQUI / "cache"
# Celdas PISCOp (lat, lon) sobre los tres distritos
CELDAS = [(-12.14, -76.96), (-12.14, -76.90), (-12.22, -76.96), (-12.22, -76.90)]
PUNTO_IDF = (-76.9370, -12.1810)      # bypass Pachacútec, Villa María del Triunfo
log = pl.log


def serie_media():
    """Lluvia diaria promedio de las celdas PISCOp de la zona (cada celda se guarda en caché)."""
    series, celdas = [], []
    for k, (lat, lon) in enumerate(CELDAS):
        mm, plat, plon = pl.serie_pisco(f"{CIUDAD}-{k}", lon, lat)
        if (round(plat, 2), round(plon, 2)) in celdas or np.isnan(mm).all():
            continue
        celdas.append((round(plat, 2), round(plon, 2))); series.append(mm)
        log(f"  celda {plat:.2f}, {plon:.2f}: máximo diario {np.nanmax(mm):.1f} mm, año medio {np.nansum(mm) / 45:.1f} mm")
    return np.nanmean(np.vstack(series), axis=0), celdas


def acumulado(mm, n):
    c = np.concatenate([[0.0], np.cumsum(np.nan_to_num(mm))])
    return c[n:] - c[:-n]


def umbrales_sonics(mm):
    out = {}
    for n in (1, 5, 10):
        a = acumulado(mm, n)
        a = a[a >= 0.1]
        out[f"{n}d"] = {f"P{p}": round(float(np.percentile(a, p)), 1) for p in (75, 90, 95, 99)}
        out[f"{n}d"]["max"] = round(float(a.max()), 1)
        out[f"{n}d"]["muestra"] = int(a.size)
    return out


def evento_dia(id_, nombre, periodo, mm_dia, detalle=None):
    e = {"id": id_, "nombre": nombre, "periodo": periodo, "dias": [{"fecha": "", "mm": mm_dia}],
         "total_mm": mm_dia, "max_dia_mm": mm_dia}
    if detalle:
        e["detalle"] = detalle
    return e


def main():
    cfg = CIUDADES[CIUDAD]
    meta = json.loads((SALIDA / "escena.json").read_text(encoding="utf-8"))
    regiones = json.loads(re.search(r"datos_regiones='(.*)'", requests.get(pl.IDF_DATA, timeout=60).text, re.S).group(1))
    log(cfg["nombre"])
    try:
        datos_idf = pl.idf(CIUDAD, *PUNTO_IDF, regiones)
    except Exception as e:                       # la capa IDF no siempre tiene dato en la costa
        log(f"  IDF en el punto falló ({e}); se prueba tierra adentro")
        datos_idf = pl.idf(CIUDAD, -76.90, -12.16, regiones)
    mm, celdas = serie_media()
    evs, normal, _ = pl.eventos(mm)
    son = umbrales_sonics(mm)
    log(f"  umbrales tipo SONICS (días con lluvia): {son}")

    fr = datos_idf["fracciones_horarias"]
    extra = []
    # Evento observado: llovizna continua; 10,4 mm en 14 h (16:00-06:00) y 1,3 mm más en las 10 h siguientes
    mmh = [round(10.4 / 14, 3)] * 14 + [0.13] * 10
    extra.append({"id": "obs-2026-11-04", "nombre": "Llovizna observada (estación VMT)", "periodo": "4–5 nov 2026",
                  "dias": [{"fecha": "2026-11-04", "mm": 11.7}], "total_mm": 11.7, "max_dia_mm": 11.7,
                  "paso_h": 1, "mmh": mmh,
                  "detalle": "11,7 mm en 24 h registrados por la estación de SENAMHI en Villa María del Triunfo: 10,4 mm de llovizna continua "
                             "entre las 16:00 del 4 y las 06:00 del 5 de noviembre de 2026 (unos 0,7 mm/h) y el resto, más débil, después. "
                             "Esa noche se inundaron viviendas en Villa El Salvador, el bypass de la av. Pachacútec (VMT) y la av. Los Héroes (SJM)."})
    for p in ("P90", "P95", "P99"):
        v = son["1d"][p]
        extra.append(evento_dia(f"sonics-1d-{p}", f"Umbral SONICS {p} · 1 día", "días con lluvia 1981–2025", v,
                                f"{v:.1f} mm en un día: percentil {p[1:]} de los días con lluvia de PISCOp v3.0 (1981–2025) en la zona, "
                                "el mismo criterio con el que SONICS de SENAMHI fija sus umbrales de lluvia. Se reparte en 24 h con la curva horaria regional de SENAMHI."))
    v5 = son["5d"]["P99"]
    extra.append({"id": "sonics-5d-P99", "nombre": "Umbral SONICS P99 · 5 días", "periodo": "acumulados de 5 días 1981–2025",
                  "dias": [{"fecha": "", "mm": round(v5 / 5, 2)} for _ in range(5)], "total_mm": v5, "max_dia_mm": round(v5 / 5, 2),
                  "detalle": f"{v5:.1f} mm en 5 días (percentil 99 de los acumulados de 5 días con lluvia, PISCOp v3.0), repartidos por igual. "
                             "Son 120 h simuladas: sube la velocidad."})
    extra.append(evento_dia("ref-1970", "Lluvia de 1970 (referencia SENAMHI)", "1970", 17.0,
                            "17 mm, la lluvia de 1970 que SENAMHI usa como referencia para Lima. Se supone en un día, repartida con la curva horaria regional."))
    extra.append(evento_dia("ref-2027", "Episodio posible verano 2027 (SENAMHI)", "pronóstico", 20.0,
                            "20 mm en un día: el acumulado que SENAMHI considera posible en un episodio del verano 2027 con El Niño costero."))

    res = {
        "ciudad": cfg["nombre"],
        "area_km2": round(meta["W"] * meta["H"] * meta["celda"] ** 2 / 1e6, 1),
        "idf": datos_idf,
        "pisco": {"celdas": celdas, "normal_anual_mm": normal, "eventos": extra + evs},
        "sonics": son,
        "tipo_inicial": "historico", "evento_inicial": "obs-2026-11-04",
        "fuentes": {
            "idf": "Curvas IDF de SENAMHI (idesep.senamhi.gob.pe/dhi-idf); ajuste I = k·T^m/D^n replicado de la herramienta",
            "pisco": "PISCOp v3.0, SENAMHI (doi:10.6084/m9.figshare.32411886), lluvia diaria 0,1°, promedio de las celdas de la zona",
            "sonics": "Umbrales al estilo SONICS (SENAMHI): percentiles 75/90/95/99 de acumulados de 1, 5 y 10 días con lluvia de PISCOp",
            "observado": "Estación SENAMHI Villa María del Triunfo, 4-5/11/2026 (La República, 05/11/2026)",
        },
        "generado": time.strftime("%Y-%m-%d"),
    }
    (SALIDA / "lluvia.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    p = datos_idf["parametros"]["actual"]["medio"]
    log(f"  región {datos_idf['region']} · I(100 años, 1 h) = {p['k'] * 100 ** p['m']:.1f} mm/h · año normal {normal} mm · "
        f"{len(extra) + len(evs)} eventos")


if __name__ == "__main__":
    main()
