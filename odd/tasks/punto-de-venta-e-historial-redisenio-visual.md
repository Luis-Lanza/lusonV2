# Rediseño de Punto de venta e Historial de ventas (sus sucursales)

Estado: direcciones de diseño en `design/punto-de-venta-e-historial/`; pendiente elegir dirección e implementar.
Alcance: las pantallas «Punto de venta» (`#/ventas`) e «Historial de ventas» (`#/ventas/historial`) de la sucursal de la sesión, con sus estados superpuestos (detalle de venta, devolución, edición de unidad, confirmación de cobro, venta emitida) y su caso angosto de 390 px.

## Specs

- S1 — Pedido original del usuario (texto exacto):

  > "bien. 
  > 
  > si te pones al dia con los redisenios de UI, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a "Puntos de venta e historial de ventas" en las sucursales. Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se pueda mejorar para tener UX UI, ten en cuenta que en "punto de venta y historial de ventas" va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso. Entonces exploremos y veamos como esta organizado "punto de venta y historial de ventas" en las sucursales primero"

- S2 — Dirección elegida por el humano para Punto de venta, verbatim: «B · Búsqueda primero» (artboard `design/punto-de-venta-e-historial/02-busqueda-primero.html`; 01 y 03 quedan alternativas).
- S3 — Decisión del humano sobre el detalle del historial, verbatim: «Sí, drawer lateral (artboard 04)» — el detalle de venta en `#/ventas/historial` pasa de fila expandible (`<tr class="sales-detail">`) a drawer lateral.
- S4 — Decisión del humano sobre la API, verbatim: «Sí, catálogo e historial» — cambio aditivo de API: `page_size=100` admitido en `GET /api/sales` y `GET /api/sales/sellable`, y el cliente web ofrece 100 en su lista de tamaños de página.

## Tasks

- T1 · S1 · autorar los artboards y design.json en design/punto-de-venta-e-historial/ + este documento · route: gentle-ai-worker · status: done · commit `5387c6b`
- T2 · S4 · API aditiva `page_size=100` en `/api/sales` y `/api/sales/sellable` + lista de tamaños del cliente web + tests + docs · route: gentle-ai-worker · status: done · commit `dc4d408`
- T3 · S2 · Punto de venta dirección B: casco «Búsqueda primero» (buscador dominante con atajo `/` y Enter agrega, alternador Batería/Otro producto, resultados compactos, filtros plegados, pager con 100) · route: gentle-ai-worker · status: done · evidencia en L6 (commits del padre pendientes)
- T4 · S2 · Punto de venta: carrito en rail acoplado, líneas compactas, bloques de unidad colapsados y edición de unidad en drawer (serie, garantía, precio vs mínimo autorizado) · route: gentle-ai-worker · Risk: none
- T5 · S2 · Punto de venta: pago (Efectivo/Transferencia/QR, Resto, suma), cliente, modal de confirmación de cobro y estado «Venta emitida» con PDF · route: gentle-ai-worker · Risk: none
- T6 · S3 · Historial de ventas: tabla densa, filtros, pager con 100 y detalle de venta en drawer lateral (líneas, unidades, pagos, total, PDF) · route: gentle-ai-worker · Risk: none
- T7 · S2, S3 · Overlays rediseñados: modal de devolución (cancelación/devolución, cantidades parciales, dinero, motivo) y drawer de unidad compartido · route: gentle-ai-worker · Risk: none
- T8 · S2, S3 · Ancho angosto 390 px y accesibilidad (44 px, foco visible, sin desbordamiento horizontal) en Punto de venta e Historial · route: gentle-ai-worker · Risk: none
- T9 · S1–S4 · Verificación completa (unitarias, e2e de sales, typecheck, lint, build, capturas 1440/390 con la app real) y cierre ODD · route: gentle-ai-worker · Risk: none

## Log

- L1 (pedido original, verbatim):
  > "bien. 
  > 
  > si te pones al dia con los redisenios de UI, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a "Puntos de venta e historial de ventas" en las sucursales. Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se pueda mejorar para tener UX UI, ten en cuenta que en "punto de venta y historial de ventas" va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso. Entonces exploremos y veamos como esta organizado "punto de venta y historial de ventas" en las sucursales primero"
- L2 (direcciones): `design/punto-de-venta-e-historial/` con `01-mostrador-denso.html`, `02-busqueda-primero.html`, `03-carrito-documento.html`, `04-historial-de-ventas.html`, `05-estados-superpuestos.html`, `06-angosto-390.html` y `design.json`; pendiente elegir dirección.
- L3 (decisiones del humano, verbatim): «B · Búsqueda primero» (dirección de Punto de venta; artboard `02-busqueda-primero.html`, con 01 y 03 como alternativas); «Sí, drawer lateral (artboard 04)» (detalle de venta en `#/ventas/historial` en drawer lateral en vez de fila expandible); «Sí, catálogo e historial» (cambio aditivo de API: `page_size=100` en `GET /api/sales` y `GET /api/sales/sellable`, y 100 en la lista de tamaños de página del cliente web).
- L4 (entrega del diseño): commit `5387c6b` con el paquete de diseño: 6 artboards + doc, 2688 líneas — por encima del corte de ~400, corte registrado aquí y forma de entrega a decidir al publicar.
- L5 (evidencia T2 observada): RED con `go -C apps/api test ./internal/sales -run '^TestValidPagePageSizes$' -count=1` (falla «page size 100 must be admitted»), `npm --prefix apps/web test -- --run src/domains/salesAPI.test.ts` (2 fallos, 255 pasan) y `./scripts/test-pg-fixture.sh run -- go -C apps/api test -p 1 -count=1 ./internal/httpapi -run '^(TestSaleListQuery|TestSaleSellableQuery|TestSaleHTTPRefusals|TestSaleHTTPHistoryPagination|TestSaleHTTPSellable)$'` (fallan page_size_100 en history, catálogo y HTTP). GREEN con los mismos comandos: `internal/sales` ok, `salesAPI.test.ts` 257/257, httpapi sales ok. Cambios mínimos: `sales.ValidPage` y `pageSizeHundred = 100` (`apps/api/internal/sales/sales.go`), `saleMaxPageSize = 100` (`apps/api/internal/httpapi/sales.go`), `salesPageSizes = [10, 25, 50, 100]` y `pageOf` hasta 100 (`apps/web/src/domains/salesAPI.ts`), docs `10/25/50/100` en ambos endpoints (`apps/api/docs/sales.md`); tests nuevos/actualizados en `apps/api/internal/sales/sales_test.go`, `apps/api/internal/httpapi/sales_test.go` y `apps/web/src/domains/salesAPI.test.ts` (100 admitido; 15, 20, 0, 101 siguen rechazados). PRESERVE diferencial en `/tmp/gpWLDeNn/galgzMq9/tmp.uYIuIk9w9m` contra `5387c6b`: idénticos stderr, exit codes y salidas para 10/25/50 y rechazos 15/20/0/101 en ambos endpoints HTTP y en el cliente web; solo difiere la admisión nueva de 100. Verificación: `make test-pg-pkg PKG=./internal/sales` ok (28.350s), `make test-pg-pkg PKG=./internal/httpapi` ok (345.703s), `npm --prefix apps/web test -- --run src/domains/salesAPI.test.ts` 257/257, `npm --prefix apps/web run typecheck` ok, `npm --prefix apps/web run lint` exit 0 con 43 warnings preexistentes sin errores.

- L6 (evidencia T3 observada): RED con `npm --prefix apps/web test -- --run src/features/pos/PointOfSale.test.tsx` (7 fallan, 28 pasan: shell nuevo, `Tipo de producto` como alternador y atajos `/` y Enter); GREEN con el mismo comando: 35/35. PRESERVE diferencial en `/tmp/pos-diff-base.dLFPTi` y `/tmp/pos-diff-changed.BAZHyO` contra `dc4d408` con sonda común sobre búsqueda, filtros Marca/Capacidad/Polaridad, tamaños 10/25/50/100, página siguiente, agregar y bloqueada: idéntico `PROBE`, stderr vacío en ambos y exit 0 en ambos. Validación: `node --test apps/web/e2e/*.test.mjs` (906 pasan, 0 fallan), `npm --prefix apps/web run typecheck` (exit 0), `npm --prefix apps/web run lint` (exit 0, 43 warnings preexistentes sin errores). Cambios mínimos: `apps/web/src/features/pos/PointOfSale.tsx`, `apps/web/src/shared/point-of-sale.css`, `apps/web/src/features/pos/PointOfSale.test.tsx`; selectores de `apps/web/e2e/sales/harness.ts` y `apps/web/e2e/sales/point-of-sale.spec.ts` preservados sin cambios (heading Baterías/Productos, `[data-variant-id]`, `Baterías por página`, `Buscar batería`, `Tipo de producto`).
