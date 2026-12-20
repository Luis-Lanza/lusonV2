# Rediseño de Rendiciones de sucursal (bandeja, detalle y selectores de período)

Estado: implementación y verificación completas (T1–T9); publicación pendiente de decisión del humano. Alcance limitado a las pantallas de sucursal. El rediseño de rendiciones del almacén (`#/rendiciones`) no se toca.

## Specs

S1. Sólo pantallas de sucursal: `#/rendicion`, y las pantallas de sucursal que el rediseño alcance (`#/caja`, `#/metricas` en su selector de período); el rediseño de rendiciones del almacén (`#/rendiciones`, `SettlementsScreen` → `ClosingWorkspace`) queda intacto. Pedido del humano, verbatim: «solo de las sucursales, en almacen ya esta rediseniado».

S2. Todas las pantallas de rendiciones de la sucursal se rediseñan con la skill `/skill:design-taste-frontend`; los artboards viven bajo `design/rendiciones-sucursal/`. Pedido del humano, verbatim: «quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a "rendiciones" en sucursal».

S3. La interfaz debe estar optimizada para 50–100+ rendiciones (filas densas, búsqueda, filtros, paginado y teclado donde aplique). Pedido del humano, verbatim: «en "rendiciones" va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso».

S4. Evaluar qué pantallas pueden convertirse en modal o drawer y qué mejoras de UX/UI aplican; el resultado concreto son el selector de período en modal con búsqueda (S5), los rechazos en `ConfirmModal` y la corrección de movimientos de caja en `Drawer` (T7). Pedido del humano, verbatim: «Tambien valorar si hay pantallas que pueden convertirse en modal, algo que se pueda mejorar para tener UX UI».

S5. Alcance elegido por el humano (L2), verbatim: «Bandeja de sucursal + detalle (incluye API): Nueva lista densa de rendiciones de la sucursal (búsqueda, filtros por estado, paginado 25/50/100) con endpoint backend de historial de sucursal, más el rediseño de #/rendicion como detalle y el selector de período en modal con búsqueda.» Esto es: bandeja de rendiciones de la sucursal con búsqueda, filtros de estado y páginas 25/50/100 respaldada por un endpoint nuevo de historial de sucursal; `#/rendicion` rediseñada como detalle; y el selector de período de `#/caja` y `#/metricas` reemplazado por un modal con búsqueda.

S6. Los contratos del servidor para decidir una rendición quedan como están (aceptar, rechazar con motivo obligatorio, decisión de corrección, estado congelado de sucursal) y ninguna cifra de dinero ni kilogramo se agrega a otra rendición; la bandeja del almacén y `GET /api/closings/board` no cambian.

S7. La verificación cubre: rendiciones de sucursal paginadas y filtradas en el servidor contra el servidor real, ausencia de regresiones en las decisiones de aceptar/rechazar/corrección, y el diseño angosto a 390 px.

## Tasks

- T1 | S1–S7 | route: writer | branch + this feature document | commit: docs(odd)
- T2 | S2, S4 | route: writer (design) | sync of `design/system.md` + artboards in `design/rendiciones-sucursal/` + canvas | commit: docs(design) — done (2c24323, 1d21fb4)
- T3 | S5 | route: writer | API: paged branch rendiciones history endpoint + tests | commit: feat(closings) — done (5d1eaf6)
- T4 | S3, S5 | route: writer | branch rendiciones tray (dense table, search, status filters, pager 25/50/100) | commit: feat(web) — done (e551ff2)
- T5 | S2, S6 | route: writer | `#/rendicion` detail redesign with decision aside | commit: feat(web) — done (f459fcd)
- T6 | S4, S5 | route: writer | searchable period picker modal for `#/caja` and `#/metricas` | commit: feat(web) — done (f7e7c3c)
- T7 | S4 | route: writer | rejection of proposal and of correction in `ConfirmModal`; cash movement correction in `Drawer` | commit: feat(web) — done (d872f22)
- T8 | S2, S7 | route: writer | 390 px layout and accessibility | commit: feat(web) — done (7ae4999)
- T9 | S7 | route: verifier | e2e verification and ODD close | commit: docs(odd) — done (83de02e e2e, e587bac correcciones)

## Log

L1 (pedido del humano, verbatim):

«si te pones al dia con los redisenios de UI, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a "rendiciones" en sucursal. Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se pueda mejorar para tener UX UI, ten en cuenta que en "rendiciones" va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso. Entonces exploremos y veamos como esta organizado "rendiciones" en el sucursal primero

solo de las sucursales, en almacen ya esta rediseniado»

L2 (decisión de alcance del humano, 2026-12-19, verbatim): «Bandeja de sucursal + detalle (incluye API): Nueva lista densa de rendiciones de la sucursal (búsqueda, filtros por estado, paginado 25/50/100) con endpoint backend de historial de sucursal, más el rediseño de #/rendicion como detalle y el selector de período en modal con búsqueda.»

L3 (exploración registrada):

- Rutas: `#/rendiciones` es sólo del almacén (`ClosingWorkspace`, `apps/web/src/features/closing/ui.tsx`, ~2277 líneas), `apps/web/src/app/routes.ts:180-185`, `apps/web/src/app/screens.tsx:129-132`; ya rediseñada en `design/rendiciones-almacen/` (tablero `03-bandeja-de-rendiciones.html` implementado). `#/rendicion` es sólo de sucursal (`SettlementDecisionScreen` → `ClosingDecision`, `apps/web/src/features/closing/ClosingDecision.tsx`, 830 líneas), `apps/web/src/app/routes.ts:186-190`, `apps/web/src/app/screens.tsx:134-137`. `#/caja` (`routes.ts:231`, `screens.tsx:169`, `apps/web/src/features/closing/Cash.tsx`) y `#/metricas` (`routes.ts:238`, `screens.tsx:173`, `apps/web/src/features/closing/Metrics.tsx`) también son de sucursal.
- Sin bandeja ni historial de rendiciones en sucursal: `ClosingDecision` llama `api.history(request.branch, 1, 25)` y elige la fila viva o si no la más nueva (`ClosingDecision.tsx:138-143`); no hay lista de rendiciones de la sucursal en la UI. El cliente expone `history(branch, page, pageSize)` (`apps/web/src/features/closing/api.ts:1446-1452`, `closingHistoryPath` en `api.ts:1272`) y `board(page, pageSize, status?)` sólo para almacén (`api.ts:1455-1464`, `closingBoardPath` en `api.ts:1286`); las rutas Go (`apps/api/internal/httpapi/closings.go:203-231`) registran colección (`closingsCollectionPath`), `closingsBoardPath` y detalle, pero ningún endpoint de historial filtrado por estado y paginado propio de la sucursal.
- Selectores de período sin búsqueda: `<select id="cash-period">` sobre las ventanas publicadas (`Cash.tsx:464-478`) y `<select id="metrics-period">` sobre los períodos publicados (`Metrics.tsx:408-419`). En caja, el libro trunca a los 500 movimientos más nuevos con aviso visible (`Cash.tsx:612-615`).
- Corrección y rechazo en línea: la corrección de un movimiento de caja se hace en el rail con un formulario en línea (`Cash.tsx:632-659`); el rechazo de la propuesta (`ClosingDecision.tsx:789-800`) y el de una corrección (`ClosingDecision.tsx:456-467`) se despliegan en línea con su motivo.
- Primitivas compartidas de superposición: `Drawer` (`apps/web/src/shared/ui/Drawer.tsx:30`), `ConfirmModal` (`apps/web/src/shared/ui/ConfirmModal.tsx:21`), `Pager` (`apps/web/src/shared/ui/Pager.tsx:8`), `useDialogFocus` (`apps/web/src/shared/ui/useDialogFocus.ts:10`) y `overlay.css` (`.ui-drawer` `min(440px, 100%)` en `overlay.css:8`, `.ui-drawer-wide` en `:13`, `.ui-modal` `min(400px, 100%)` en `:29`).
- `design/system.md` desactualizado respecto de los artboards de diciembre: cabecera con sync 2026-11-23 (`design/system.md:3`), última sección de sync 2026-12-04 (`design/system.md:341`), último toque 2026-12-16 (`274c391`); sus fuentes siguen nombrando `apps/web/src/closings.css` y `apps/web/src/catalog-prices.css` (`design/system.md:14-20`) aunque el CSS vive en `apps/web/src/features/closing/closings.css` y `apps/web/src/shared/catalog-prices.css`, y no hay referencias a `features/` en el documento.

L4 (decisión de diseño del humano, 2026-12-19, verbatim): «Dirección A · Bandeja densa con detalle lateral» — artboard elegido `design/rendiciones-sucursal/01-bandeja-densa.html`; texto de la opción que eligió el humano: «Tablero 01. Bandeja densa como pantalla principal de sucursal, con la rendición seleccionada abierta en un panel lateral. La más fuerte para 50–100+ filas y decidir sin cambiar de pantalla.»

L5 (handoff de diseño): `design/rendiciones-sucursal/01-bandeja-densa.html` entregado para implementación (in_progress); la familia de superposiciones es `design/rendiciones-sucursal/04-estados-superpuestos.html` y el layout angosto `05-angosto-390.html`; `design/system.md` re-sincronizado el 2026-12-19 (64 colores, 19 tamaños tipográficos, 17 breakpoints, sección Motion) y `design/system.html` actualizado.

L6 (evidencia de commits):

- T1 → b61c08c (documento de la feature).
- T2 → 2c24323 (re-sync del sistema de diseño) y 1d21fb4 (artboards, design.json, layout.json, handoffs.json con chosen = null).
- T3 → 5d1eaf6 (`GET /api/closings/branch-history`: page_size exactamente 25/50/100, status incluido correction_pending, búsqueda literal en el servidor, status_counts, cut_at DESC + id DESC, autorización sólo de sucursal, `apps/api/docs/closings.md` actualizado; tests Go RED→GREEN, `./scripts/test-pg-fixture.sh run -- go -C apps/api test ./internal/httpapi ./internal/closings` PASS (314.837s + 72.320s), go vet y go build PASS).
- Riesgo de carga de revisión: 4 commits, ~3965 líneas autoradas hasta ahora; sólo el commit de T3 es de 1143 líneas (por encima de la porción de ~400 líneas) — se registra que la forma de entrega se decide al publicar.

L7 (evidencia de commits de implementación):

- T4 → e551ff2 (bandeja de sucursal + cliente `branch-history` + montaje en `#/rendicion`; 1 443 líneas; `App.test.tsx` adaptado).
- T5 → f459fcd (panel lateral de detalle rediseñado: saldos apilados, pestañas, decisión arriba).
- T6 → f7e7c3c (`PeriodPicker` compartido con búsqueda; `#/caja` y `#/metricas`).
- T7 → d872f22 (rechazos de propuesta y corrección en `ConfirmModal`; corrección de movimiento de caja en `Drawer`).
- T8 → 7ae4999 (390/320 px, filtros colapsables, detalle a pantalla completa, accesibilidad).
- T9 e2e → 83de02e (adaptación de los e2e de sucursal al montaje nuevo + `branch-tray.spec.ts` + period picker specs, corridos contra stack real).
- Correcciones tras verificación independiente → e587bac (B1 stream de invalidación en vivo; B2 búsqueda por número `N`/`#N` y copy honesto; overlays compartidos con `.ui-overlay-adaptive` opt-in).

L8 (veredicto de verificación independiente): S1–S7 PASS.

- Evidencia: `npx vitest run src/features/closing src/shared src/app` 1290 passed; consumidores no pedidos del overlay, 102 files / 3965 passed con 1 archivo skipped preexistente; corridas Go con fixture `closings 127.806s` + `httpapi 337.460s` ok; e2e `e2e/closings e2e/cash e2e/metrics` 52 tests, 51 passed, 1 skipped preexistente (`metrics-consolidated/opens-the-screen.spec.ts:100`); 390/320 px medidos sin desborde horizontal.
- Dos bloqueantes encontrados y corregidos antes del PASS: B1 (stream de invalidación en vivo perdido) y B2 (la búsqueda prometía lo que el servidor no hacía). Asesoramiento resuelto: reglas compartidas de overlay acotadas con opt-in.

L9 (nota de carga de revisión): 13 commits, ~8 967 líneas autoradas en la rama de la feature; la forma de entrega (un solo PR o slices encadenados) es decisión del humano al publicar; nada fue pusheado y no se creó ningún PR.

L10 (pedido del humano, verbatim):

«quiero que hagas un test con playwright, verificar que la rendicion de cuentas si muestre datos reales, tanto de dinero como de stock!»

- Prueba: commit 6d97c68 `test(web): prove branch rendicion shows real money and stock from the server`: nuevo spec `apps/web/e2e/closings/branch-real-data.spec.ts` (543 líneas) más agregados al harness (`CashDraft` con campos opcionales de borrador del fondo de compras, `countStock`, `scrapAmountCents`, `arrangeMaterialPurchase`) en `apps/web/e2e/closings/harness.ts`.
- Qué arregla por API y verifica en el navegador: cierre previo que deja closing_cash 500.00 y purchase_fund_cash 200000.00; una venta en efectivo 96000.00; movimientos de cajón aporte 137.25 y gasto 45.50 (cash_effective 91.75, expected_cash 96591.75); comisión 10.00 % (commission_amount 9600.00); efectivo contado expected−123.45 (difference −123.45, Faltante), closing_cash 91468.30; compra de una batería usada 25000.00 más 12.500 kg de chatarra a 8000.00/kg = 125000.00 pagados del fondo; fondo esperado 75000.00, contado 75250.00 (+250.00 Sobrante), fondo restante 74250.00; conteo de stock de una variante con contado expected−1 (diferencia −1 deliberada); materiales contados usados 2 vs 1 y chatarra 14.000 kg vs 12.500 kg. Verdad del servidor leída de `GET /api/closings/{id}` y `GET /api/closings/branch-history`; cada cifra de dinero y stock mostrada comparada con el valor del servidor formateado por la UI y asertada distinta de cero.
- Evidencia: `./scripts/test-e2e.sh e2e/closings/branch-real-data.spec.ts` → 5 passed (4 de setup + el spec nuevo); verificación de detección de falsos con una expectativa deliberadamente errónea `Bs 0,00` → falló con `Expected: "Bs 0,00" / Received: "Bs 96.591,75"` (luego revertida, sin fallo deliberado residual); `./scripts/test-e2e.sh e2e/closings e2e/cash e2e/metrics` → 53 total, 52 passed, 1 skip preexistente (`e2e/metrics-consolidated/opens-the-screen.spec.ts`); `cd apps/web && npm run typecheck` PASS.
- Nota de carga de revisión: 14 commits, ~9 633 líneas autoradas; la forma de entrega es decisión del humano; nada pusheado, sin PR.
