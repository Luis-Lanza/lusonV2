# Administración: crear sucursales sin cargar fondos

Elimina la carga de fondos del ámbito del administrador (los dos montos de "Crear
sucursal" y el botón "Cargar fondos"). La sucursal nace en 0,00 y su dinero entra
desde su propia caja y desde sus cierres. Contrato HTTP, pantalla, tests y docs.

## Specs

S1. Pedido del humano, verbatim: "quiero analizar aqui el tema de administracion, Al crear sucursales se deben cargar fondos esta claro, eliminemos eso, creo que no es necesario porque luego se puede en cada sucursal en caja colocar un monto de dinero para la sucursal. Entonces, esto de cargar fondos puede generar alguna equivocacion de parte del admin que no se audita realmente, entonecs mejor elimienemos directamente".

S2. Mecanismo elegido por el humano, verbatim: "en la caja de una sucursal hay una opcion en registrar movimiento que se llama aporte. cachas?" — la caja operativa se carga con el movimiento `aporte` que registra la propia sucursal. El fondo de compras no cambia de contrato: se alimenta con el `reposicion` que escribe un cierre de caja y con el `devolucion`/`correccion` ya existentes.

S3. `POST /api/admin/branches` acepta exactamente `{"name":"..."}`. Decodificación token-exacta: un cuerpo que todavía mande `opening_cash`, `purchase_fund`, un número donde va el nombre, una clave desconocida, una clave duplicada o entrada extra es `400 invalid_request`; nunca se ignora en silencio.

S4. La creación sigue llamando a la función SQL `create_branch_funded(name, '0.00', '0.00', 1)` — sin migración nueva — de modo que la sucursal nace con caja 0,00 y fondo 0,00 y **no se escribe ningún movimiento de ledger**. La función, el lock de inicialización, los balances en cero, el estado de realtime y la atribución histórica no cambian.

S5. `POST /api/admin/branches/{id}/funds` deja de servirse: la ruta responde la respuesta de camino desconocido de la casa (`404 not_found`, JSON `{"error":"not_found"}`). El endpoint de lectura de sucursales y el resto de la administración no cambian.

S6. Pantalla Administración → pestaña Sucursales: "Crear sucursal" pide solo el nombre. Desaparecen los campos "Fondo de caja operativa" y "Fondo de compras", sus validaciones de monto y el texto que los explicaba. Desaparece el botón "Cargar fondos" de cada tarjeta de sucursal y su diálogo. Los dos importes de cada sucursal **siguen visibles, solo lectura**, con los saldos reales (caja operativa y fondo de compras), y "Configurar comisión" y "Eliminar sucursal" no cambian.

S7. Copia de la pantalla: el bloque de creación explica que la sucursal empieza con stock y saldos en cero, y que el dinero entra desde la caja de la sucursal (movimiento `aporte`) y desde sus cierres. Sin mencionar montos de creación ni "aportes del almacén".

S8. Historia y base intactas: no se borra ni reescribe ninguna fila de `branch_cash_ledger`, `purchase_fund_ledger`, `branch_fund_movements` ni `locations`; no se agrega migración; las funciones SQL `create_branch_funded` y `load_branch_funds` permanecen. Las sucursales existentes conservan sus saldos y sus movimientos.

S9. Documentación actualizada al contrato nuevo: `apps/api/docs/administration.md` y `apps/api/docs/dynamic-branches.md` dejan de describir la carga por administración como superficie servida y describen la creación solo-nombre, la caja de la sucursal como origen del dinero y el cierre como origen del fondo de compras; `README.md` y cualquier doc del frontend que mencione la acción se corrigen igual.

S10. Tests que atajan la regresión: Go — creación con solo `name` devuelve 201 Created (the served contract every existing test asserts) y la sucursal nace en 0,00/0,00 sin filas nuevas de ledger; un cuerpo con `opening_cash` o `purchase_fund` devuelve `400 invalid_request`; `POST /api/admin/branches/{id}/funds` devuelve `404 not_found`; el 409 `branch_frozen` de la carga desapareció con la carga: una sucursal recién creada no tiene rendición viva y la guarda de congelamiento solo aplica a actos sobre sucursales existentes, así que esa cobertura se fue con la superficie retirada, sin debilitar ninguna aserción ajena. Web — la pantalla no ofrece "Cargar fondos", no pide montos al crear y muestra los saldos de solo lectura.

## Tasks

T1. Escribir este documento. (hecho por el orquestador al crearlo) — hecho
T2. API Go: cuerpo solo-nombre, llamada con 0,00/0,00, retiro de la ruta `/funds`, tests de `apps/api/internal/httpapi` y docs `apps/api/docs/administration.md`, `apps/api/docs/dynamic-branches.md`. Commit `feat(api): create branches without admin fund loading`. — hecho
T3. Web: pantalla Administración sin campos ni botón, saldos de solo lectura, copia nueva, tests unitarios y e2e, docs del frontend y `README.md`. Commit `feat(web): branches are created without fund loading`. — hecho

## Log

L1. "quiero analizar aqui el tema de administracion, Al crear sucursales se deben cargar fondos esta claro, eliminemos eso, creo que no es necesario porque luego se puede en cada sucursal en caja colocar un monto de dinero para la sucursal. Entonces, esto de cargar fondos puede generar alguna equivocacion de parte del admin que no se audita realmente, entonecs mejor elimienemos directamente" (adjunta captura de Administración → Sucursales).

L2. "en la caja de una sucursal hay una opcion en registrar movimiento que se llama aporte. cachas?" — mecanismo aceptado para la caja operativa; el fondo de compras queda con su contrato actual (`reposicion` al contar el sobre en un cierre).

L3. Evidencia leída por el orquestador antes de especificar: `apps/api/docs/administration.md:47,57,59` (carga auditada como dos filas `aporte` firmadas por la cuenta 1; `create_branch_funded`; `load_branch_funds`), `apps/api/docs/dynamic-branches.md:17`, `apps/api/docs/closings.md:386-448` (el fondo de compras y sus clases `aporte`/`compra`/`reposicion`/`devolucion`/`correccion`), `apps/api/docs/closings.md:689-760` (el `aporte` de caja que registra la sucursal), migraciones `049`, `054`.

L4. Decisión de arnés: los cuatro e2e de otros verticales (warranty, closings, purchases, ledger) sembraban el fondo por la ruta retirada y no tienen acceso a la base. Se resolvió con un fixture de suite (`apps/web/e2e/fixtures/branch-funds.ts`) que corre `docker exec … psql … SELECT load_branch_funds(...)` en el contenedor del propio run, con `LUSON_E2E_PG_CONTAINER/USER/DATABASE` exportadas solo en el bloque del suite de `scripts/test-e2e.sh`. Nunca se reabre la ruta pública ni se importa desde `apps/web/src`. La consecuencia operativa queda declarada: el fondo de compras de una sucursal nueva solo crece por el `reposicion` de un cierre que cuenta el sobre.

L5. Evidencia observada al cerrar el 2026-12-10: `go build ./...` y `go vet ./...` exit 0; `./scripts/test-pg-fixture.sh run -- go -C apps/api test ./internal/httpapi ./internal/auth -run 'Branch|Administration' -count=1` exit 0 (`ok …/httpapi`, `ok …/auth`); spot check del orquestador `./scripts/test-pg-fixture.sh run -- go -C apps/api test ./internal/httpapi -run 'TestT5Branch' -count=1` exit 0 con teardown limpio; web `npx vitest run src/features/admin src/useInventory.test.ts src/useInventory.private.test.tsx` 78 tests verdes; `tsc -p tsconfig.json` y `tsc -p tsconfig.e2e.json` exit 0; `npm run test:r05` 906 tests verdes incluidos los 5 del fixture nuevo; `grep -rn "admin/branches/.*funds" apps/web/e2e` y `grep -rn "branches/.*funds" apps/web/src` vacíos. No ejecutados: los specs de Playwright de navegador (necesitan fixture autorizado y servidor construido). Hallazgo registrado sin cambio: `auth.ErrBranchFrozen` y su mapeo 409 quedan exportados y compartidos aunque la administración ya no los produzca; se conservan a propósito.

L6. Cortes de entrega en la rama: `14184e7` documento, `e4d8b40` API y sus docs, `f0b3f75` pantalla y sus e2e de administración, `40beed9` fixture e2e y arnés de los otros verticales. El corte supera las ~400 líneas escritas (1540 en total contando borrados de tests retirados), así que la publicación se decide al abrir el PR: una rama con cuatro commits revisables, no un squash.

L7. Límites conocidos al cerrar: los specs de Playwright de navegador no se ejecutaron (requieren fixture autorizado y servidor construido); el fixture e2e depende de la firma de `load_branch_funds` y de SQLSTATE `LC001`; y una corrida contra un servidor externo debe declarar `LUSON_E2E_PG_CONTAINER`, `LUSON_E2E_PG_USER` y `LUSON_E2E_PG_DATABASE` o los arneses que siembran fondos fallan a propósito.
