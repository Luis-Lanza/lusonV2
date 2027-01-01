# Fondo de compras: registrar movimientos (aporte y corrección)

La sucursal registra **aportes** y **correcciones** en el libro de su fondo de compras desde la pantalla de Compras, con las reglas que la base ya admite (migración 054), y el **Fondo esperado** de la rendición los incluye.

## Specs

S1. La sucursal puede registrar en el libro de su propio fondo de compras (`purchase_fund_ledger` / `branch_fund_movements`) un **aporte** (dinero que entra) y **correcciones** de movimientos existentes del fondo, desde la pantalla de Compras. Solo la sucursal los escribe: la sucursal sale siempre de la sesión (nunca de un `branch_location_id` del cliente); el Almacén y cualquier otra cuenta no escriben (403 `forbidden`). (L1 «quiero poder algo similar a registrar movimientos. que tiene la caja operativa!»; L2 «Solo la sucursal», «Dentro de Compras»)

S2. No hay salida manual de dinero por esta vía: no se ofrece gasto, recaudación ni devolución. La plata sigue saliendo del fondo solo por una compra o por la devolución que escribe el cierre de una rendición; la base sigue rechazando la `devolucion` de la sucursal (LF001 «Only the closing of a settlement takes money out of the fund»).

S3. `POST /api/closings/fund-movements`: body JSON con exactamente `{"kind":"aporte","amount":"<decimal canónico>","description":"<texto>"}`. `kind` acepta solo `aporte`; cualquier otro valor → 400 `invalid_request`. `amount` es decimal canónico con hasta 2 decimales y > 0; `description` no vacía (no solo espacios) de hasta 500 caracteres. Responde **201** con el movimiento creado (id, momento, kind, amount, description, autor). Mismo guard de origen + CSRF que las otras mutaciones del mismo prefijo; errores `{"error":"code"}`: 400 `invalid_request`, 403 `forbidden` (no es cuenta de sucursal), 409 `branch_frozen` (sucursal congelada por rendición viva, LC001), 503 `service_unavailable` (error inesperado). Nunca escribe fuera de la sucursal de la sesión y no toca `branch_cash_movements`.

S4. `POST /api/closings/fund-corrections`: body JSON con exactamente `{"corrects_id":<id entero>,"amount":"<decimal canónico>","description":"<texto>"}`. Escribe una fila `correccion` que responde al movimiento original del mismo libro y misma sucursal, con efecto contrario al original; la suma de las correcciones existentes más la nueva no puede superar `abs(amount)` del movimiento original (LF002 «A correction never exceeds the movement it corrects»); no se corrige una `correccion` (LF001 «A correction is not corrected»); motivo obligatorio (≤ 500). Responde **201** con la corrección creada. Errores: 400 `invalid_request` (body inválido); 400 `correction_target_invalid` (no existe, de otra sucursal, es una corrección o no es corregible); 409 `correction_exceeds` (pasa el tope); 409 `branch_frozen`; 403 `forbidden`; 503 `service_unavailable`.

S5. `GET /api/closings/fund-ledger?from=<RFC3339>&to=<RFC3339>`: devuelve el libro del fondo de la sucursal de la sesión en ese rango y el saldo actual del libro: `{since, until, balance, truncated, movements[]}`. Cada movimiento: id, momento, kind, effect (firmado: aporte/reposición suman, compra/devolución restan, la corrección invierte el efecto de la fila que responde — `branch_fund_effective`), amount, description, autor, y `corrects_id` cuando es corrección. Se devuelven como máximo 500 filas en el rango (las más recientes o el mismo criterio que `/api/closings/cash-ledger`) con `truncated`; `balance` es siempre la suma firmada de **todo** el libro. Mismas reglas de query que cash-ledger: claves desconocidas, duplicadas o vacías → 400 `invalid_request`; sesión de sucursal, Almacén → 403 `forbidden`.

S6. Pantalla de Compras (`#/compras`): muestra el **fondo de compras disponible** (saldo del libro) y la lista de movimientos del fondo en una pestaña **Fondo** junto a *Baterías usadas*, *Chatarra* y *Documentos*: momento, tipo, motivo/descripción, autor, monto con signo (verde/rojo) y acción *Corregir*. En la fila de acciones, el botón **Registrar movimiento** junto a Registrar compra; abre el diálogo **Registrar movimiento** que ofrece **Aporte** con los campos *Monto en bolivianos* y *Motivo*, con las mismas validaciones y el mismo formato que Caja operativa (hasta 2 decimales, > 0, motivo obligatorio); la hora y el autor los pone el sistema; mensaje de éxito en el mismo tono que el de la caja («… registrado en el libro del fondo de compras.»).

S7. Cada movimiento corregible (no una corrección) tiene la acción **Corregir** que abre el diálogo *Corregir el movimiento #N* con «Quedan X de Y por corregir», *Monto de la corrección* y *Motivo de la corrección*, igual que Caja operativa. Mientras la sucursal está congelada por una rendición viva, la pantalla muestra el aviso de congelada y no permite registrar ni corregir (409 `branch_frozen`).

S8. El saldo del fondo nunca queda negativo: si un movimiento dejaría el fondo por debajo de cero, la base lo rechaza (LF003 «The purchase fund never goes negative: <balance> in it, <amount> requested») y el servidor responde 409 `fund_insufficient` con `{balance, requested}` sin escribir nada. La pantalla muestra el rechazo con los dos números, en el mismo patrón que `drawer_insufficient`.

S9. Rendición: el **Fondo esperado** del período incluye los aportes y correcciones cargados por la sucursal. Esperado = saldo heredado (el fondo que dejó el último cierre, `purchase_fund_opening`) − compras en efectivo del período + aportes y correcciones del período; la misma cifra es el saldo heredado más la suma firmada de los movimientos del libro del fondo del período que no pertenecen a un cierre. Las actas cerradas no se recalculan; la diferencia (contado − esperado) sigue sin bloquear; al cerrar se reconcilia el libro contra el monto declarado por el Almacén como hoy (reposición/devolución por la diferencia). (L2 «Sí, incluirlos»)

S10. Contratos existentes intactos: `/api/ledger` sigue publicando el libro del fondo y los nuevos aportes/correcciones aparecen como entradas `fund`; `/api/metrics` publica el saldo real del fondo; nada de esto cruza con la caja operativa; compras (registrar/anular), cierre y caja operativa mantienen su comportamiento y sus pruebas.

S11. Documentación actualizada: `apps/api/docs/purchases.md` y `apps/api/docs/closings.md` describen los endpoints nuevos, la pestaña/acciones de Compras y la nueva fórmula del Fondo esperado. La doc no puede contradecir el comportamiento.

## Tasks

- T1 — S1–S5, S8–S11 — ruta: `apps/api` (store + HTTP + derivación del esperado + tests de paquete/DB + docs) — commit `feat(purchases): record purchase fund movements` — Risk: item 3 (la derivación del Fondo esperado la consumen también las rendiciones y actas existentes).
- T2 — S6–S8 (UI) — ruta: `apps/web` (`Purchases.tsx`, `purchasesAPI.ts`, tests) — commit `feat(web): register purchase fund movements in Compras` — Risk: none.

## Log

L1 (usuario): «quiero poder algo similar a registrar movimientos. que tiene la caja operativa!» — después de revisar el estado de compras y las formas actuales de dar dinero al fondo de compras (solo reposición en el cierre y corrección por anulación de compra).

L2 (usuario, decisiones): qué movimientos: «que me  recomiendas y poque analizando» (delega la decisión en la recomendación del orquestador: aporte + corrección); quién registra: «Solo la sucursal»; dónde: «Dentro de Compras»; Fondo esperado de la rendición: «Sí, incluirlos».

Decisión L2 (orquestador, recomendación): se implementa **aporte + corrección** (lo que la base ya admite y el mismo modelo de Caja operativa) y no se agrega salida manual (la devolución sigue reservada al cierre, LF001).

L3 (usuario): «quiero hacer antes un disenio en base a lo que ya tenemos» — diseño antes de implementar. Direcciones en `design/fondo-compras-movimientos/`: `01-pestana-fondo.html` (pestaña Fondo en Compras), `02-riel-del-fondo.html` (riel derecho del fondo, estilo Caja operativa), `03-banda-y-libro.html` (banda del fondo + libro a todo el ancho). Sobre `design/system.md`, `design/purchases/02-received-first.html` y `design/caja-operativa/01-libro-y-ticket.html`, con `feature` apuntando a este documento. Sin elección todavía.

L4 (usuario, handoff): elige e implementa el artboard `design/fondo-compras-movimientos/01-pestana-fondo.html` («Pestaña Fondo»); los otros dos quedan como alternativas. El handoff del canvas reporta `in_progress`; T2 (web) implementa esa dirección en `apps/web` con el artboard como especificación visual (tokens de `design/system.md`).

L5 (evidencia T1–T2):
- T1 commit `4b6339d` (`feat(purchases): record purchase fund movements`, `apps/api`): `POST /api/closings/fund-movements` (solo aporte), `POST /api/closings/fund-corrections`, `GET /api/closings/fund-ledger`; derivación del Fondo esperado con migración `100_fund_expected_boundary_and_freeze.sql` (primer período incluye movimientos del fondo, borde del backfill 048, columna congelada `branch_closings.purchase_fund_expected` para actas cerradas/rechazadas) y docs.
- Verificación independiente (Risk item 3): primera pasada → 3 defectos S9 (primer período sin movimientos del fondo; backfill 048 contado doble; acta cerrada recalculada) corregidos por el mismo escritor con tests de regresión; re-verificación → S1–S11 pass, migración 100 probada en base nueva y en actualización 099→100.
- Spot checks del orquestador: `go test ./internal/closings -run "TestFund|TestPurchaseFundExpected"` → ok 3.850s; regresiones S9 → ok 3.489s.
- T2 commit `4ef45ac` (`feat(web): register purchase fund movements in Compras`, `apps/web`): pestaña Fondo, banda y libro, diálogo Registrar movimiento (Aporte), corregir, errores; `npm test -- Purchases.test.tsx purchasesAPI.test.ts` → 194 tests, exit 0.
- Diseño: `design/fondo-compras-movimientos/` (3 direcciones, elegida `01-pestana-fondo.html` implementada).
- Corte de revisión: 4.309 líneas autoradas en 2 commits (web 1.513 en un commit; API ~2.796): por encima del corte de ~400 líneas — borde registrado; forma de entrega a decidir al publicar.
