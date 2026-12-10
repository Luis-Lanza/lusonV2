# Garantías: el veredicto del Almacén no decide sobre la usada prestada

Saca del veredicto el destino de la usada prestada. La sucursal ya decide qué pasó con ella
en el desenlace, y con eso alcanza. El veredicto queda con la unidad reclamada, su destino y su
motivo. El panel de desenlace no cambia.

## Specs

S1. Pedido del humano, verbatim: "para mi ese veredicto que dicta el almacen no deberia existir, no tiene sentido decidir 2 veces...".

S2. Posición del humano, verbatim: "mira asi funciona, en el desenlace la sucursal decide que pasa con la USADA, simplemente si vuelve al stock de la sucursal o no. LISTO. no tiene porque venir almacen a decir qeu vaya a chatarra que vaya a fabrica etc." — el desenlace de la sucursal es la única declaración sobre la usada, y los tres valores actuales (`returned`, `kept_by_customer`, `lost`) ya dicen lo que hace falta: vuelve al stock de la sucursal o no vuelve.

S3. Contrato: `POST /api/warranty-cases/{id}/resolution` deja de aceptar `loan_destination` en un reclamo. Un cuerpo que todavía lo mande es `400 invalid_request` (decodificación token-exacta), nunca se ignora en silencio. `verdict`, `reported_destination` y `note` siguen como están, con las mismas puertas: en `at_warehouse` el único veredicto es `refused_at_warehouse` con motivo obligatorio, y en `at_factory` los veredictos de fábrica.

S4. Se elimina la regla de matriz que obligaba a `not_covered` a dejar la usada con el cliente: quedaba expresada sobre el campo que se retira. El veredicto de fábrica describe la unidad reclamada y no mira los préstamos, sin bloquear ni decidir por nadie.

S5. Base: sin migración nueva. La columna `warranty_cases.loan_destination` y su CHECK permanecen para las filas históricas; las nuevas quedan en `NULL`. No se reescribe ninguna fila, no se borra ningún dato y el pool de usadas no cambia de fórmula: sigue leyendo el desenlace.

S6. Desenlace intacto: el panel "Desenlace de la usada" mantiene sus tres valores y sus textos; no se agrega ningún cuarto botón ni ningún valor nuevo de fate.

S7. Pantalla del veredicto: el formulario deja de ofrecer el selector "USADA PRESTADA". Quedan el veredicto, el destino de la unidad reclamada y el motivo, con sus validaciones y el texto de que se registra una sola vez. En el detalle del caso no se muestra un destino de la usada como si fuera un dato vigente; si la lectura histórica todavía lo trae, se presenta como parte del historial y no como algo a completar.

S8. Documentación: `apps/api/docs/warranty-cases.md` deja de publicar `loan_destination` como campo del reclamo, explica que lo que pasa con la usada se lee de sus préstamos, y corrige la regla de `not_covered` que lo nombraba. Cualquier doc del frontend que describa el selector se corrige igual.

S9. Tests que atajan la regresión: Go — un reclamo con `verdict`, `reported_destination` y `note` se registra sin `loan_destination`; un cuerpo que lo mande es `400 invalid_request`; `not_covered` sin ninguna referencia al préstamo se registra; los casos de fábrica y de la puerta del Almacén que ya estaban cubiertos siguen verdes. Web — el formulario del veredicto no tiene el selector de la usada, envía exactamente veredicto, destino de la reclamada y motivo, y el panel de desenlace sigue ofreciendo sus tres botones.

S10. Consecuencias aceptadas por el humano y registradas aquí: el pool de usadas cuenta una devuelta como disponible aunque después se descarte, y ese número no se corrige solo porque no existe un acto de descarte de usadas; el control de calidad de una usada es físico, en el momento de prestarla, y no queda registrado.

## Tasks

T1. Escribir este documento.
T2. API: decodificación y servicio sin `loan_destination`, matriz de `not_covered` retirada, tests, `apps/api/docs/warranty-cases.md`. Commit `feat(warranty): the verdict states nothing about the lent battery`.
T3. Web: formulario del veredicto sin el selector, detalle que no lo presenta como dato vigente, tests unitarios y specs e2e de garantías. Commit `feat(web): the verdict asks nothing about the lent battery`.

## Log

L1. "para mi ese veredicto que dicta el almacen no deberia existir, no tiene sentido decidir 2 veces... nose dime tu"

L2. "mira asi funciona, en el desenlace la sucursal decide que pasa con la USADA, simplemente si vuelve al stock de la sucursal o no. LISTO. no tiene porque venir almacen a decir qeu vaya a chatarra que vaya a fabrica etc. NO TIENE SENTIDO, entiendes? o tienes contra argumente" — el orquestador no opuso contraargumento y registró las dos consecuencias de S10.

L3. Análisis previo aceptado: `loan_destination` es un campo del caso mientras los préstamos son filas por ordinal, así que un caso con varios préstamos no podía describirlos; el pool lee `fate` y nunca este campo; la única regla de matriz era `not_covered`; y la lista de cuatro destinos solo tiene sentido para la unidad reclamada (la prestada nunca pasa por la fábrica y, perdida, no tiene destino posible).

L4. Evidencia leída antes de especificar: `065_warranty_cases.sql:95-105` (columnas y CHECK de los destinos; el único lugar del esquema que nombra `loan_destination`), `apps/api/internal/warrantycase/store.go:615,683,919-930,947,1069` (validación, escritura, matriz de `not_covered`, y la regla de que un finding no manda destino de préstamo), `apps/api/docs/warranty-cases.md:82-84,335-385`.

L5. Decisión que este cambio NO toma: seguir distinguiendo "volvió y sirve" de "volvió y va a chatarra" en el desenlace. El humano lo rechazó: el control es físico al prestar y el descarte se hace fuera del sistema.

L6. Cortes entregados en la rama: `7ddf3a1` documento, `1d5466b` API y sus docs, `bb09054` web (formulario, vocabularios, detalle y arnés e2e). El corte supera las ~400 líneas escritas contando los tests retirados, así que la publicación se decide al abrir el PR: tres commits revisables, sin squash.

L7. Evidencia observada al cerrar el 2026-12-10: `go build ./...` y `go vet ./...` exit 0; `./scripts/test-pg-fixture.sh run -- go -C apps/api test ./internal/warrantycase ./internal/httpapi -run 'Warranty|Resolution|Verdict|Loan' -count=1` exit 0 en ambos paquetes, más las dos suites completas (`warrantycase` 21 s, `httpapi` 342 s) exit 0; spot check del orquestador `./scripts/test-pg-fixture.sh run -- go -C apps/api test ./internal/warrantycase -run 'Warranty|Resolution|Verdict' -count=1` exit 0 con teardown limpio; web `npx vitest run src/features/warranty src/domains` 898 tests verdes; `tsc -p tsconfig.json` y `tsc -p tsconfig.e2e.json` exit 0. En la instancia de desarrollo, con el binario y el bundle reconstruidos: un veredicto que todavía manda `loan_destination` responde 400 `invalid_request` y el caso queda sin veredicto ni destino, y el bundle servido no contiene el selector retirado. No ejecutados: los specs de Playwright de navegador (necesitan fixture autorizado y servidor construido).
