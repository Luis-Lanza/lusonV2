# Garantías: el desenlace del préstamo sin "la usada falló"

Elimina el desenlace `failed` del préstamo de usadas: el hecho registrado dice qué pasó con
la unidad (volvió o no), no si sirve. Una usada devuelta rota cuenta como devuelta y se
descarta como chatarra; el mostrador juzga la calidad. Migración, API, pantalla, tests y docs.

## Specs

S1. Pedido del humano, verbatim: "hay que eliminar esa opcion de la usada fallo, no lo veo necesario bajo ninguna circunstancia en la logica del negocio".

S2. Razón del humano, verbatim: "mira, esque no importa que vuelva rota al estante, porque al fin y al cabo se iran como chatarra, solo se usa si funciona para el cliente, entonces is esta rota simplemente en el desenlace se puede marcar como 'El cliente la devolvio', y ya. Entiendes?" — El desenlace nombra la posesión, nunca la calidad: una usada que vuelve se marca `returned` aunque esté rota, y su descarte es un acto posterior del negocio.

S3. Contrato: los desenlaces admitidos pasan a ser exactamente `open`, `returned`, `kept_by_customer` y `lost`. `failed` ya no se acepta en `POST /api/warranty-cases/{id}/loans/{ordinal}/fate` y el servidor lo rechaza como entrada inválida (`400 invalid_request`), nunca lo ignora en silencio. Un desenlace decidido sigue siendo final (`409 loan_fate_final`).

S4. Base: una migración nueva (siguiente número libre, después de `089`) reescribe las filas históricas con `fate = 'failed'` a `fate = 'returned'` conservando `fate_decided_at`, y después restringe el CHECK de `warranty_case_loans.fate` a la lista nueva. No se toca ninguna otra columna, ninguna otra tabla ni la guarda que fija el instante de la decisión. La migración es una transacción y su comentario declara el mapeo y por qué.

S5. Efecto en el pool de usadas: marca una usada devuelta como devuelta, así que `loans_returned` suma y `available` la cuenta. Una usada que vuelve rota entra al pool hasta que el negocio la descarte; el sistema no distingue calidad y no la juzga.

S6. Prestamos múltiples intactos: un caso sigue admitiendo varios préstamos. La guarda que asigna el ordinal no exige ningún desenlace, así que reemplazar una usada devuelta por otra sigue funcionando igual que antes.

S7. Pantalla: el panel "Desenlace de la usada" ofrece exactamente tres botones —"El cliente la devolvió", "El cliente se la quedó", "Se perdió"— y ningún cuarto. Los textos que explicaban que una usada fallada se reemplaza se reescriben sin nombrar la falla.

S8. Documentación: `apps/api/docs/warranty-cases.md` publica los cuatro valores (tres decidibles más `open`), deja de describir `failed` y de afirmar que una usada fallada se reemplaza; cualquier doc del frontend o README que nombre el desenlace se corrige igual.

S9. Tests que atajan la regresión: Go — el desenlace `failed` es rechazado y los otros tres se aceptan; la migración deja el CHECK en la lista nueva y las filas históricas convertidas. Web — la pantalla no ofrece el botón y no envía `failed`; el caso de varios préstamos sigue cubierto con `returned`. Los specs de Playwright que recorren los cuatro desenlaces pasan a recorrer tres y ninguno hace clic en un botón que ya no existe.

## Tasks

T1. Escribir este documento.
T2. Base y API: migración de reescritura y CHECK, validación de Go, tests, docs `apps/api/docs/warranty-cases.md`. Commit `feat(warranty): the loan fate states possession, not quality`.
T3. Web: panel sin el cuarto desenlace, textos, tests unitarios y specs e2e de garantías, docs del frontend. Commit `feat(web): the loan fate offers three outcomes`.

## Log

L1. "hay que eliminar esa opcion de la usada fallo, no lo veo necesario bajo ninguna circunstancia en la logica del negocio".

L2. "mira, esque no importa que vuelva rota al estante, porque al fin y al cabo se iran como chatarra, solo se usa si funciona para el cliente, entonces is esta rota simplemente en el desenlace se puede marcar como 'El cliente la devolvio', y ya. Entiendes?" — decisión aceptada: el pool cuenta unidades, no salud; el descarte es un acto posterior.

L3. Lo que el orquestador leyó antes de especificar: `065_warranty_cases.sql:165-176` (CHECK y comentario de `failed`), `065:396-414` (la guarda del ordinal no exige ningún desenlace, así que el reemplazo no se rompe), `apps/api/internal/warrantycase/warrantycase.go:331,338` (enum y lista válida), `apps/web/src/features/warranty/WarrantyCases.test.tsx:230-257` (S7 de la usada fallada), `apps/web/e2e/warranty/loan-failure-second-loan.spec.ts` y `loan-fate-by-fact.spec.ts`, `apps/api/docs/warranty-cases.md:96-112,226-238,249` (desenlaces y fórmula de `available`).

L4. Aviso al humano, aceptado por él: con este cambio una usada devuelta rota vuelve al pool como disponible hasta que se descarte, y una fila histórica `failed` pasa a `returned`. En la base de desarrollo no había ninguna fila `failed`.

L5. Cortes entregados en la rama: `c377573` documento, `5e5e25d` migración 090 + enum de Go + docs de la API, `a3978ed` pantalla + vocabulario del wire + specs e2e (incluye el renombre de `loan-failure-second-loan.spec.ts` a `loan-returned-second-loan.spec.ts`). El corte supera las ~400 líneas escritas contando los tests retirados, así que la publicación se decide al abrir el PR: tres commits revisables, sin squash.

L6. Evidencia observada al cerrar el 2026-12-10: `go build ./...` y `go vet ./...` exit 0; `./scripts/test-pg-fixture.sh run -- go -C apps/api test ./internal/warrantycase ./internal/httpapi ./migrations -run 'Warranty|Loan|Fate' -count=1` exit 0 en los tres paquetes con teardown limpio; spot check del orquestador `./scripts/test-pg-fixture.sh run -- go -C apps/api test ./migrations -run 'WarrantyLoanFate' -count=1` exit 0; web `npx vitest run src/features/warranty src/domains` 897 tests verdes en dos corridas consecutivas, con un rojo transitorio de 2 tests en la primera corrida paralela al fixture de Go que no se reprodujo ni en la segunda ni en la tercera; `tsc -p tsconfig.json` y `tsc -p tsconfig.e2e.json` exit 0. En la instancia de desarrollo, tras aplicar la migración: `schema_migrations` en 90, el CHECK lee solo los cuatro valores, `POST /api/warranty-cases/6/loans/1/fate {"fate":"failed"}` responde 400 `invalid_request` y el préstamo sigue `open`, y la pantalla ofrece exactamente tres desenlaces con el texto reescrito. No ejecutados: los specs de Playwright de navegador (necesitan fixture autorizado y servidor construido).
