# Garantías: el préstamo de la usada es opcional

Feature: `feat/optional-warranty-loan` · Base: `3001744` (master) · Risk: item 3 (el cuerpo de la entrega pasa de `loan_fate` obligatorio a condicional, y el código de salida y de entrega lo comparten los casos con préstamo que el pedido no pidió cambiar)

El préstamo de una usada al cliente deja de ser obligatorio: un reclamo viaja sin él. El préstamo, su comprobante y el stock de usadas quedan igual cuando la sucursal sí presta. Es la reapertura de L36/L58 de `battery-warranty.md`, ahora decidida por el humano.

## Specs

S1. Pedido del humano, verbatim: "lo siguiente que quiero hacer es que en el modulo de garantias, no es 100% obligatorio prestar una bateria al cliente cuando reclama su garantia esto debe ser OPCIONAL". El préstamo de una usada en un caso `warranty_claim` es opcional: la sucursal lo registra si decide prestarlo, en cualquier momento del caso, y ningún acto del caso lo exige. Un hallazgo en góndola sigue sin préstamo posible, como hoy. No se agrega ningún motivo declarado de "no se prestó": el humano no lo pidió.

S2. Salida de la sucursal: `POST /api/warranty-cases/{id}/advance` a `in_transit` se admite en un reclamo sin ningún préstamo registrado. La negativa `409 loan_required` deja de existir: se retiran la garita del dominio (`ErrLoanRequired` y su cuenta de préstamos), su fila en el mapa de errores HTTP, su fila en la tabla de errores del doc de la API y su frase en el mapa cerrado de la web. Lo demás del tramo queda igual: el orden del viaje, el número de expediente de fábrica, quién registra cada tramo y que un rechazo no escribe nada. Check: un reclamo sin préstamo pasa a `in_transit` y la respuesta trae `loans: []`; el caso que sí prestó se comporta exactamente como antes.

S3. Entrega del canje (`POST /api/warranty-cases/{id}/delivery`): `loan_fate` se declara exactamente cuando el caso tiene al menos un préstamo en `open`.
   - Con un préstamo en `open`: `loan_fate` es `returned` o `kept_by_customer` y liquida todos los préstamos abiertos, como hoy.
   - Sin ningún préstamo en `open` (nunca prestó, o todos sus préstamos ya están decididos): el cuerpo no declara `loan_fate`. Un cuerpo que lo declara ahí es `400 invalid_request` (token-exacto, nunca ignorado en silencio) y no escribe nada.
   - Con un préstamo en `open` y sin `loan_fate` (ausente o texto vacío): `400 loan_fate_required`, y no escribe nada. Un `loan_fate` declarado con un valor fuera de `returned` y `kept_by_customer` sigue siendo `400 invalid_request`, como hoy.
   - El resto de la entrega queda igual: sólo la sucursal, el caso tiene que estar `resolved`, una unidad de destino `stock` sigue siendo `409 unit_belongs_to_stock`, y la entrega no escribe stock ni caja.

S4. Pantallas de la sucursal: la salida de la sucursal no se bloquea ni avisa por falta de préstamo — desaparecen el botón deshabilitado y la frase «La usada del cliente todavía no está registrada...» — y el formulario de entrega se ofrece cuando el caso está resuelto y la unidad no es de stock; el desplegable del desenlace se muestra y se exige sólo cuando el caso tiene un préstamo en `open`, y el cuerpo que se manda lleva `loan_fate` sólo entonces. El comprobante se sigue ofreciendo sólo cuando hay préstamo. El paso del préstamo en el diálogo de canje queda como está, con su «Dejarlo para después».

S5. Lo que no cambia: registrar un préstamo (modelo de la lista cerrada, stock en el origen, cantidad, origen), el comprobante en PDF y su `409 no_loan`, la negativa `409 loan_fate_open` (`LW036`) de la liberación, los desenlaces del préstamo y sus actos, el stock de usadas derivado y la hoja de conteo. No hay migración nueva ni cambio en la base: ninguna restricción, trigger ni vista exige hoy un préstamo para salir de la sucursal.

S6. Documentación: `apps/api/docs/warranty-cases.md` deja de publicar `loan_required`, explica que el préstamo es opcional y que, prestado, queda en el historial del caso, describe la condición de `loan_fate` en la entrega con `400 invalid_request` y `400 loan_fate_required`, y agrega la fila `400 loan_fate_required` a su tabla de errores. `odd/tasks/battery-warranty.md` registra el cambio de requisito en su Log y corrige el texto de S4 y lo que S32 y S35 dicen de la garita y de la entrega, para que no siga afirmando que el préstamo es obligatorio.

S7. Pruebas que atajan la regresión. Go: un reclamo sin préstamo pasa a `in_transit` (la prueba de la garita se da vuelta) y el préstamo lo sigue haciendo como antes; la entrega sin préstamo cierra el caso; la entrega con préstamo abierto sin `loan_fate` es `400 loan_fate_required` y con `loan_fate` declarado sin préstamo abierto es `400 invalid_request`, ninguna escribe; el préstamo decidido antes de la entrega no pide `loan_fate`; el comprobante sin préstamo sigue `409 no_loan`; la liberación con préstamo abierto sigue `409 loan_fate_open`. Web: un reclamo sin préstamo ofrece la salida y la manda; una entrega resuelta sin préstamo se ofrece sin desplegable de desenlace y manda el cuerpo sin `loan_fate`; con préstamo abierto el desplegable se exige y se manda. E2E de garantías: el spec de la salida sin préstamo se da vuelta (la salida se ofrece y el caso llega al Almacén) y se agrega la entrega de un reclamo sin préstamo.

## Tasks

T1. API: retirar la garita de `Advance` y `ErrLoanRequired` (S2), la entrega condicional (S3), tests Go y `apps/api/docs/warranty-cases.md` (S6, S7-Go). Commit `feat(warranty): the used-battery loan is optional`.
T2. Web: salida sin garita, entrega con desenlace condicional, mapa de errores sin `loan_required`, tests unitarios y specs e2e de garantías (S4, S7-Web). Commit `feat(web): a claim travels and is delivered without a loan`.
T3. Corregir el texto de `odd/tasks/battery-warranty.md` (S4, S32, S35) y registrar el cambio de requisito en su Log (S6).

## Log

L1. "bien pa explora y ponte al dia con el proyecto, porque lo siguiente que quiero hacer es que en el modulo de garantias, no es 100% obligatorio prestar una bateria al cliente cuando reclama su garantia esto debe ser OPCIONAL, revisa y dime si entiendes lo que estoy hablando, aun no toques codigo. no uses terminos muy tecnicos"

L2. "esta perfecto!" — aprobación de la lectura y del alcance: el préstamo sigue existiendo cuando la sucursal lo decide, en cualquier momento del caso; el comprobante y el stock de usadas quedan igual.

L3. Antecedente en `odd/tasks/battery-warranty.md`: L36 recomendaba un préstamo opcional **declarado** ("no se prestó" con motivo) y L58 dejó el préstamo opcional cerrado sin cambio de conducta. Este pedido reabre la regla y no pide el motivo declarado, así que no se agrega.
L4. Cortes entregados en la rama: `457ff2d` documento, `bdc1212` API, tests Go y doc de la API, `9b2e6d4` web, tests y specs e2e. El conjunto supera las ~400 líneas escritas (961 contando tests retirados y docs), así que la publicación se decide al abrir el PR: tres commits revisables, sin squash. Evidencia observada: `./scripts/test-pg-fixture.sh run -- go -C apps/api test ./internal/warrantycase -run 'TestAClaimLeavesTheBranchWithoutALoan|TestDeliveryStatesTheLoanFateOnlyWhenALoanIsOpen' -count=1` ok (spot check del orquestador), paquete `warrantycase` completo ok y `./internal/httpapi -run 'TestWarranty|TestReleaseOfAUnitThatNeverCameBackOverPostgreSQL|TestUsedStockOverPostgreSQL'` ok según el escritor; `npm --prefix apps/web test -- --run src/features/warranty src/domains` 16 archivos, 900 tests verdes (spot check del orquestador); `npm --prefix apps/web run typecheck` y `lint` sin errores; `./scripts/test-e2e.sh --grep 'sin préstamo|la entrega al cliente'` exit 0, 7 passed según el escritor.
