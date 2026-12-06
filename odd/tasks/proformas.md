# Proformas (cotizaciones) para sucursal y almacén

Vertical que agrega un documento de cotización en papel: elegir productos, ponerles precio desde una lista real, cargar los datos del cliente y sacar un PDF. No mueve stock, no mueve plata y no genera garantía. Base `master` = `8fffe81`.

## Specs

- **S1.** «tanto una sucursal como el almacen/admin» — las dos cuentas pueden crear proformas: la sucursal (location > 1) y la cuenta de almacén (location 1), que hoy no puede vender nada.
- **S2.** «es como una cotizacion, se seleccionan los productos y se genera un PDF con los datos y costos» — una proforma es un documento de cotización con los productos elegidos y sus costos, impreso en PDF.
- **S3. Precio del almacén.** Respuesta textual del humano: «Elige una sucursal y usa la lista de esa sucursal». El admin indica para qué sucursal cotiza y la proforma sale con los precios de esa sucursal. No se crea una lista de precios del almacén y no hay precio escrito a mano.
- **S4. Stock.** Respuesta textual del humano: «No toca nada, solo cotiza». Emitir una proforma no descuenta, no reserva y no bloquea stock.
- **S5. Alcance de la primera versión.** Respuesta textual del humano: «Crear, imprimir, historial y anular». Queda fuera convertir la proforma en venta y enviarla por WhatsApp o correo.
- **S6. Cliente.** Respuesta textual del humano: «Nombre, teléfono y documento».
- **S7.** Los precios **se congelan al emitir**. Una proforma emitida nunca cambia de precio; los cambios posteriores de la lista no la reescriben.
- **S8.** Ninguna línea puede quedar por debajo del **precio mínimo de la sucursal** para la que se cotiza. Misma regla que ya protege a la venta.
- **S9.** La proforma vence: **15 días por defecto**, ajustable al crearla. Una proforma sin vencimiento no significa nada porque los precios cambian.
- **S10.** Cotiza **todo lo vendible** de la sucursal: baterías y otros productos. Una proforma **no pide número de serie** ni plazo de garantía, porque todavía no se vendió nada.
- **S11.** La proforma **no aparece en caja, ni en las métricas de la sucursal, ni en el libro de todo**. Ninguna lectura que hoy significa plata puede contarla.
- **S12.** El papel dice, con todas las letras, que **no es comprobante de venta**.
- **S13.** La proforma tiene **numeración propia, separada de la de ventas**, para que un número de cotización nunca se lea como un número de venta.
- **S14.** Anular es posible y **deja la proforma visible como anulada**, con su motivo. Una anulada no desaparece. El historial muestra: la sucursal ve las propias; el almacén ve todas.
- **S15.** Los mockups y las pantallas respetan `design/system.md` (tokens, componentes y reglas ya sincronizadas).

## Tasks

- [ ] **T1 — Esquema y numeración.** Migración `085_proformas.sql`: `proformas` (encabezado, sucursal de origen, sucursal cotizada, número, vencimiento, cliente, estado, motivo de anulación, actor, fechas) y `proforma_lines` (producto, cantidad, precio unitario congelado, mínimo congelado, subtotal). Serie propia por ubicación. Triggers: inmutabilidad de la emisión, piso de precio, unicidad de número. Specs: S2, S7, S8, S13. Route: worker. Commit: —
- [ ] **T2 — Dominio y lectura.** `internal/proformas`: crear, leer, listar, anular; dinero en centavos; validación de forma; sentinelas mapeadas. Specs: S2, S3, S6, S7, S8, S14. Route: worker. Commit: —
- [ ] **T3 — El papel.** `internal/proforma` + ruta de descarga: A4 con encabezado, cliente, líneas y total; leyenda de cotización; sin ninguna dependencia de dominio ni de http. Specs: S2, S9, S12. Route: worker. Commit: —
- [ ] **T4 — Contrato HTTP.** Rutas `POST /api/proformas`, `GET /api/proformas`, `GET /api/proformas/{id}`, `POST /api/proformas/{id}/void`, `GET /api/proformas/{id}/proforma.pdf`; guardas de sucursal y de almacén; catálogo vendible del almacén **por sucursal elegida**; `apps/api/docs/proformas.md`. Specs: S1, S3, S5, S14. Route: worker. Commit: —
- [ ] **T5 — Pantalla de sucursal.** Modelo, API y pantalla de cotización con el artboard elegido. Specs: S2, S6, S9, S10, S15. Route: worker. Commit: —
- [ ] **T6 — Pantalla del almacén.** Elegir sucursal primero y cotizar con su lista; serie del almacén. Specs: S1, S3, S15. Route: worker. Commit: —
- [ ] **T7 — Historial y anulación.** Lista con estados, detalle, descarga y anulación con motivo. Specs: S5, S14, S15. Route: worker. Commit: —
- [ ] **T8 — e2e y documentación.** Un e2e por rol, el PDF descargado, la anulación y la prueba de que la proforma no toca caja, métricas ni stock. Specs: S4, S11, S12. Route: worker. Commit: —
- [ ] **T9 — Verificación independiente.** Specs: todas. Route: verifier. Commit: —
- [ ] **T10 — Mockups.** Seis tableros en `design/proformas/` respetando `design/system.md`, revisados en Chromium a 1440 y 390 px. Specs: S2, S5, S6, S9, S12, S14, S15. Route: worker. Commit: —

## Log

- **L1** (verbatim, pedido original): «bien pa, ahora quiero implementar lo siguiente. tanto una sucursal como el almacen/admin

Deben poder hacer proformas, que conlleva una proforma, es como una cotizacion, se seleccionan los productos y se genera un PDF con los datos y costos.

entiendes? exploremos, investiguemos en engram, como podemos abordar esto, aun nada de codigo, y no me escribas con muchos tecnicismos»
- **L2** (decisiones del humano, por pregunta): precio del almacén → «Elige una sucursal y usa la lista de esa sucursal»; stock → «No toca nada, solo cotiza»; alcance → «Crear, imprimir, historial y anular»; cliente → «Nombre, teléfono y documento».
- **L3** (verbatim): «bien pa me parece joyita re joyita, em comencemos y tambien tenemois que hacer los mockups respetando el system design». Aprobadas además las cinco reglas propuestas en la exploración (L2 previa a las preguntas): precios congelados, piso de precio, 15 días por defecto, todo lo vendible sin serie, y nada de la proforma en caja/métricas/libro.
- **L4** (evidencia de exploración): no existe nada de proformas en el repo (grep de `proforma|cotizaci|quotation|presupuesto` = cero en `apps/`), no existía tablero de diseño. Patrón de PDF ya probado dos veces (`internal/warranty` y `internal/warrantycase`). El almacén no tiene catálogo vendible propio: la única lectura de precios de todas las sucursales es `pricing.Store.Matrix`. Numeración de ventas por trigger en `025_sales.sql:49-71`.
- **L5** (diseño): `design/proformas/` — tres direcciones de la pantalla de cotización (`01-mostrador-con-rail`, `02-documento-planilla`, `03-busqueda-primero`), el papel (`04-proforma-a4`), la pantalla del almacén (`05-almacen-sucursal-primero`) y el historial con anulación (`06-historial-y-anulacion`). Las tres direcciones son alternativas entre sí; el resto son tableros compartidos por cualquier dirección.
