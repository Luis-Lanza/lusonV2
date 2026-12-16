# Ajustes del almacén: rediseño visual

Estado: direcciones de diseño en `design/ajustes-almacen/`; implementación direccion 01 elegida e implementandose.
Alcance: la pantalla «Ajustes» del almacén (`#/ajustes`): historial de ajustes de inventario, captura («Nuevo ajuste»), detalle del documento y contra-asiento.

## Specs

- S1 — Pedido original del usuario (texto exacto):

  > "si te pones al dia con los redisenios de UI, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a "ajutes" en el almacen. Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se pueda mejorar para tener UX UI, ten en cuenta que en ajustes va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso. Entonces exploremos ingresos y veamos como esta organizado "ajustes" en el almacen primero"

- S2 — Alcance confirmado en la pregunta de alcance: **solo la pantalla literal «Ajustes» (stock)** — el historial de ajustes de inventario, único rótulo «Ajustes» del menú (`#/ajustes`, `route: {section: 'adjustments'}`). No entra Catálogo ni Administración.

- S3 — Navegación (respuesta del usuario): «Mantener rutas actuales»: no se mueven rutas ni el menú.

- S4 — Altas y ediciones (respuesta del usuario): «Todas las altas y ediciones» van en **modal o drawer**; no se agregan paneles inline nuevos.

- S5 — Capacidad (texto del pedido): "en ajustes va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso". Un documento de ajuste admite 1–190 líneas.

- S6 — Preferencia declarada para listas largas de baterías: «Tabla densa + búsqueda + filtros marca/capacidad», con las acciones en modal.

- S7 — Conservar las reglas y las copias vigentes del ajuste: documento inmutable, conteo ciego (sin esperado ni stock en el catálogo antes de aplicar), un único contra-asiento con motivo obligatorio, autoridad por ubicación de la sesión (`odd/tasks/conteo-fisico-ajuste-stock.md` S1–S8, `odd/tasks/other-products-stock.md` S4/S8/S9). El rediseño no cambia contratos de API ni textos de negocio.

- S8 — Correcciones del usuario tras probar (verbatim, dos mensajes):
  1) "en INGRESOS correciones. 1. el espacio ahi en el documento es muy pequenio solo se logran ver 2 baterias y tengo que scrollear, me refiero en la seccion de la derecha" — en `#/ingresos/nuevo`, la lista de lineas del panel derecho «Documento» debe mostrar muchas mas lineas con menos scroll.
  2) "en el historial y en la pantalla ... debe poder cerrarse esto clickeando el fondo No solo con la X" — los drawers/modales de Ajustes (`#/ajustes`) e Ingresos (`#/ingresos`) deben cerrarse clickeando el fondo, con la misma semantica que la X y Escape.

- S9 — Correccion del usuario (verbatim): "ahora tanto ajustes como ingresos. estan asi, no ocupan todo el ancho del navegador, vez ese espacio blanco?" — las pantallas de Ajustes e Ingresos deben ocupar todo el ancho disponible, sin el espacio blanco a la derecha (hoy `.stock-entry` y `.stock-adjustment` limitan a `max-width: 1600px`).

## Tasks

- T1 [S1, S2, S4, S5, S6] — Direcciones de diseño: `design/ajustes-almacen/` con 3 artboards de estructura distinta + `design.json`, con los tokens de `design/system.md` — route: gentle-ai-worker — commit: 7206689
- T2 [S2, S4, S5, S6, S7] — Implementar la direccion 01 en en `apps/web/src/features/stock/` — route: gentle-ai-worker — commit: 5cbd1ee + 9b4ef65
- T3 [S8] — Implementar las correcciones S8: (a) mas altura para la lista de lineas del panel «Documento» de `#/ingresos/nuevo`; (b) cerrar con clic en el fondo el drawer de captura «Nuevo ajuste» y el drawer de documento de Ajustes, y el detalle/modal del historial de Ingresos (misma semantica que X/Escape), con pruebas — route: gentle-ai-worker — commit: 5909c8f
- T4 [S9] — Quitar el tope de ancho de las raices de Ajustes e Ingresos (`.stock-adjustment` y `.stock-entry` `max-width: 1600px` -> sin tope) manteniendo el padding del shell y sin desbordes horizontales, con pruebas — route: gentle-ai-worker — commit: f6cf9e5

## Log

- L1 (pedido original, verbatim): "si te pones al dia con los redisenios de UI, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a "ajutes" en el almacen. Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se pueda mejorar para tener UX UI, ten en cuenta que en ajustes va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso. Entonces exploremos ingresos y veamos como esta organizado "ajustes" en el almacen primero"
- L2 (aclaración de alcance): el menú «Ajustes» es `#/ajustes` (historial de ajustes de inventario); la configuración (baterías, precios, cuentas) está en Catálogo y Administración. El usuario eligió «Solo Ajustes (stock)».
- L3 (respuestas del cuestionario previo): «Mantener rutas actuales»; «Todas las altas y ediciones» a modal o drawer; listas largas de baterías como «Tabla densa + búsqueda + filtros marca/capacidad».
- L4 (exploración): pantalla actual `StockAdjustment.tsx` (historial con fila expandible, drawer de captura, modal de contra-asiento); catálogo de captura fijo en 25 ítems sin paginador; `design/system.md` al día; antecedentes `design/stock-count` (elegido `03-history-first.html`) y `design/other-products-stock/04-ajustes-dos-solapas.html`.
- L5 (direcciones): design/ajustes-almacen con 01-historial-documento-modal.html, 02-mesa-de-captura.html, 03-rail-de-documentos.html y design.json; canvas abierto; verificadas (tokens de design/system.md, JS OK, sin referencias externas).
- L6 (eleccion): el usuario eligio el artboard 01 Historial denso y documento en drawer; 02 y 03 quedan como alternativas. Handoff registrado con gentle_design implement (en curso).
- L7 (implementación, commits en la rama feat/ajustes-almacen-redisenio-visual): 7206689 diseño+doc; 5cbd1ee paginador del catálogo (page); 9b4ef65 historial filtrado, documento en drawer, bandeja de líneas contadas y paso de revisión. Checks: vitest 40/40 (spot check de la sesión), model 107/107, API 85/85, typecheck 0, lint 0. E2E ajustes: no verificado en vivo (el setup de auth falló, ajeno a ajustes).

- L8 (correcciones del usuario tras probar, verbatim):
  > "en INGRESOS. correciones. 1. el espacio ahi en el documento es muy pequenio solo se logran ver 2 baterias y tengo que scrollear, me refiero en la seccion de la derecha"
  > "en el historial y en la pantalla ... debe poder cerrarse esto clickeando el fondo No solo con la X"
  Con imagenes: (1) `#/ingresos/nuevo` con panel Documento cortado en ~2 lineas; (2) `#/ajustes` historial; (3) `#/ingresos` historial; (4) `#/ajustes` drawer «Nuevo ajuste» sin cierre por fondo.
- L9 (correccion del usuario, verbatim): "ahora tanto ajustes como ingresos. estan asi, no ocupan todo el ancho del navegador, vez ese espacio blanco?"
- L10 (T4, commit f6cf9e5): ancho completo de Ajustes e Ingresos (max-width none en .stock-entry y .stock-adjustment); vitest stock 944/944, typecheck 0, lint 0.
