# Rediseño visual y de flujo de Ingresos al Almacén (`#/ingresos`)

Rediseño visual y de flujo de las pantallas de ingreso de mercadería al Almacén, con la disciplina de
`design-taste-frontend` y las reglas de `gentle-design` sobre `design/system.md`. Fase actual: diseño
aprobado (dirección A, artboard `02-carga-documento.html`) con el alcance acordado; la implementación
está en curso.

## Specs

S1. Pedido del humano, verbatim: «si te pones al dia con los redisenios de UI, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a ingresos en el almacen.»

S2. Pedido del humano, verbatim: «Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se puede mejorar para tener UX UI, ten en cuenta que en ingresos va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso.»

S3. Decisión del humano registrada en la conversación: «Sí: índice + vista de carga dedicada (recomendada)» — `#/ingresos` = índice de ingresos filtrable; «Nuevo ingreso» abre una vista dedicada a pantalla completa de dos paneles (catálogo | documento) con alta rápida y confirmación en modal.

S4. Contexto de la decisión (pedido del humano, verbatim: «que me recomiendas y porque»): el ingreso de 50-100 baterías es una sesión de trabajo larga que necesita el ancho completo; el modal se reserva para tareas cortas —confirmación y alta rápida— y el índice es para consulta.

S5. Catálogo del proveedor con stock actual (decisión posterior del humano, verbatim): «B · Solo stock, sin precio (recomendada)» — «T3 implementa los filtros del historial y el stock por variante. Se quita last_price del catálogo y la columna de precio del artboard 02. Si querés precio de compra, se diseña como feature aparte.» — el catálogo agrega solo el stock actual de cada variante en la ubicación de ingreso; el precio de compra queda fuera de alcance de este rediseño.

S6. Filtros del índice: «Los cuatro (recomendado)» — «Proveedor, rango de fechas, estado vigente/revertido y búsqueda por nota.»

S7. Alta rápida y pegar lote: «Pegar lote + atajos (recomendado)» — «Un botón/atajo abre un overlay donde pegar SKU y cantidad de varias líneas; el buscador usa Enter para agregar y seguir.»

S8. Borrador: «Borrador guardado en el navegador (recomendado)» — «Sobrevive refresh/cierre de la pestaña; al volver se reanuda o se descarta a mano.»

## Tasks

- T1 · S1, S2, S3, S4 · crear el documento ODD de la feature (`odd/tasks/ingresos-almacen-redisenio-visual.md`) · ee50cac
- T2 · S1, S2, S3, S4 · autorar los artboards y `design.json` en `design/ingresos-almacen/` · ee50cac
- T3 · S5, S6 · API: filtros aditivos en `GET /api/stock-entries` (supplier_id, from, to, status vigente/revertido, búsqueda por nota) y stock actual por variante en `GET /api/suppliers/{id}/catalog`; actualizar `apps/api/docs/stock-entries.md` y `apps/api/docs/suppliers.md` y sus tests · —
- T4 · S3 · Índice `#/ingresos`: barra de filtros, tabla densa de historial, paginación 10/25/50, CTA «Nuevo ingreso» y fila que abre el detalle; estado de ruta para la vista de carga dedicada · —
- T5 · S3, S5, S7 · Vista de carga dedicada dirección A (artboard `02-carga-documento.html`): dos paneles (catálogo del proveedor con stock | documento), virtualización de listas, avance y estado de duplicados, totales, atajos de teclado, overlay de alta rápida y «pegar lote», y vista angosta apilada (`06-angosto-carga.html`) · —
- T6 · S8 · Confirmación del ingreso en modal (`04-confirmar-ingreso.html`) y borrador persistente en el navegador con reanudar/descartar · —
- T7 · S2 · Detalle y reversión unificados en el mismo patrón de modal (`05-detalle-y-reversion.html`), más un visual-audit e2e nuevo de ingresos y la actualización de e2e/unitarios existentes · —

## Log

L1 (2026-12-15, pedido del humano, verbatim): «si te pones al dia con los redisenios de UI, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a ingresos en el almacen. Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se puede mejorar para tener UX UI, ten en cuenta que en ingresos va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso.»

L2 (2026-12-15, decisión del humano a partir de «que me recomiendas y porque»): se recomienda y elige la opción 2, «Sí: índice + vista de carga dedicada (recomendada)»: `#/ingresos` queda como índice de ingresos filtrable y «Nuevo ingreso» abre una vista dedicada a pantalla completa de dos paneles (catálogo | documento) con alta rápida y confirmación en modal. Razón: un ingreso de 50-100 baterías es una sesión larga que necesita ancho completo; el modal se reserva para tareas cortas (confirmación y alta rápida) y el índice es para consulta.

L3 (2026-12-15, diseño): se autoran `design/ingresos-almacen/design.json` y seis artboards en `design/ingresos-almacen/` — `01-indice-ingresos.html` (índice filtrable), `02-carga-documento.html` (dirección A, mesa de dos paneles), `03-carga-teclado.html` (dirección B, command-first), `04-confirmar-ingreso.html` (confirmación en modal con error de líneas), `05-detalle-y-reversion.html` (detalle y contra-asiento como dos estados del mismo modal) y `06-angosto-carga.html` (carga a 390 px) —, con `feature` apuntando a este documento. Queda pendiente la aprobación del humano antes de planificar la implementación.

L4 (2026-12-15, decisión del humano, verbatim): «me gusta mas la direccion A, que mas debo decidir?» — artboard elegido: `design/ingresos-almacen/02-carga-documento.html` (dirección A, mesa de dos paneles); los demás artboards del diseño son alternativas.

L5 (2026-12-15, decisiones del humano, etiquetas de opción y descripciones verbatim): Catálogo — «Stock actual + último precio (recomendado)», «Amplía la lectura del catálogo con stock de la ubicación y último precio de ingreso de ese proveedor. Cambio aditivo de la API.»; Alta rápida — «Pegar lote + atajos (recomendado)», «Un botón/atajo abre un overlay donde pegar SKU y cantidad de varias líneas; el buscador usa Enter para agregar y seguir.»; Filtros — «Los cuatro (recomendado)», «Proveedor, rango de fechas, estado vigente/revertido y búsqueda por nota.»; Borrador — «Borrador guardado en el navegador (recomendado)», «Sobrevive refresh/cierre de la pestaña; al volver se reanuda o se descarta a mano.»

L6 (2026-12-15, registro): el commit ee50cac contiene T1 y T2 (documento y artboards); el commit excede a propósito el corte de ~400 líneas porque son solo artefactos de diseño, sin código fuente.

L7 (2026-12-15, decisión del humano, verbatim): «B · Solo stock, sin precio (recomendada)» — «T3 implementa los filtros del historial y el stock por variante. Se quita last_price del catálogo y la columna de precio del artboard 02. Si querés precio de compra, se diseña como feature aparte.» Alcance recortado de T3: se quitan `last_price` del contrato de `GET /api/suppliers/{id}/catalog` y la columna de precio de los artboards (artboard 02, con sus referencias de precio fuera de este rediseño); el precio de compra queda como feature aparte.
L8 (2026-12-15, implementación T4 · S3, S6): `#/ingresos` queda como índice filtrable —cabecera con CTA «Nuevo ingreso», filtros de proveedor, rango de fechas, estado vigente/revertido y búsqueda por nota, tabla densa de historial con detalle y contra-asiento alcanzables, paginación 10/25/50, estados de carga/error/vacío y distinción entre «sin ingresos» y «sin resultados para estos filtros»—. La carga se movió a la vista dedicada `#/ingresos/nuevo` con el formulario existente sin cambios de comportamiento y «Volver a ingresos» para regresar al índice; ambos estados de ruta conservan la audiencia de almacén/administrador. El contrato cliente ahora acepta y transporta el campo aditivo `stock` del catálogo del proveedor (obligatorio y no negativo) y `history()` envía y valida los filtros aditivos del historial con el query string exacto de `apps/api/docs/stock-entries.md`; la API no se tocó. Verificación observada: `make test-web-file FILE="src/features/stock/stockEntryModel.test.ts src/features/stock/stockEntryAPI.test.ts"` (399 passed), `make test-web-file FILE="src/navigation.test.ts src/app/routes.test.ts src/appSurface.test.tsx src/features/stock/StockEntry.test.tsx src/features/stock/StockEntryCreate.test.tsx"` (197 passed), `make test-web-file FILE="src/App.test.tsx src/app/screens.test.tsx src/app/navigationInert.test.tsx"` (204 passed), `npm --prefix apps/web test` (136 files passed / 1 skipped; 5925 tests passed / 1 skipped), `npm --prefix apps/web run lint` (exit 0; 13 pre-existing warnings in other files), `npm --prefix apps/web run typecheck` (exit 0), `npm --prefix apps/web run build` (exit 0), `node --test apps/web/e2e/*.test.mjs` (906 passed). Los e2e de `apps/web/e2e/entries/` se adaptaron al nuevo flujo y al contrato de tabla; no se ejecutaron con Playwright localmente. La línea de T4 conserva `—` porque el commit lo hace el padre.
