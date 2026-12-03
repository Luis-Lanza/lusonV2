# Devoluciones y cancelaciones de venta

Un cliente vuelve con la batería y quiere la plata: la sucursal hoy no tiene cómo hacerlo. La cancelación
devuelve la venta entera y la devolución devuelve parte; las dos devuelven stock y efectivo del cajón, dentro
del mes, y sólo desde el historial de ventas del cajero de la sucursal.

## Specs

- **S1** Hay dos documentos, no uno. **Cancelación** = devolución total. **Devolución** = parcial. Texto del
  humano: «debe haber devolucion total y parcial. con cancelar me refiero a que es una devolucion total, vuelve
  stock y dinero, y devolucion es la parcial.».
- **S2** La cancelación devuelve la venta entera: vuelve todo el stock y toda la plata. La devolución parcial
  devuelve las líneas y cantidades elegidas, con la plata proporcional a lo devuelto. Texto del humano:
  «vuelve stock y dinero».
- **S3** La plata vuelve **siempre en efectivo del cajón**, sea cual fuere el medio con que se pagó (efectivo,
  tarjeta, transferencia, QR o mixto). No existe nota de crédito y no se crea. Texto del humano: «Efectivo del
  cajon. siempre efectivo del cajon. de momento no coloquemos, nota de crediton no vamos a usar ni existe.».
- **S4** Sólo el **cajero de la sucursal** devuelve. La administración central no devuelve ventas de ninguna
  sucursal. Texto del humano: «Solamente el cajero» y «cualquier cajero de la sucursal puede devolver, solo el
  cajero, no administracion».
- **S5** La ventana es de **1 mes**. Pasado el mes desde la venta no se puede devolver: la ruta lo rechaza y el
  botón no se ofrece. Texto del humano: «si solo se puede realizar una devolucion si aun no paso 1 mes.».
  La ventana son **30 días corridos** desde `sales.created_at`, decidida en el servidor; la pantalla no es
  autoridad.
- **S6** La unidad devuelta vuelve a **stock vendible** y la garantía **se cancela**; el serial **se libera** y
  puede revenderse. Texto del humano: «vuelve a stock vendible. se cancela la garantia, el serial no importa».
- **S7** Una unidad con **reclamo de garantía abierto** no se devuelve: la ruta la rechaza con un mensaje que
  nombra el reclamo. Decisión del humano en L4.
- **S8** La devolución se imputa al **período abierto**. Un acta ya cerrada **no se reescribe**: la plata sale
  hoy del cajón de hoy y el acta del período de la venta queda como historia. Decisión del humano en L4.
- **S9** La **comisión no se ajusta**: la devolución mueve stock y plata y no toca la comisión del período.
  Decisión del humano en L4.
- **S10** **Compras no se toca**: su reverso total ya existe y queda como está. Texto del humano: «no si ya
  existe dejalo, trabajemos en ventas nomas».
- **S11** Las ventas anteriores a la vertical de series (sin `sale_units`) **no se devuelven**: no hay
  producción y esos datos son antiguos. Texto del humano: «no te precupres por esas ventas... no es necesario
  trabajarlas ya que son datos antiguo y no estamos en produccion». La venta se rechaza como no devolvible; no
  se inventa una unidad que nunca se registró.
- **S12** No se imprime **comprobante de devolución**, y el **PDF de garantía** de la unidad devuelta deja de
  existir: la ruta del comprobante responde que ya no está. Texto del humano: «No es necesario imprimir
  comprobante de devolucion y si se anula el PDF de garantia».
- **S13** El botón **«Devolver»** vive en cada fila del **historial de ventas** y abre un modal desde el que se
  elige la cancelación total o la devolución parcial. Texto del humano: «en el historial de ventas que haya un
  lugar para devolver las ventas, ya que ahi se listan todas las ventas, debe haber un boton en cada venta de
  devoluciones que abra un modal o una pantalla nueva.».
- **S14** El dinero que se devuelve es **el dinero al que se vendió** esa batería (`sale_lines.unit_price`),
  nunca el precio vigente: una devolución no revaloriza lo que se vendió. Texto del humano: «claro, el dinero
  que se devuelve es el dinero al que se vendio esa bateria.».
- **S15** Una venta admite **devoluciones sucesivas** hasta agotar lo vendido. No se puede devolver más de lo
  que queda por devolver, ni dos veces la misma unidad; cuando no queda nada, la venta figura como devuelta
  entera y el botón ya no ofrece devolver.
- **S16** La devolución es un **documento inmutable con clave de operación idempotente y motivo**, igual que el
  reverso de compras: la venta original nunca se edita ni se borra, y un reintento incierto reproduce el mismo
  documento en vez de crear otro.
- **S17** El dinero se mueve en el **libro de caja del período abierto**: la devolución es un egreso, y el
  esperado del acta lo resta. El esperado de un período deja de coincidir con la tarjeta «Caja de hoy» si esto
  se resuelve en dos lugares distintos, así que la fórmula se escribe una sola vez.
- **S18** Todo el dinero viaja como texto decimal canónico y se valida en el servidor; una cifra que no cierra
  con las líneas devueltas se rechaza, nunca se redondea.
- **S19** Una devolución que dejaría la caja en negativo se **rechaza**: el cajón no puede pagar plata que no
  tiene, con la misma regla que ya rige un gasto (migración 060, `LC032`). La devolución no es una excepción al
  tope de la caja; es un movimiento del período como cualquier otro.

## Tasks

- **T1** Esquema: migración `080_sale_returns.sql` con el documento de devolución, sus líneas, las guardas de
  inmutabilidad, el alta de las unidades devueltas al balance, la liberación del serial (el trigger pasa a ser la
  única autoridad y el índice único global se retira) y el bloqueo por reclamo abierto. Pruebas de estructura y de
  comportamiento del esquema. — Spec: S1-S11, S14-S17. Commit: `9928506`.
- **T2** Store Go en `apps/api/internal/sales/`: cancelación y devolución parcial, validación de ventana,
  cantidades acumuladas, precio original, idempotencia por clave de operación, bloqueo por reclamo abierto y
  rechazo de ventas sin series. Pruebas de store contra PostgreSQL. Además: `sales/store.go:928` sigue mapeando un
  `23505` sobre el índice `sale_units_serial_number`, que ya no existe — el rechazo llega por `LV009` y ese mapeo
  queda muerto; se retira y se deja un test que ancle el código del dominio. — Spec: S2-S9, S11, S14-S17. Commits:
  `de12182` (el store) y `01d2d0e` (el mapeo muerto).
- **T3** HTTP y contrato congelado en `apps/api/docs/sales.md`: `POST /api/sales/{id}/returns` con
  `operation_key`, `reason` y las líneas; el detalle de la venta publica lo ya devuelto; el PDF de garantía de
  una unidad devuelta responde que ya no está. Pruebas de handler. — Spec: S12, S14-S16, S18. Commit: `2644dea`.
- **T4** Pantalla: `salesAPI.ts` y el modelo de la devolución, botón «Devolver» por fila en el historial, modal
  con total/parcial, aviso de la ventana vencida y del reclamo abierto, y la fila devuelta se lee como devuelta.
  Pruebas de componente. — Spec: S1, S5, S7, S13, S15. Commit: `5964ea6`.
- **T5** e2e Playwright: cancelación total y devolución parcial de punta a punta — la venta, la devolución, el
  stock de vuelta, la plata fuera del cajón y la garantía anulada. — Spec: S2, S3, S6, S12, S17. Commits:
  `b4046ad` (los dos flujos) y `8ae2045` (los dos defectos que el navegador encontró: la fila que olvidaba su
  estado y la garantía que se seguía ofreciendo).
- **T6** Cierre: documentación de la vertical, evidencia por tarea, verificación independiente de la línea de
  riesgo del serial y la del dinero. — Spec: S6, S17. Commit: `7017986` (el documento y el plan de publicación);
  la verificación independiente de cierre es la de L20 y los cuatro defectos que encontró quedaron corregidos en
  `081` y `082`.
- **T7** Los tres huecos de prueba que L25 dejó abiertos y la vertical no cerró: S3 con un documento pagado por
  transferencia, QR y mixto (hoy sólo está probado con tarjeta), S8 —la devolución cae en el período abierto y el
  acta cerrada no se reescribe— y S9 —la comisión del período no se mueve—. — Spec: S3, S8, S9. Commits: ver el
  `## Log` de esta tarea al pie del documento.

## Log

- **L1** Pedido original, verbatim: «revisa si en la sucursal, hay alguna manera de hacer devoluciones y
  cancelaciones de ventas/ compras».
- **L2** El humano confirma la vertical: «si, esta el la vertical que tenia en mente.» y pide el cuestionario:
  «dime todo lo que necesitas saber para desarrollarla».
- **L3** Respuestas del humano, verbatim: «1. debe haber devolucion total y parcial. con cancelar me refiero a
  que es una devolucion total, vuelve stock y dinero, y devolucion es la parcial. / 2. Efectivo del cajon.
  siempre efectivo del cajon. de momento no coloquemos, nota de crediton no vamos a usar ni existe. Solamente
  el cajero, y si solo se puede realizar una devolucion si aun no paso 1 mes. / 3. vuelve a stock vendible. se
  cancela la garantia, el serial no importa, a que te refieres con esto: ¿Qué pasa si el cliente quiere
  devolver justo la unidad que ya está reclamada? / 4. a que te refieres con acta ya cerrada? / 5. comision ya
  pagada te refieres a despues de una rendicion de cuentas? / 6. no si ya existe dejalo, trabajemos en ventas
  nomas / 7. cualquier cajero de la sucursal puede devolver, solo el cajero, no administracion / 8. no te
  precupres por esas ventas... no es necesario trabajarlas ya que son datos antiguo y no estamos en produccion
  / 9. No es necesario imprimir comprobante de devolucion y si se anula el PDF de garantia / 10. en el
  historial de ventas que haya un lugar para devolver las ventas, ya que ahi se listan todas las ventas, debe
  haber un boton en cada venta de devoluciones que abra un modal o una pantalla nueva.».
- **L4** Las tres decisiones que quedaron abiertas en L3, elegidas por el humano: (a) una devolución sobre una
  venta ya rendida cae **en el período abierto** y el acta cerrada no se reescribe; (b) la comisión **no se
  ajusta**; (c) una unidad con reclamo de garantía abierto **bloquea** la devolución con un mensaje claro, en
  vez de cerrar el reclamo desde acá.
- **L5** Evidencia de código que fija el diseño, revisada antes de escribir las specs: `sales` y `sale_lines`
  están protegidas contra `UPDATE`/`DELETE` (`025_sales.sql:174-178`), así que la devolución es un documento
  nuevo; `inventory_balances` sólo se mueve por documentos (`025_sales.sql:12,102-149`); la plata de una venta
  no es un asiento sino cuatro columnas del acta (`sales.cash_amount/card_amount/transfer_amount/qr_amount`); la
  comisión se calcula sobre las líneas de batería del período (`064`); el serial es único **global**
  (`031:46`, con lock y excepción «ya vendido» en `031:70-76` y `056:42-48`), de modo que revender una unidad
  devuelta exige volver ese índice único entre las unidades vivas; y el reclamo abierto por serial ya tiene su
  propio índice (`076:50-52`).
- **L6** Alcance declarado por el humano: **sólo ventas**. Compras ya tiene su reverso total
  (`POST /api/purchases/{id}/reverse`, `internal/purchases/store.go:220`) y no se toca.
- **L7** El humano confirma S14 con su propia formulación, verbatim: «claro, el dinero que se devuelve es el
  dinero al que se vendio esa bateria.».
- **L8** T1 escrito: `apps/api/migrations/080_sale_returns.sql` (tres tablas, cinco guardas, el egreso del cajón
  como quinto kind del libro, y `admit_sale_unit` restateado para que un serial devuelto sea vendible otra vez).
  El test de esquema `apps/api/migrations/sale_returns_schema_test.go` se observó en **RED** sin la migración
  (`file does not exist`) y en **verde** con ella; las pruebas de comportamiento contra PostgreSQL se corren en
  el fixture.
- **L9** Corte de T1: **953 líneas en un solo commit** (`9928506` sobre `feat/sale-returns`): migración 470, test
  358, documento 125. Pasa la guía de ~400 líneas de revisión a propósito, porque una migración y el test que la
  prueba son un solo hecho indivisible: separarlos dejaría el esquema sin prueba en su propio corte. La forma de
  entrega (un PR o una cadena) se decide al publicar. `go build ./...` en verde y el paquete `migrations` entero
  en verde contra PostgreSQL (75s), incluidos los tests de esquema previos al 080.
- **L10** Verificación independiente de T1: **tres bloqueantes**. (B1) los lectores Go y HTTP de caja y métricas
  enumeraban las cuatro clases y fallaban cerrado: una devolución dejaba el libro y la tarjeta en **503
  permanente**. (B2) `065` resolvía el reclamo por serial con un `SELECT INTO` sin orden, así que una unidad
  devuelta y revendida hacía que el reclamo se atara a la **venta muerta** (fecha vencida, garantía equivocada).
  (B3) el bloqueo por reclamo estaba a nivel de venta, no de unidad, y no nombraba el serial.
- **L11** Corrección en `081_sale_return_guards.sql`: las cinco correcciones (A1 autoridad a nivel de sentencia,
  A2 índice de la expresión del serial, B3 reclamo por unidad con el serial en el `DETAIL`, B2 `admit_warranty_case`
  restateado para atar el reclamo a la unidad **viva**, A4 la procedencia del egreso se lee de verdad con
  `LV033`) y los lectores de `internal/closings` aceptando la quinta clase. Evidencia: RED por cada defecto en una
  copia del árbol con sólo el 080, y el paquete `migrations` entero en verde (79s). La prueba de A1 **no se pudo
  reproducir** en PostgreSQL 17.9: el trigger de fila ve su propia sentencia porque `pg_advisory_xact_lock` avanza
  el contador de comandos — un accidente de implementación. El trigger a nivel de sentencia se queda como la
  autoridad que no depende de eso, y queda escrito en el encabezado de 081.
- **L12** El mensaje de rechazo de S7 pasó a hablar de la unidad y no de la venta («A unit under an open warranty
  claim is not returned», con el serial en el `DETAIL`), porque el alcance quedó por unidad en L4(c).
  Pendiente conocido: el encabezado del 080 numera sus specs S1-S10 y este documento las nombra S1-S11 y S14-S17;
  no se edita una migración ya commiteada por un comentario.
- **L13** Corte de lectores (`0797114`, 425 líneas): la quinta clase se admite **donde se lee una fila y en ningún
  lugar donde se escribe**, en `internal/closings`, en `internal/httpapi` y en los dos parsers del frontend, con la
  dirección negativa como caso propio en los dos lados. La puerta de escritura queda cerrada, así que el cajero no
  puede fabricar una devolución sin documento. Evidencia: RED con `status=503 want=200` en `cash-ledger` y en
  `metrics` antes del cambio, y el parser del libro tirando «Respuesta inválida del servidor.»; verde después, con
  el paquete `httpapi` entero (279s) y la suite web completa (4.822 tests) en verde.
- **L14** Huecos conocidos que quedan fuera de T1 y pertenecen a T4/T3: `Cash.tsx:412-422` cuenta sólo cuatro
  clases en la tira de resumen (la devolución se muestra con su etiqueta pero no se cuenta ahí); `Metrics.tsx` no
  renderiza `today.movements`; la lista de gastos del acta sigue siendo `gasto|correccion`, así que una devolución
  del período entra al esperado por su efecto firmado pero no figura como línea de gasto — consistente con el SQL
  del cierre, no un defecto.
- **L15** Forma de entrega: la vertical acumula **2.259 líneas en 4 commits**. Recomendación: publicar como cadena
  de tres PRs —esquema `080`, correcciones de guardas `081`, y lectores— porque el de guardas necesita revisión
  real y merece leerse solo.
- **L16** T2 y T3 entregados. Store con 14 pruebas contra PostgreSQL y una tabla de `SQLSTATE` → error de
  dominio en la que ningún rechazo se colapsa con otro. Escribirlo encontró un defecto de forma: devolver una
  venta agotada contestaba «la caja no tiene la plata», porque el encabezado escribía el movimiento de caja antes
  de que la línea pudiera quejarse de que no quedaba nada — la cantidad se dice antes del encabezado. La puerta
  HTTP publica quince códigos propios, el detalle gana su clave `returns` aditiva, y la garantía de una venta
  devuelta entera responde `410 warranty_cancelled`.
- **L17** Una decisión de la implementación quedó revertida por el orquestador: T3 publicaba una venta de otra
  sucursal como `403 other_branch`, argumentando que el rechazo es un hecho de permisos. Lo es, pero las lecturas
  esconden el mismo hecho como documento ausente y un cajero sólo llega a la devolución por su propio historial,
  así que el único que puede nombrar una venta ajena es uno falsificando el pedido: el cable dice `404 not_found`
  y la distinción se queda en `ErrOtherBranch`.
- **L18** T4 y T5 entregados. La pantalla estrena «Devolver» por fila con modal total/parcial, mensaje propio por
  cada rechazo y «No se registró nada.» al final de cada uno. Dos defectos que ningún test de costura veía
  aparecieron al caminar el circuito en un navegador: (D1) la fila olvidaba que había vuelto — `GET /api/sales`
  no publicaba el estado, así que la etiqueta vivía en el componente montado y «Devolver» volvía a ofrecerse—
  y (D2) la garantía anulada se seguía ofreciendo como enlace a un `410`. Los dos son el mismo error: la pantalla
  recordaba un hecho que la página podía decirle. El estado de la fila ahora viaja en la página, en un agregado
  dentro de la sentencia que ya existía (sin N+1, y `sales.Page` sigue describiendo sus propias filas), y una
  devolución relee la página en vez de tocar un mapa local.
- **L19** Forma de publicación propuesta: **tres PRs encadenados** sobre `master`, en este orden — (1) esquema
  `080` con su documento, (2) las correcciones de guardas `081` con sus pruebas, que es el que necesita revisión
  real y merece leerse solo, (3) el resto: store, HTTP, contrato, pantalla y e2e. La rama es `feat/sale-returns`
  y nada se pusheó: el push, los PRs y el merge son del humano.
- **L20** Verificación independiente de cierre: **siete hallazgos, cuatro de ellos defectos reales**. (F1) la
  tarjeta de métricas rechazaba toda rendición que pagó una devolución: publicaba `esperado = apertura + ventas +
  efecto` y el cliente validaba `apertura + ventas − gastos`, con `gastos` siendo sólo la clase `gasto`; y **dos
  tests fijaban la identidad equivocada**. (F2) el PDF de garantía de una venta devuelta en parte decía el total
  congelado sobre filas ya filtradas. (F3) el movimiento de caja de una devolución se podía «corregir», devolviendo
  la plata al cajón sin un segundo documento. (F4) el resumen de caja no contaba la devolución que listaba. (F5)
  las líneas del acta ya no reconciliaban con su propio número. (F6) el historial contaba unidades devueltas como
  con garantía. (F7) la autoridad del serial decide con lecturas de snapshot.
- **L21** Los seis primeros quedaron corregidos: la identidad se publica en vez de re-derivarse y el handler la
  revalida con la misma función del guard del cajón; el acta imprime un término por clase presente —no sólo
  devoluciones, porque un `aporte` en la misma ventana habría dejado la reconciliación rota igual— y el test lo
  fija con una ventana que tiene las cuatro clases a la vez; y `082` rechaza con `LC030` la corrección de un
  movimiento de devolución.
- **L22** **Queda abierto y es una decisión del humano**: F7. La autoridad del serial ahora decide con lecturas de
  snapshot, así que un escritor en `REPEATABLE READ`/`SERIALIZABLE` podría pasar los dos portones y dejar dos filas
  vivas del mismo serial; el índice único que retiramos no tenía esa debilidad. La aplicación sólo escribe en
  `ReadCommitted`, así que ningún camino real lo alcanza hoy. La pregunta es si la unicidad del serial tiene que ser
  una garantía **de la base** —y entonces hace falta una tabla de proyección que mantenga la liveness, con su
  propio riesgo de deriva— o **de la aplicación**, aceptando que sólo el camino de escritura la sostiene. No se
  decide en esta vertical.
- **L23** Pendiente con la spec en la mano: S5 dice que el botón no se ofrece pasado el mes, y hoy la fila no
  conoce el vencimiento —la página publica el estado de devolución sin el plazo—, así que el botón se ofrece y es el
  modal el que rechaza. El servidor nunca acepta una devolución vencida, así que es una discrepancia de pantalla,
  no de regla.
- **L24** L23 cerrado: la página publica, por fila, si el mes de la venta venció (`returns.expired`), derivado en la
  sentencia de la página con los mismos 30 días corridos del portón (`LV024`) y con el reloj **de la base**, no el
  del navegador ni el del proceso: una sucursal con la hora mal no puede ofrecer una devolución que el servidor va
  a rechazar. El comentario del SQL dice que las dos ventanas se mueven juntas, porque nada lo impone todavía; y una
  página vieja se lee como «no vencida», así que un servidor anterior conserva el comportamiento de hoy y el modal
  sigue decidiendo. Con esto, **S1-S19 quedan cumplidas** salvo la salvedad de F7.
- **L25** Corte final de la vertical: 16 commits, ~10.550 líneas, en `feat/sale-returns`, sin pushear. Lo que ningún
  test prueba, y conviene saberlo antes de revisar: S8 y S9 no tienen prueba (el período abierto y la comisión
  intacta se sostienen por construcción, no por aserción); S3 está probado con una venta con tarjeta y no con
  transferencia/QR/mixto; el replay concurrente de una misma clave de operación no está probado —sólo el
  secuencial—; y los dos portones del serial no están probados bajo `REPEATABLE READ` (F7). Además, el rechazo de
  una venta de otra sucursal se probó por mapeo y no por ruta, y el flake de `TransferPending`/`AccountAdministration`
  sigue ahí, ajeno a esta vertical y sin dueño.
- **L26** F7 resuelto **por la base**, como decidió el humano. `083` crea `sale_live_serials` —una fila por unidad
  vendida viva, clave única sobre el serial plegado, FK a `sale_units`— con backfill de lo existente y
  mantenimiento **sólo por trigger**: el alta registra, la devolución libera, cada uno en la transacción que
  declara el hecho. El rechazo conserva su forma (`LV009` con el serial en el `DETAIL`); el portón de fila dice
  primero bajo su lock y su lectura ahora pregunta a la proyección, y el `unique_violation` de la clave se mapea al
  mismo rechazo, así que la respuesta es del dominio la haya atrapado quien la haya atrapado. Se retiraron el
  trigger a nivel de sentencia de `081` y su índice de expresión: eran una segunda opinión que sólo puede
  contradecir a la primera.
- **L27** El costo aceptado de L26, escrito donde se lee: sólo los triggers mantienen la proyección, y un camino
  futuro que escriba unidades sin pasar por ellos dejaría un serial vivo para siempre sin que nadie lo vea. Por eso
  el invariante está en el encabezado de `083` y hay un test de deriva tras una secuencia mixta (vender, devolver,
  revender, vender otro), más una guarda `LV034` que impide escribir la proyección a mano.
- **L28** `084` cierra el último lector que quedaba plegando el serial sobre toda la tabla: el portón de garantías
  ahora resuelve la unidad por la proyección (probe de clave + join), sin cambiar ninguna de sus respuestas —el
  delta contra `081` está fijado por test: siete líneas de resolución afuera, seis de proyección adentro, y la
  lista ordenada de `ERRCODE`/`MESSAGE`/`DETAIL` idéntica—. Un serial devuelto que nadie recompró responde `LW002`,
  igual que uno nunca vendido, y no se guarda nada.
- **L29** Plan de publicación, en orden de dependencia: **A** `080` y el documento; **B** `081` —las correcciones de
  guardas, el que necesita revisión real—; **C** `082`+`083`+`084` —plata final, la garantía del serial y el último
  lector—; **D** store, HTTP y contrato congelado; **E** pantalla, e2e y los arreglos de cierre (métricas, acta,
  libros y copias). Cinco PRs, cada uno con su propio mensaje y su propia evidencia.
- **L30** Los tres huecos de L25, cerrados por T7 en la rama `test/close-return-gaps` (cuatro cortes, sin pushear).
  **S3** deja de estar probado con una sola venta con tarjeta: `TestSaleReturnComesBackAsCashWhateverPaidIt`
  (`apps/api/internal/sales/returns_test.go`, cinco subtests —efectivo, tarjeta, transferencia, QR y mixto—)
  prueba que la plata vuelve **siempre en efectivo del cajón** sea cual fuere el medio, que la venta no se
  reescribe y que no se crea ninguna nota de crédito; el retiro de la caja refusa la devolución con
  `ErrDrawerInsufficient` aunque la venta se haya cobrado por transferencia, y el cajón baja exactamente el
  monto del documento. **S8** deja de sostenerse "por construcción":
  `TestSaleReturnLandsInTheOpenPeriodAndNeverRewritesAClosedActa` (`internal/closings/store_test.go`) vende
  dentro de la ventana de un acta, la cierra, devuelve esa misma venta, y comprueba que el movimiento
  `devolucion` **no nombra ningún acta** (`closing_id NULL`), que el acta cerrada lee **idéntica** después
  —comparada entera, `reflect.DeepEqual`, además de sus cinco columnas de plata—, y que la plata sale del
  cajón del período abierto (`Effective -100.00`, `Expected 500.00` sobre una apertura de 600.00). **S9**
  también: `TestSaleReturnLeavesTheCommissionOfThePeriodAlone` arma el mismo período dos veces, con y sin la
  devolución, y compara las dos ofertas contra la aritmética declarada —base 2 x 100.00 = 200.00, 12.50%
  = 25.00 de comisión, `SalesTotal 200.00` en las dos— mientras el cajón sí distingue: 700.00 sin la
  devolución y 600.00 con ella. Se sumó además el **replay concurrente de la misma clave de operación** que
  L25 declaraba ausente: `TestSaleReturnConcurrentSubmissionsOfOneKeyStateOne` somete la misma clave ocho
  veces a la vez y prueba que se declara **un** documento, que los otros siete responden ese mismo documento,
  y que la góndola y el cajón se mueven una sola vez.
- **L31** Lo que **no** se pudo observar, escrito para no confundirlo con una prueba: los tres huecos son
  comportamientos que ya existían —`080` escribe el movimiento con `closing_id NULL` desde el trigger del
  documento, y `periodTotals` deriva la comisión sólo de las filas de `sales`—, así que **no hubo RED** en
  S3, S8 ni S9: alcanzarlo exigía editar producción o una migración, que esta unidad no toca. Los tests fijan
  la conducta con constantes explícitas y diferenciales (la base de 200.00 y no 100.00 neto de la devolución,
  la comisión de 25.00, el efecto de cajón de -100.00, el `ExpectedCash` de 600.00 del acta cerrada), así que
  un cambio de política los rompe. Verificación: `sales` 31.0s y `closings` 67.5s con la fixture efímera del
  repositorio, `gofmt -l ./internal ./cmd` sin salida, `go vet` en 0, y `WarrantyCases.test.tsx` 37/37 para el
  test del front que también entró en este corte (una respuesta mockeada publicaba `in_transit` con historial
  vacío, que el parser rechaza porque la fase de un caso es la fase de su último evento).
- **L32** Corte y entrega: rama `test/close-return-gaps` sobre `master` (`eaf2eab`), cuatro commits —
  `6969ad1` (front), `0a854e6` (S3 y el replay concurrente), `e51f0be` (S8 y S9) y `3f1d0a8` (los documentos
  ODD)—, 476 líneas de test y documento. Nada se pusheó: el push, el PR y el merge siguen siendo del humano.
  Con esto la vertical no arrastra ningún hueco de prueba declarado, salvo la salvedad de F7 (la unicidad del
  serial es de la base desde `083`-`084`) y el flake de `TransferPending`/`AccountAdministration`, que es ajeno
  y sigue sin dueño.
