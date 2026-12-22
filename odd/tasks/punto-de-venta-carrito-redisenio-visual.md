# Rediseño visual del carril «Venta en curso» de Punto de venta (sucursal)

Estado: cerrado (T1–T5; veredictos y evidencia en L5–L7); publicación (push/PR) pendiente de decisión del humano. Alcance: el panel «Venta en curso» (carrito/rail) de `#/ventas` de sucursal, en escritorio y angosto. Catálogo, historial de ventas, papel/PDF y comportamiento de dominio quedan intactos.

## Specs

S1. Alcance (L1), verbatim: «en punto de venta en una sucursal el carrito/sibar donde se colocan los productos se ve asi:». Es el panel «Venta en curso» de Punto de venta de sucursal (`apps/web/src/features/pos/PointOfSale.tsx`, carril `.pos-rail-body` en `apps/web/src/style.css`).

S2. La barra de scroll no tapa la UI (L1), verbatim: «mira, la barra del scroll tapa parte de la ui», sobre la captura donde la barra del carril se superpone al precio y a los bordes de las tarjetas. El carril del carrito no puede tapar ni recortar contenido: el patrón de referencia es el rail de la cotización de proformas (`design/proformas-sucursal/01-tabla-densa-con-rail.html`), con scroll contenido dentro del carril.

S3. El control de serie debe parecer clickeable (L1), verbatim: «ademas esto que es un boton donde sale 1 unidad - 12 meses-- no parece boton para clickear». La fila/botón que hoy muestra «1 unidad · 12 meses · 0 de 1 con serie ▸» es un control desplegable y tiene que verse y sentirse como tal (forma de botón, estados hover/foco/abierto, jerarquía y copia claras), conservando su función actual de capturar series/garantía.

S4. Adaptar la tarjeta de línea de proformas a Punto de venta (L1), verbatim: «por ejemplo en proformas si esta bien pensado, se que tiene menos componentes, pero me gusta la idea hay que adaptarla tambien a punto de venta». La tarjeta de línea de la cotización (producto + precio arriba, controles `−`/`+` de cantidad, `PRECIO UNIT.`, `Quitar`, `Mínimo autorizado` debajo, contador de líneas en la cabecera y nota del carril al pie) es la idea a adoptar y adaptar a los componentes extra que tiene POS (series/garantía, polaridad/marca según línea, etc.).

S5. Direcciones de diseño primero (L2), verbatim: «Direcciones de diseño primero». Se dibujan tres direcciones distintas en `design/punto-de-venta-carrito/` sobre `design/system.md`; ninguna implementación toca código de la app hasta que el humano elija una dirección, y las demás quedan alternativas.

S6. Artboards autocontenidos con tokens del sistema (L2 y skill design): cada artboard usa sólo tokens y reglas de `design/system.md`, es autocontenido (CSS/JS/SVG inline, fuentes del sistema, ninguna URL externa), con contenido realista en español, a 1440 y a 390.

S7. Comportamiento de dominio intacto: series/garantía, precios editables, mínimo autorizado, quitar línea, cantidades, totales, moneda, estados de envío y "pendiente/confirmado" existentes siguen exactamente igual; sólo cambia la UI del carril (marcado, estilos y tests de UI). El catálogo, el historial de ventas, los PDF y la API no cambian.

S8. Sincronizar el sistema de diseño (L2), verbatim: «Sí, sincronizalo primero». `design/system.md` está viejo respecto de `apps/web/src/style.css`: se regeneran `design/system.md` y `design/system.html` desde la fuente actual antes de diseñar.

S9. Dirección elegida (L4), verbatim: «01 · Tarjeta de línea con carril reservado». Se implementa `design/punto-de-venta-carrito/01-tarjeta-linea-rail-reservado.html` como especificación visual del carril «Venta en curso» de `#/ventas` de sucursal: tarjeta de línea de proformas adaptada a POS (cabecera producto + precio, controles de cantidad `−`/`+`, precio unitario, `Quitar`, marcas de unidad, `Mínimo autorizado` y nota de ajuste, trato «se cobra por cantidad» para otros productos), control de serie como botón desplegable real con estados con serie/parcial/vacío y hover/foco/expandido, carril de scroll contenido con canaleta reservada que no tapa precios ni bordes, contador de líneas en la cabecera y pie con «Cobrar y emitir garantía». Las direcciones 02, 03 y la comparativa 04 quedan alternativas y no se implementan.

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 | — | parent (tracking): este documento + espejo Engram + todo | en este documento |
| T2 | S8 | writer `gentle-ai-worker`: sincronizar `design/system.md` y `design/system.html` desde `apps/web/src/style.css` | `1a315f4` — slice propio de revisión (~1.100 líneas: regeneración completa de los dos archivos de sistema, sin cambios de app); cubrió S8 |
| T3 | S5, S6 | writer `gentle-ai-worker`: direcciones 01–03 + `design.json` en `design/punto-de-venta-carrito/` | `7d02512` — slice propio de revisión (~2.200 líneas: cuatro artboards + manifiesto + L3); cubrió S5 y S6 |
| T4 | S1–S4, S7, S9 | writer `gentle-ai-worker`: implementación de la dirección 01 en `PointOfSale.tsx` + `point-of-sale.css` + tests web | `83992cb` — slice propio de revisión (~370 líneas: componente + CSS + tests); cubrió S1–S4, S7, S9; RED 9 failed/46 passed → GREEN 55 passed; suites vecinas `SalesHistory` + `WholesaleSale` 108 passed; `typecheck` y `build` exit 0; spot check del padre `npm --prefix apps/web test -- src/features/pos/PointOfSale.test.tsx` → 55 passed. Risk: item 3 (cambia `apps/web/src/shared/point-of-sale.css`, hoja compartida por `WholesaleSale` y `SalesHistory`; reglas nuevas bajo `.point-of-sale:not(.wholesale-sale)`/`.pos-line` y bases intactas) → verificador independiente en T5 |
| T5 | S1–S8, S9 | verificación independiente (`gentle-ai-verify`) + advisories + cierre | `6cb72b7` — veredicto del verificador: S1, S2, S3, S4, S7, S9 y Risk item 3 todos MET, sin blockers; advisories aplicados en `6cb72b7` (comentario duplicado eliminado en `point-of-sale.css`, `.pos-rail-body` región enfocable `role="region"`/`aria-label`/`tabIndex={0}`/`:focus-visible` como el artboard, y test de regresión durable `PointOfSale.rail-probes.test.tsx`); 114 tests verdes en 4 suites, `typecheck` y `build` exit 0 |

## Log

L1. Humano, verbatim:

«perfecto!

quiero continuar arreglando temas de UI. 

en punto de venta en una sucursal el carrito/sibar donde se colocan los productos se ve asi:

[Image #1]   mira, la barra del scroll tapa parte de la ui, [Image #2] ademas esto que es un boton donde sale 1 unidad - 12 meses-- no parece boton para clickear. 

[Image #3] por ejemplo en proformas si esta bien pensado, se que tiene menos componentes, pero me gusta la idea hay que adaptarla tambien a punto de venta. 

quiero que me digas si me entiendes»

L2. Humano, respuestas a las dos decisiones previas al arranque: design system «Sí, sincronizalo primero»; enfoque «Direcciones de diseño primero». Antes de eso, el humano aprobó arrancar con «perfecto arranquemos!» tras el resumen de entendimiento (los tres puntos: scroll que tapa la UI, control de serie que no parece botón, adoptar la tarjeta de línea de proformas).

L3. Writer T3 (S5, S6): direcciones visuales del carril «Venta en curso» en `design/punto-de-venta-carrito/` — `01-tarjeta-linea-rail-reservado.html` (Dirección 01 · Tarjeta de línea con carril reservado), `02-lista-compacta-control-pastilla.html` (Dirección 02 · Lista compacta con control en pastilla), `03-documento-bandeja-series.html` (Dirección 03 · Documento con bandeja de series), `04-angosto-390.html` (comparativa de las tres a 390 px) y `design.json`. Son alternativas sobre `design/system.md`, todas con carril de scroll con canaleta reservada, control de serie con estados con serie/parcial/vacío y tarjeta adaptada de proformas; ninguna dirección elegida todavía y sin cambios de código de la app.

L4. Humano elige dirección (respuesta a la pregunta con las tres direcciones y el canvas abierto), verbatim: «01 · Tarjeta de línea con carril reservado». S9 registra la elección; 02, 03 y 04 quedan alternativas. Handoff de implementación abierto con `gentle_design` `implement` sobre `punto-de-venta-carrito/01-tarjeta-linea-rail-reservado.html`.

L5. Writer T4 (S1–S4, S7, S9): implementada la Dirección 01 en `apps/web/src/features/pos/PointOfSale.tsx`, `apps/web/src/shared/point-of-sale.css` y `apps/web/src/features/pos/PointOfSale.test.tsx`. Carril `.pos-rail-body` con canaleta de scroll reservada (`scrollbar-gutter: stable`, scrollbar thin de tokens, lienzo y padding propios); control de serie como botón real (borde, hover, foco, `aria-expanded`, chevron en círculo, kicker «Serie y garantía» y tag de estado «Con serie» / «Falta serie» / «Falta N serie(s)»); tarjeta de línea con cabecera producto + subtotal, controles en línea `−`/cantidad/`+`, precio unitario, `Quitar`, marcas de unidad, mínimo autorizado con nota de ajuste, nota «Se cobra por cantidad» para otros productos, contador de líneas + chip de unidades en la cabecera y pie con «Cobrar y emitir garantía». RED: `npm --prefix apps/web test -- src/features/pos/PointOfSale.test.tsx` 9 failed | 46 passed; GREEN: 55 passed (55); suites `PointOfSale` + `SalesHistory` + `WholesaleSale` 108 passed (3 archivos); `npm --prefix apps/web run typecheck` exit 0; `npm --prefix apps/web run build` exit 0. Spot check del padre: `npm --prefix apps/web test -- src/features/pos/PointOfSale.test.tsx` → 55 passed, exit 0. Sin cambios de API, catálogo, historial ni PDF. `Risk: item 3` (hoja compartida `point-of-sale.css`) → verificador independiente en T5.

L6. Verificador independiente `gentle-ai-verify` sobre `83992cb` (baseline `49a414b`): veredicto MET en S1, S2, S3, S4/S9, S7, Risk item 3 y calidad de tests (con advisory de regex de CSS dependientes de formato). Corrió en scratch `npm --prefix apps/web test -- src/features/pos/PointOfSale.test.tsx src/SalesHistory.test.tsx src/features/wholesale/WholesaleSale.test.tsx` → 108 passed; baseline 101 passed; `typecheck` exit 0; sonda independiente 6 tests verdes. Confirmó bases `.pos-qty`/`.pos-remove`/`.pos-tag` intactas, overrides nuevos bajo `.pos-line` y panel guardado por `.point-of-sale:not(.wholesale-sale)`, y que `WholesaleSale`/`SalesHistory` no usan clases nuevas. Advisories sin blockers: comentario duplicado en `point-of-sale.css`; `.pos-rail-body` no enfocable como `.rail-lane` del artboard.

L7. Writer (continuación, S2/S9): aplicados los dos advisories en `6cb72b7` — comentario duplicado eliminado, `.pos-rail-body` ahora `role="region"` con `aria-label` «Líneas de la venta, N en total», `tabIndex={0}` y `:focus-visible` (`2px solid var(--wine); outline-offset: 3px`) como el artboard, con `ol.pos-lines` conservando su semántica de lista sin label duplicado; agregado el test durable del verificador como `apps/web/src/features/pos/PointOfSale.rail-probes.test.tsx` (S2/S3/S4/S7/S9/Risk 3 + contrato de región enfocable). RED 1 failed | 5 passed → GREEN 114 passed (4 archivos), `typecheck` exit 0, `build` exit 0. Spot check del padre: `npm --prefix apps/web test -- src/features/pos/PointOfSale.rail-probes.test.tsx` → 6 passed, exit 0. Stack local reconstruido y redesplegado con la UI nueva (`luson-local:latest`, https://localhost:8443, health ok, asset `index-DDEhFV3A.js` y luego rebuild final). Feature cerrada; push/PR pendiente de decisión del humano.

L8. Publicación (autorizada por el humano, verbatim: «PERFECTO!!!! COMMIT PUSH Y MERGE»): rama pusheada y PR #61 abierto contra `master`. CI del run `51161600740`: `go`, `go-postgresql` (10m19s) e `image` en verde; `frontend` falló en `npm run lint` (Biome) con un error nuevo: `src/features/pos/PointOfSale.tsx:589 lint/a11y/noNoninteractiveTabindex` en el `.pos-rail-body` enfocable de la continuación. Arreglado en `976f714` (writer, S2/S9): el carril pasa a `<section className="pos-rail-body" tabIndex={0} aria-label="Líneas de la venta, N en total">` (rol `region` implícito por nombre accesible) con un `biome-ignore lint/a11y/noNoninteractiveTabindex` justificado como el del repo (`features/closing/ui.tsx`), sin tocar CSS ni tests. Verificación: `npm --prefix apps/web run lint` exit 0 / 0 errores (67 warnings preexistentes); `PointOfSale` + `rail-probes` + `SalesHistory` + `WholesaleSale` 114 passed; `typecheck` exit 0; `build` exit 0; spot check del padre `npm --prefix apps/web run lint` → exit 0, 0 errores. Se pushea y se espera CI verde para mergear con merge commit.
