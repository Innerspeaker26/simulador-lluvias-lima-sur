# Simulador de lluvias 3D · Lima Sur

Versión del [simulador de lluvias 3D](https://innerspeaker26.github.io/simulador-lluvias/) para **Villa María del Triunfo, Villa El Salvador y San Juan de Miraflores**.

- Recuadro de 12,6 × 16,4 km con celdas de 15 m (840 × 1 093) en **UTM 18S (EPSG:32718)**, que es la zona de Lima.
- Terreno GEM‑15 de 0 a 1 059 m s.n.m., incluidas las lomas de VMT.
- 295 819 edificaciones y 3 120 km de calles.
- Las **manzanas** se cargan como capa con contorno discontinuo blanco (sin relleno): 20 724 manzanas del **INEI 2025** (`manzanas_inei_2025.gpkg`), recortadas a la escena. Hay 9 334 en VMT, 3 914 en SJM y 3 678 en VES. Al hacer clic se ve su código (`idmanzana`), zona, distrito, ubigeo y área. «Medir agua dentro» da el área de manzanas con agua.
- Los **límites de los tres distritos** (Overture Maps) se cargan como capas. Cada distrito tiene «Medir agua dentro», que da el área con agua, el % y el tirante medio dentro de ese distrito.

- **Capas del CENEPRED** (SIGRID, «Información CENEPRED › Escenario de riesgo › Lluvias asociadas al FEN › Nivel Lima Metropolitana y Callao»), del *Estudio de escenario de riesgo por inundaciones en Lima Metropolitana y el Callao en el marco del FEN 2026-2027* (CENEPRED, 2026). El 3D no muestra nada del CENEPRED: solo el relieve, las edificaciones, la lluvia y las manzanas INEI 2025 (contorno blanco discontinuo). El CENEPRED está en el **Mapa 2D · agua y riesgo por manzana** (botón arriba al centro).
  - El 2D es una **vista de resultados**: al entrar se pausa la simulación y el 3D deja de dibujarse. Al volver al 3D, la simulación sigue si estaba corriendo.
  - Al entrar se lee una vez el tirante máximo acumulado. «Actualizar» lo vuelve a leer.
  - **«Correr hasta el final»** avanza la simulación hasta que termina la lluvia del escenario, con los mismos pasos que el 3D pero sin dibujarlo. Lo hace en tandas de unos 0,25 s, con una barra de progreso y un botón para detener. Al terminar pinta el resultado final. La velocidad depende de la tarjeta gráfica.
  - El 2D refleja siempre la corrida actual: «Reiniciar» en el 3D borra también el tirante máximo, y al volver al 2D se lee de nuevo.
  - Cada manzana se **pinta según el nivel de agua que alcanzó**: el tirante máximo dentro de ella o a menos de 8 m de su borde (su frente de calle). Clases: baja 10–25 cm, media 25–50 cm, alta 0,5–1 m y muy alta > 1 m. Las manzanas con agua llevan contorno blanco discontinuo.
  - El **nivel de riesgo del CENEPRED** va como contorno de color (muy alto, alto, medio, bajo) sobre la misma manzana. Así se ve de un vistazo si una manzana de riesgo recibió agua (relleno azul) o no (solo contorno).
  - **Barra izquierda (nivel de agua por manzana):**
    - **KPI** *Manzanas inundadas* (10 cm o más, con el % del total de manzanas) y *Conexiones afectadas* (conexiones de agua en esas manzanas, con el % del total y sus unidades de uso).
    - Tabla por nivel de agua con manzanas y conexiones.
    - **Filtro por distrito** (desplegable: todos o un distrito a la vez): cambia el KPI, las manzanas pintadas, el clic y el CSV. No toca el filtro de distrito del CENEPRED, que es aparte.
    - La leyenda del contorno de riesgo, «Correr hasta el final», Actualizar, Encuadrar, el mapa base y el CSV por manzana (con conexiones y unidades de uso).
  - **Barra derecha (filtros del CENEPRED):** solo las capas y sus filtros (susceptibilidad, nivel de riesgo y bypass).
  - Mapa base: **gris claro de Esri** (World Light Gray Canvas, sin clave, con nombres hasta el detalle z16). También CARTO Positron, OpenStreetMap o sin fondo. Ninguno usa filtros: las teselas ya vienen en gris. Se reproyectan a la planta UTM 18S con una transformación afín por tesela.
  - **CARTO Positron** pide desde 2026 una clave gratuita (https://carto.com/basemaps/apikey); sin ella devuelve teselas con la marca «API KEY REQUIRED». Al elegirlo aparece un campo para pegar la clave, que se guarda solo en el navegador (localStorage `cartoKey`). Con clave guardada, CARTO pasa a ser el fondo por defecto.
  - Las manzanas de riesgo del CENEPRED reemplazan a su gemela INEI (mismo código), así cada manzana aparece una sola vez.
  - Clic en una manzana con agua o con riesgo: nivel de agua y tirante y, si tiene riesgo, susceptibilidad, vulnerabilidad, población, viviendas, menores de 5 y mayores de 65. Clic en un bypass (B): su afectación por aniegos.
  - Las teselas se piden a Internet (Esri, CARTO u OpenStreetMap, con su atribución abajo a la derecha). Sin conexión se puede usar el fondo satélite.

  - **Mapa de susceptibilidad** (ráster, 7,5 m): muy alta, alta, media y baja, con los colores del SIGRID. Resulta de una superposición ponderada de la pendiente, la altura sobre el drenaje (HAND) y el número de curva. Se filtra por clase y tiene control de opacidad.
  - **Nivel de riesgo** (1 358 manzanas censales de 2025 en la escena), coloreadas por riesgo. Se filtran por riesgo, susceptibilidad, vulnerabilidad y distrito. La tarjeta suma, para lo filtrado, población, viviendas, menores de 5 años, mayores de 65, establecimientos de salud e instituciones educativas.
  - **Paso a desnivel / bypass**: 4 en la escena, todos con «posible afectación» por aniegos: Óvalo Pachacútec (VMT), Separadora Industrial / Velasco Alvarado (VES), Pumacahua / Panamericana Sur (SJM) y Benavides / Panamericana Sur (Surco). Se filtran por afectación.
  - Comprobación: los totales coinciden con la tabla del estudio (anexo 7.6). Población por nivel de riesgo, muy alto / alto / medio:

    | Distrito | Muy alto | Alto | Medio |
    |---|---|---|---|
    | San Juan de Miraflores | 26 377 | 13 714 | 9 709 |
    | Villa María del Triunfo | 16 756 | 10 788 | 9 799 |
    | Villa El Salvador | 6 918 | 3 140 | 838 |

  - Con la llovizna del 4–5 nov 2026 (14 h, infiltración 0,5 mm/h), el área con más de 10 cm de tirante máximo fue el **2,7 %** de la susceptibilidad muy alta. En las otras clases fue 0,9–1,4 %, y el promedio de la escena es 0,75 %. En las manzanas de riesgo de los tres distritos fue el 1,4 % (14 de 1 012 ha). Es un evento muy pequeño; con tormentas de diseño la diferencia crece.

## Abrir

Haz doble clic en `iniciar_simulador.bat`, o ejecuta:

```bash
cd docs
python -m http.server 8771
```

y abre <http://localhost:8771/?ciudad=lima-sur>.

**GitHub Pages:** la web está en `docs/` y es estática. En *Settings → Pages* elige *Deploy from a branch*, rama `main` y carpeta `/docs`. La escena por defecto es `lima-sur`, así que basta con abrir la URL del sitio. La primera carga descarga unos 12–15 MB comprimidos y necesita un navegador con WebGL2.

## Escenarios de lluvia (Tormenta → Histórico)

| Escenario | Lluvia | Fuente |
|---|---|---|
| **Llovizna observada 4–5 nov 2026** (inicial) | 11,7 mm en 24 h (10,4 mm en 14 h, ~0,7 mm/h) | Estación SENAMHI Villa María del Triunfo |
| Umbral SONICS P90 / P95 / P99 · 1 día | 0,7 / 1,1 / 2,4 mm | PISCOp v3.0, días con lluvia 1981–2025 |
| Umbral SONICS P99 · 5 días | 7,0 mm | PISCOp v3.0, acumulados de 5 días |
| El Niño 1982‑83, 1997‑98, 2016‑17, 2022‑23 | de 1,4 a 5,0 mm en 3 días | PISCOp v3.0 |
| Día récord 1981–2025 (17 ago 1986) | 15,2 mm | PISCOp v3.0 |
| Lluvia de 1970 (referencia) | 17 mm | Cifra que cita SENAMHI |
| Episodio posible del verano 2027 | 20 mm | Pronóstico de SENAMHI |

**Sobre SONICS.** SONICS es el Sistema de Observación de Inundaciones Potenciales de SENAMHI. Fija sus umbrales de lluvia con PISCO, usando los percentiles 75/90/95/99 de los acumulados de 1, 5 y 10 días. Aquí se calcularon igual, promediando las 2 celdas de PISCOp que cubren los distritos. Como en Lima casi todos los días son secos, se usaron solo los días con lluvia (≥ 0,1 mm).

El resultado completo está en `docs/data/lima-sur/lluvia.json` (clave `sonics`).

| Acumulado | P75 | P90 | P95 | P99 | Máximo |
|---|---|---|---|---|---|
| 1 día | 0,4 | 0,7 | 1,1 | 2,4 | 15,2 |
| 5 días | 1,0 | 1,7 | 2,7 | 7,0 | 43,8 |
| 10 días | 1,7 | 3,0 | 4,9 | 12,4 | 45,1 |

**Diseño (IDF de SENAMHI).** La región es P5, consultada en el punto del bypass Pachacútec. Da 30 mm en 24 h para 2 años y 62 mm para 100 años. Son valores muy por encima de lo que se ha registrado en Lima, así que conviene tomarlos con cautela.

**Libre.** Intensidad de 0,1 a 30 mm/h y duración de hasta 24 h.

## Prueba: llovizna del 4–5 nov 2026, a las 14 h simuladas

Con infiltración de 0,5 mm/h, al final de las 14 h de llovizna se obtuvo esto en toda la escena. Son cifras anteriores a tratar las manzanas como techos (ver más abajo); con ese cambio el agua se concentra más en las calles.
- 155 ha con más de 10 cm de agua y 11 ha con más de 50 cm.
- 62 km de calles con más de 10 cm y 12 km con más de 30 cm.

| Distrito | Área con > 10 cm | % del distrito |
|---|---|---|
| Villa María del Triunfo | 48,9 ha | 0,7 % |
| Villa El Salvador | 39,4 ha | 1,2 % |
| San Juan de Miraflores | 25,6 ha | 1,2 % |

Tirante máximo dentro de unos 120 m de cada punto donde la prensa reportó inundación. Las coordenadas de los puntos son aproximadas:

| Punto | Tirante máximo simulado |
|---|---|
| Bypass Pachacútec (VMT) | 0,35 m |
| Av. Los Héroes (SJM) | 0,39 m |
| Alrededores del Hospital de Emergencias (VES) | 0,18 m |

## Advertencias

- PISCOp tiene celdas de unos 11 km y en la costa de Lima mezcla llovizna, neblina y sesgos del satélite. Las celdas dan entre 26 y 82 mm al año, más que lo medido en las estaciones urbanas. Úsalo para comparar escenarios, no como valor exacto.
- La infiltración inicial es baja (0,5 mm/h) porque casi no hay drenaje pluvial y pistas y techos son impermeables. Con 4 mm/h, como en el norte, la llovizna se infiltraría entera y no habría charcos, cosa que no coincide con lo que pasó en noviembre de 2026.
- El desborde de buzones de desagüe, que agravó las inundaciones de 2026, no está modelado.

## Regenerar

```bash
pip install -r python/requirements.txt
python python/preparar_escena.py lima-sur
python python/preparar_lluvia_lima.py
python python/manzanas_desde_gpkg.py <ruta>/manzanas_inei_2025.gpkg lima-sur
python python/techos_manzanas.py lima-sur                            # manzanas como techos (después de las manzanas y calles)
python python/cenepred_capas.py <ruta>/manzanas_inei_2025.gpkg      # capas del CENEPRED desde python/fuentes_cenepred/
```

## Manzanas como techos

Las huellas de edificaciones de Overture cubren en promedio solo el 27 % de cada manzana del INEI en Lima Sur, y un tercio de las celdas de manzana no tiene ninguna. Con el umbral del visor (celda bloqueada si al menos el 60 % está construida), casi todas las manzanas quedaban como suelo abierto y la lluvia se empozaba dentro de ellas: el 43 % de las celdas con agua caía dentro de una manzana.

`python/techos_manzanas.py` corrige `cobertura.u8`:
- Cada celda de 15 m que cae al menos en un 50 % dentro de una manzana pasa a ser techo: un obstáculo impermeable, como las edificaciones del modelo 3D.
- Las celdas que cruza el eje de una vía principal, secundaria o local quedan abiertas, para que el agua corra por calles y avenidas.
- Los patios y huecos de hasta 100 celdas encerrados entre techos también pasan a techo.
- Los parques y áreas verdes nunca pasan a techo, aunque estén dentro de una manzana del INEI (el INEI registra la mayoría de parques, plazas y losas como manzanas). Quedan como suelo abierto: absorben lluvia y juntan agua si están más bajos que su entorno. Salen de `zonas.u8` (ver abajo). La excepción son los parques que en la rejilla de 15 m quedan totalmente encerrados entre techos, sin una celda de calle al lado: siguen la regla de los huecos, porque si no serían pozos sin salida entre muros de 8 m que juntan el agua de toda la manzana.
- La cobertura original de Overture se guarda en `python/cache/` y el script parte siempre de ella.

En el visor, `app.js` hace dos ajustes más al relieve que usa el modelo de agua (no al que se dibuja):
- `drenarTechos()` rellena las hondonadas del relieve bajo los techos, así que la lluvia que cae sobre una manzana escurre hacia la calle y no queda retenida encima.
- `acondicionarCalles()` quita los baches de las calles. Con las manzanas como muros, cada calle es un canal de una celda, y cada hondonada de GEM-15 (relieve de 15 m, con ruido de decenas de centímetros) atrapaba el agua: unas 27 000 depresiones guardaban cerca del 40 % de la llovizna. Se rellenan las de hasta 0,5 m de profundidad, las de hasta 4 celdas a cualquier profundidad (muescas entre manzanas cerradas por techos en tres lados) y las urbanas a cualquier profundidad: aquellas en que al menos la mitad de las celdas toca un techo, como la hondonada de 4,9 m que forman las calles del Sector 1 de VES. Se conservan el bypass y los bajos hondos en terreno abierto (cerros, canteras, arenales).

Con estos cambios, el bypass Pachacútec recibe solo el agua del óvalo y de la propia avenida: la Av. 26 de Noviembre sube hacia el puente y el agua que baja de los cerros se desvía por las calles del lado este, sin entrar a la trinchera. Antes llegaba cruzando las manzanas.

### Parques y cruces de avenidas

`python/parques_cruces.py` escribe `docs/data/lima-sur/zonas.u8`, una rejilla con dos marcas:
- **1 = parque o área verde.** Son los polígonos de Overture Maps 2026-11-18 (base/land_use) de clase parque, césped, cancha, jardín, juegos infantiles, pista o área recreativa: 4 584 polígonos, 848 ha. Se marca una celda cuando al menos la mitad cae dentro. Los cementerios y colegios no se incluyen. Las losas deportivas de concreto quedan como suelo que absorbe, lo que sobrestima un poco su infiltración.
- **2 = cruce de avenidas.** Son las celdas a menos de 20 m de donde se cruzan dos avenidas de nombre distinto (vías principales o secundarias, o con nombre «Avenida»): 2 613 cruces.

`acondicionarCalles()` no rellena una hondonada si su punto más bajo está en un cruce de avenidas o en un parque y además es un hoyo del suelo desnudo, sin contar los techos, de al menos 10 cm. Ahí manda el desnivel del suelo, a cualquier profundidad. Las demás se rellenan como cualquier bache de calle:
- las que solo rozan el cruce y tienen el fondo calle abajo;
- las de parques en ladera que quedan «encajonados» porque las manzanas de abajo son muros de 8 m, aunque el suelo siga bajando.

Una hondonada conservada guarda solo la hondura del suelo desnudo. Si las manzanas de alrededor (muros de 8 m) le cierran la salida natural, el fondo se levanta lo necesario, para que la poza no sea más honda que el hoyo del suelo. En Lima Sur se conservan así 80 hondonadas en cruces de avenidas y 356 en parques.

```bash
python python/parques_cruces.py lima-sur     # consulta Overture la primera vez (guarda python/cache/parques_lima-sur.geojson)
python python/techos_manzanas.py lima-sur
```

## Edificaciones en binario

Las 295 819 edificaciones se guardan en `docs/data/lima-sur/edificios.bin` con los techos ya triangulados (`python/edificios_bin.py`; `preparar_escena.py` lo escribe directamente). Frente al antiguo `edificios.json` pesa 4,3 MB comprimido en vez de 7,2 MB, y el navegador no tiene que leer 22 MB de JSON ni triangular los polígonos: en Chrome el visor queda listo en unos 2,7 s en vez de 6,3 s (medido en local).

El visor ya no espera ese archivo al abrir. Lo descarga recién cuando la cámara se acerca a menos de 8 km del punto mirado, y lo arma por tramos para no congelar la página. Las viviendas solo se dibujan por debajo de 4 km: crecen desde el suelo al acercarse y se hunden al alejarse más de 4,8 km. Así la vista general es más liviana y quien no se acerca no descarga los 10 MB. La simulación no cambia, porque el agua choca con `cobertura.u8` y no con esta malla.

Las 20 724 manzanas del INEI 2025 se guardan del mismo modo en `docs/data/lima-sur/manzanas.bin` (`python/manzanas_bin.py`; `manzanas_desde_gpkg.py` lo escribe directamente). Los vértices van en decímetros de la escena, como diferencias entre vértices, y los datos de cada manzana (código, distrito y área) en un JSON al final. Pesa 1,25 MB (0,6 MB comprimido), frente a 8,3 MB (1,2 MB comprimido) del antiguo `manzanas.geojson`. Como ya viene en metros, el navegador no tiene que proyectar 166 mil coordenadas: lo lee en unos 50 ms en vez de 340 ms. El redondeo a 5 cm mueve algún borde de celda: al regenerar con este archivo, `techos_manzanas.py` cambia 245 de 918 120 celdas y `conexiones_por_manzana.py` reasigna 21 de 242 334 conexiones. Los archivos publicados (`cobertura.u8`, `conexiones_manzana.json`) se generaron con el GeoJSON original. Para convertir un GeoJSON de manzanas: `python python/manzanas_bin.py <manzanas.geojson> lima-sur`.

## Pasos a desnivel grabados en el terreno

El GEM-15 de 15 m promedia la zanja de un bypass con sus muros y veredas, así que el agua no se junta ahí. `python/grabar_bypass.py` graba cada bypass como un valle cerrado y guarda las celdas en `docs/data/lima-sur/bypass_grabado.json`. El visor lo aplica al cargar y dibuja encima el puente (tablero, barandas y columnas), solo visual: el modelo hidráulico no lo ve y el agua pasa por debajo. Con `?bypass=0` se usa el terreno original, sin puentes.

- Datos del usuario: altura de los pilares del puente (desde el punto más bajo de la vía de abajo) y ancho de la vía de abajo. VES (Velasco Alvarado bajo Separadora Industrial): 4 m y 15 m. VMT (Pachacútec bajo el óvalo 26 de Noviembre): 3,8 m y 15 m. SJM (Pumacahua / Panamericana Sur) queda sin grabar hasta tener datos.
- Fondo = nivel de la vía de arriba en el cruce − 1 m de losa y vigas (supuesto) − altura de pilares. Horizontal bajo la vía de arriba y 5 m a cada lado.
- Rampas al 5 % (supuesto) a ambos lados, hasta la rasante natural: una recta por el nivel del puente con la pendiente que tiene la avenida a 150–380 m, donde el GEM no está suavizado. Donde la rampa la alcanza está el borde del valle; pasado el borde, la calzada baja al 5 % hasta la calle del GEM.
- Muros de contención: franja de celda y media a cada lado de la calzada, subida al menos al borde más bajo + 0,5 m.
- La calzada grabada es la franja más angosta en la que las celdas de 15 m se tocan por un lado (el agua del modelo no pasa por las esquinas): unos 22 m de ancho, 1–2 celdas en diagonal. Su borde se ve escalonado porque la rejilla es de 15 m. Pasado el borde del valle la calzada solo se rellena, nunca se excava, para no dejar pozas sueltas.
- Agua que retiene antes de desbordar: VES 2,4 m en el fondo (Velasco Alvarado baja 3,8 % hacia el suroeste, así que ese borde es bajo); VMT 4,7 m (la avenida es casi plana).

```
python python/grabar_bypass.py lima-sur
```

## Conexiones de agua por manzana

`python/conexiones_por_manzana.py` lee los Excel `*_bycat_coord.xlsx` (catastro comercial: una fila por conexión y categoría tarifaria, con coordenadas UTM 18S) de los 10 distritos que tocan la escena. Ubica cada conexión en su manzana y guarda `docs/data/lima-sur/conexiones_manzana.json`.

- Conexión = `codcon` único; unidades de uso = suma de `codudu`.
- Manzana: la que contiene el punto o, si el medidor cae en la vereda, la más cercana a menos de 10 m. El 99 % está a menos de 5,2 m del borde de una manzana, así que no hay desfase de datum.
- Resultado: 242 334 conexiones en la escena. 139 544 caen dentro de una manzana, 102 600 a menos de 10 m y 190 quedan sin manzana. Hay 13 004 manzanas con conexiones y 401 136 unidades de uso.
- No se pueden ubicar las conexiones sin coordenadas (14 427 en esos distritos, incluidos los `*_pz.xlsx`).
- **Privacidad**: el JSON solo tiene conteos por manzana (conexiones, unidades de uso, domésticas). No incluye nombres, direcciones ni códigos de suministro. Los Excel no se copian al proyecto ni al repositorio.

```
python python/conexiones_por_manzana.py <ruta>/BC_distritos_manzanas lima-sur
```

## Fuentes

- Terreno: GEM‑15 v1 (Google, CC‑BY 4.0) y Copernicus GLO‑30.
- Imagen: Copernicus Sentinel‑2.
- Edificaciones, calles y límites: Overture Maps.
- Lluvia: PISCOp v3.0 y curvas IDF de SENAMHI.
- Manzanas: INEI, Censos Nacionales 2025 (`manzanas_inei_2025.gpkg`).
- Riesgo, susceptibilidad y bypass: CENEPRED (2026), SIGRID, servicio `sigrid/Informacion_CENEPRED/MapServer` (capas 302070301, 302070303, 302070304). Se bajaron desde el visor público del SIGRID, que genera el token del usuario PUBLICO; las copias están en `python/fuentes_cenepred/`.
- Evento observado: estación SENAMHI de VMT (nota de La República, 05/11/2026).
