"""Conexiones de agua por manzana para el mapa 2D (KPI de conexiones afectadas).

Lee los Excel *_bycat_coord.xlsx (una fila por conexión y categoría tarifaria, con coordenadas UTM 18S
coorpx/coorpy) de los distritos que tocan la escena, ubica cada conexión en su manzana y guarda SOLO
conteos por manzana: no se copian nombres, direcciones ni códigos de suministro.

  · Conexión = codcon único (una conexión con varios usos aparece en varias filas, una por categoría).
  · Unidades de uso = suma de codudu de sus filas.
  · Manzana: la que contiene el punto; si cae en la vereda (el medidor), la más cercana a menos de 10 m.
  · Las manzanas son las mismas del mapa 2D: las de riesgo del CENEPRED (código `manzana`) y el resto
    de las INEI 2025 (código `id`).
  · Los archivos *_pz.xlsx no traen coordenadas: no se pueden ubicar y solo se cuentan.

Uso:  python python/conexiones_por_manzana.py "C:/Users/.../BC_distritos_manzanas" [ciudad]
Salida: docs/data/<ciudad>/conexiones_manzana.json
"""
import json
import sys
from pathlib import Path

import geopandas as gpd
import pandas as pd

import manzanas_bin

RAIZ = Path(__file__).resolve().parent.parent
DISTRITOS = ['VILLA_MARIA_DEL_TRIUNFO', 'VILLA_EL_SALVADOR', 'SAN_JUAN_DE_MIRAFLORES', 'SANTIAGO_DE_SURCO',
             'SURCO_VIEJO', 'CHORRILLOS', 'LURIN', 'PACHACAMAC', 'LA_MOLINA', 'SAN_BORJA']
CATEGORIA = {101: 'social', 102: 'domestica', 103: 'comercial', 104: 'industrial', 105: 'estatal'}
CERCA = 10.0                      # m: el medidor suele estar en el límite del lote (99 % a < 5,2 m)


def main(carpeta, ciudad='lima-sur'):
    carpeta = Path(carpeta)
    datos = RAIZ / 'docs' / 'data' / ciudad
    esc = json.loads((datos / 'escena.json').read_text(encoding='utf-8'))
    x0, y0 = esc['x0'], esc['y0']
    x1, y1 = x0 + esc['W'] * esc['celda'], y0 + esc['H'] * esc['celda']

    filas, sin_coord, archivos = [], {}, []
    for d in DISTRITOS:
        f = carpeta / f'{d}_bycat_coord.xlsx'
        if not f.exists():
            print('  falta', f.name); continue
        df = pd.read_excel(f, usecols=['codcon', 'codcat', 'codudu', 'coorpx', 'coorpy', 'nomdis'])
        sin = df[(df.coorpx <= 0) | (df.coorpy <= 0)].codcon.nunique()
        df = df[(df.coorpx > x0) & (df.coorpx < x1) & (df.coorpy > y0) & (df.coorpy < y1)]
        print(f'  {d}: {df.codcon.nunique():,} conexiones en la escena · {sin:,} sin coordenadas')
        sin_coord[d] = int(sin)
        pz = carpeta / f'{d}_bycat_coord_pz.xlsx'
        if pz.exists():
            sin_coord[d] += int(pd.read_excel(pz, usecols=['codcon']).codcon.nunique())
        filas.append(df); archivos.append(f.name)
    df = pd.concat(filas).drop_duplicates(['codcon', 'codcat'])

    # una fila por conexión
    df['dom'] = (df.codcat == 102).astype(int)
    cx = df.groupby('codcon').agg(x=('coorpx', 'first'), y=('coorpy', 'first'), udu=('codudu', 'sum'),
                                  dom=('dom', 'max'), distrito=('nomdis', 'first')).reset_index()
    pts = gpd.GeoDataFrame(cx, geometry=gpd.points_from_xy(cx.x, cx.y), crs=32718)

    # manzanas del mapa 2D
    rg = gpd.read_file(datos / 'cenepred_riesgo.geojson')[['manzana', 'geometry']].rename(columns={'manzana': 'clave'})
    mz = manzanas_bin.geodataframe(datos)[['id', 'geometry']].rename(columns={'id': 'clave'})
    mz = mz[~mz.clave.isin(set(rg.clave))]
    bl = pd.concat([rg.to_crs(32718), mz.to_crs(32718)], ignore_index=True)

    dentro = gpd.sjoin(pts, bl, how='left', predicate='within')
    dentro = dentro[~dentro.index.duplicated(keep='first')]
    fuera = dentro[dentro.clave.isna()].drop(columns=['clave', 'index_right'])
    cerca = gpd.sjoin_nearest(fuera, bl, how='left', max_distance=CERCA)
    cerca = cerca[~cerca.index.duplicated(keep='first')]
    pts['clave'] = dentro.clave
    pts.loc[cerca.index, 'clave'] = cerca.clave
    n_dentro = int(dentro.clave.notna().sum()); n_cerca = int(cerca.clave.notna().sum())

    asig = pts[pts.clave.notna()]
    por = asig.groupby('clave').agg(n=('codcon', 'size'), udu=('udu', 'sum'), dom=('dom', 'sum'))
    salida = {
        'fuente': 'Catastro comercial de conexiones (archivos *_bycat_coord.xlsx), ubicado por coordenadas UTM 18S',
        'campos': ['conexiones', 'unidades de uso', 'con uso doméstico'],
        'totales': {
            'en_escena': int(len(pts)), 'en_manzana': n_dentro, 'a_menos_de_10m': n_cerca,
            'sin_manzana': int(len(pts) - n_dentro - n_cerca), 'sin_coordenadas': int(sum(sin_coord.values())),
            'unidades_de_uso': int(pts.udu.sum()),
        },
        'por_distrito': {k: int(v) for k, v in pts.groupby('distrito').size().items()},
        'archivos': archivos,
        'manzanas': {k: [int(r.n), int(r.udu), int(r.dom)] for k, r in por.iterrows()},
    }
    out = datos / 'conexiones_manzana.json'
    out.write_text(json.dumps(salida, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    t = salida['totales']
    print(f"{t['en_escena']:,} conexiones en la escena: {n_dentro:,} dentro de una manzana, {n_cerca:,} a menos de "
          f"{CERCA:.0f} m, {t['sin_manzana']:,} sin manzana · {len(por):,} manzanas con conexiones · "
          f"{t['sin_coordenadas']:,} sin coordenadas (no ubicables)")
    print('->', out, f'({out.stat().st_size / 1024:.0f} KB)')


if __name__ == '__main__':
    main(*sys.argv[1:])
