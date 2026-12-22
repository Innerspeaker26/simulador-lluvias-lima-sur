"""
Manzanas como techos en la simulación.

Las huellas de edificaciones de Overture cubren solo una parte de cada manzana censal (en Lima Sur, ~27 % en
promedio; un tercio de las celdas de manzana no tiene ninguna). Con el umbral del visor (celda bloqueada si
>= 60 % construida) casi toda la manzana quedaba como suelo abierto y la lluvia se empozaba dentro de ella.

Aquí cada celda de 15 m que cae mayormente dentro de una manzana del INEI pasa a ser «techo» (cobertura 255:
obstáculo impermeable, como las edificaciones del modelo 3D), y la lluvia que cae en ella escurre a la calle.
Las celdas que cruza el eje de una vía (principal, secundaria o local) se dejan abiertas aunque estén dentro de
una manzana, para que el agua siga corriendo por calles y avenidas (las calles de 6-10 m no llenan una celda).
Los huecos pequeños que quedan encerrados entre techos (patios) también pasan a techo.
Los parques y áreas verdes (zonas.u8 = 1, de parques_cruces.py) no pasan a techo: quedan como suelo abierto,
absorben lluvia y pueden juntar agua si están más bajos que las calles. La excepción son los que quedan totalmente
encerrados entre techos en la rejilla de 15 m (sin ninguna celda de calle alrededor), que siguen la regla de los huecos.

    python python/techos_manzanas.py lima-sur

Lee docs/data/<ciudad>/{escena.json, manzanas.bin, calles.json, zonas.u8} y la cobertura de edificaciones original
(guardada la primera vez en python/cache/cobertura_edificios_<ciudad>.u8) y reescribe docs/data/<ciudad>/cobertura.u8.
"""
import json, shutil, sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

import manzanas_bin

RAIZ = Path(__file__).resolve().parent.parent
K = 5                 # supermuestreo: subceldas de 3 m
FRAC_MANZANA = 0.5    # celda techo si al menos la mitad cae dentro de manzanas
UMBRAL_OBST = 153     # el del visor (0,6 * 255)
NIVELES_VIA = (0, 1, 2)
MAX_HUECO = 100     # celdas abiertas encerradas de hasta 100 celdas (2,25 ha) pasan a techo


def main(ciudad):
    datos = RAIZ / "docs" / "data" / ciudad
    esc = json.loads((datos / "escena.json").read_text(encoding="utf-8"))
    W, H, C = esc["W"], esc["H"], esc["celda"]
    respaldo = RAIZ / "python" / "cache" / f"cobertura_edificios_{ciudad}.u8"
    if not respaldo.exists():
        respaldo.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(datos / "cobertura.u8", respaldo)
    cob = np.frombuffer(respaldo.read_bytes(), np.uint8).reshape(H, W).copy()

    # 1) fracción de cada celda dentro de manzanas
    img = Image.new("L", (W * K, H * K), 0); dib = ImageDraw.Draw(img)
    for a in manzanas_bin.leer(datos)[1]:                                    # anillos en UTM de la escena, sin huecos
        pts = list(zip((a[:, 0] - esc["x0"]) / C * K, (H * C - (a[:, 1] - esc["y0"])) / C * K))
        if len(pts) >= 3: dib.polygon(pts, fill=1)
    frac = np.asarray(img, np.float32).reshape(H, K, W, K).mean(axis=(1, 3))

    # 2) celdas que cruza el eje de una vía (trazo de 6 m sobre la rejilla fina)
    vias = Image.new("L", (W * K, H * K), 0); dv = ImageDraw.Draw(vias)
    for tr in json.loads((datos / "calles.json").read_text(encoding="utf-8"))["c"]:
        if tr[0] not in NIVELES_VIA: continue
        xy = np.asarray(tr[2:], np.float32).reshape(-1, 2)
        dv.line(list(zip(xy[:, 0] / C * K, (H * C - xy[:, 1]) / C * K)), fill=1, width=2)
    calle = np.asarray(vias, np.uint8).reshape(H, K, W, K).max(axis=(1, 3)) > 0

    zf = datos / "zonas.u8"
    parque = (np.frombuffer(zf.read_bytes(), np.uint8).reshape(H, W) == 1) if zf.exists() else np.zeros((H, W), bool)
    techo = (frac >= FRAC_MANZANA) & ~calle & ~parque
    nueva = cob.copy()
    nueva[techo] = 255
    nueva[calle & (nueva >= UMBRAL_OBST)] = UMBRAL_OBST - 1                   # el eje de la vía siempre pasa
    # 3) huecos encerrados por techos (patios, pasajes sin salida de una celda): también techo, para que no
    #    retengan la lluvia de los techos vecinos. Se conserva la red abierta grande y lo que toca el borde.
    from scipy import ndimage
    lab, n = ndimage.label(nueva < UMBRAL_OBST)
    tam = np.bincount(lab.ravel())
    borde = np.unique(np.r_[lab[0], lab[-1], lab[:, 0], lab[:, -1]])
    chico = tam <= MAX_HUECO; chico[0] = False; chico[borde] = False
    huecos = chico[lab]          # incluye parques encerrados: sin salida a una calle serían pozos entre muros de 8 m
    nueva[huecos] = 255
    (datos / "cobertura.u8").write_bytes(nueva.tobytes())

    antes, despues = (cob >= UMBRAL_OBST).sum(), (nueva >= UMBRAL_OBST).sum()
    dentro = frac >= FRAC_MANZANA
    print(f"{ciudad}: celdas obstáculo {antes:,} -> {despues:,} ({despues / (W * H):.0%} de la escena)")
    print(f"  celdas mayormente en manzana: {dentro.sum():,}; quedan abiertas por una vía: {(dentro & calle).sum():,}")
    print(f"  celdas de vía: {calle.sum():,}; huecos encerrados convertidos en techo: {huecos.sum():,}")
    print(f"  celdas de parque o área verde dentro de manzanas que quedan abiertas: {(parque & (frac >= FRAC_MANZANA) & (nueva < UMBRAL_OBST)).sum():,}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "lima-sur")
