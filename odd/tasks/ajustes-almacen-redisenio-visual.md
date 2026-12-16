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

## Tasks

- T1 [S1, S2, S4, S5, S6] — Direcciones de diseño: `design/ajustes-almacen/` con 3 artboards de estructura distinta + `design.json`, con los tokens de `design/system.md` — route: gentle-ai-worker — commit: pendiente
- T2 [S2, S4, S5, S6, S7] — Implementar la direccion 01 en en `apps/web/src/features/stock/` — route: gentle-ai-worker — commit: pendiente

## Log

- L1 (pedido original, verbatim): "si te pones al dia con los redisenios de UI, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a "ajutes" en el almacen. Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se pueda mejorar para tener UX UI, ten en cuenta que en ajustes va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso. Entonces exploremos ingresos y veamos como esta organizado "ajustes" en el almacen primero"
- L2 (aclaración de alcance): el menú «Ajustes» es `#/ajustes` (historial de ajustes de inventario); la configuración (baterías, precios, cuentas) está en Catálogo y Administración. El usuario eligió «Solo Ajustes (stock)».
- L3 (respuestas del cuestionario previo): «Mantener rutas actuales»; «Todas las altas y ediciones» a modal o drawer; listas largas de baterías como «Tabla densa + búsqueda + filtros marca/capacidad».
- L4 (exploración): pantalla actual `StockAdjustment.tsx` (historial con fila expandible, drawer de captura, modal de contra-asiento); catálogo de captura fijo en 25 ítems sin paginador; `design/system.md` al día; antecedentes `design/stock-count` (elegido `03-history-first.html`) y `design/other-products-stock/04-ajustes-dos-solapas.html`.
- L5 (direcciones): design/ajustes-almacen con 01-historial-documento-modal.html, 02-mesa-de-captura.html, 03-rail-de-documentos.html y design.json; canvas abierto; verificadas (tokens de design/system.md, JS OK, sin referencias externas).
- L6 (eleccion): el usuario eligio el artboard 01 Historial denso y documento en drawer; 02 y 03 quedan como alternativas. Handoff registrado con gentle_design implement (en curso).
