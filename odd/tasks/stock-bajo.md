# Stock bajo: umbral, filtro y aviso en el panel izquierdo

Dos umbrales globales configurables, un filtro en la pantalla de inventario de cada sucursal y un contador vivo junto a la entrada de inventario del panel izquierdo.

## Specs

S1. El umbral es un par de numeros globales: uno para baterias y otro para otros productos. Aplica igual a Almacen, Sucursal A y Sucursal B. Requisito del usuario: "un umbral general para todas las baterias" y "si cada umbral es diferente, separamos baterias de otros productos". Alcance elegido por el usuario: "Un par de umbrales global".

S2. Los dos numeros los edita el administrador del almacen dentro de la seccion de Catalogo, en un bloque propio. Requisito del usuario: "configurable por almcaen/admin" y "dentro de catalogo creamos una seccion para esto". Ningun otro rol los edita.

S3. La instalacion siembra 3 para baterias y 3 para otros productos. Los dos son enteros mayores o iguales a cero. El usuario no fijo valores; estos son los declarados por el arquitecto y no objetados.

S4. La cantidad comparada es `existing`, el stock fisico, nunca `available`. Elegido por el usuario: "existing (lo fisico)". Consecuencia aceptada: una bateria con reservas de transferencia puede mostrar "Disponible 1" y no figurar como stock bajo.

S5. La pantalla de inventario de cada sucursal gana un filtro "Stock bajo (fisico)" junto al filtro de tipo. Se resuelve en el servidor sobre la ubicacion consultada, nunca en el cliente: el conteo del paginador y el total tienen que coincidir con las filas devueltas. Requisito del usuario: "un filtro de stock bajo tambien en inventario".

S6. Es stock bajo toda variante de una entrada de catalogo activa cuyo `existing` en la ubicacion sea menor o igual al umbral de su clase. Un producto con `existing` en cero cuenta como bajo. Las entradas retiradas no cuentan. Cuenta variantes, no modelos: las polaridades L y R de una bateria son dos filas.

S7. El panel izquierdo muestra un contador junto a Inventario, con el mismo comportamiento que el de Transferencias: un numero vivo, refrescado por la invalidacion de tiempo real existente, sin bandeja, sin historial, sin leido/no leido y sin descartar. Requisito del usuario: "Quiero que la nitifacion sea como cuando hay alguna accion en entransferencias, ahi en el panel izquierdo".

S8. El contador cuenta siempre la ubicacion asignada al usuario, nunca la pestaña que este consultando en la pantalla de inventario. Elegido por el usuario: "Solo la sucursal del usuario logueado" y "A) Badge = tu sucursal asignada, siempre".

S9. No se construye: bandeja de notificaciones, historial, marcar como leido, ni banda de aviso dentro de la pantalla de inventario. Elegido por el usuario: "Solo el badge y el filtro".

S10. Un cambio de umbral se refleja sin recargar la pagina, tanto en el filtro como en el contador.

## Tasks

| Tarea | Specs | Ruta | Corte |
| --- | --- | --- | --- |
| T1 | S1, S3 | Migracion con la tabla de umbrales globales | `60f299a` |
| T2 | S2, S10 | Lectura y escritura de umbrales, autoridad de administracion | `60f299a` |
| T3 | S4, S5, S6 | Predicado de stock bajo y parametro de filtro en la consulta de inventario | `8e623af` |
| T4 | S7, S8 | Endpoint de conteo de la ubicacion asignada | `8e623af` |
| T5 | S5 | Filtro en la pantalla de inventario | `f2f10ed` |
| T6 | S7, S8, S10 | Contador en el panel izquierdo | `f2f10ed` |
| T7 | S2, S10 | Bloque de umbrales en Catalogo | `f2f10ed` |
| T8 | S1-S10 | Contratos y README que hoy niegan el umbral | `f2f10ed`, y los documentos en el commit de esta unidad |

El arreglo del rechazo `9bfd3e3` completa T2 y T4 (L7); los cuatro commits estan en
L8.

## Log

L1 (2025-12-14, usuario, literal): "bien pa ahora quiero hacer el siguiente cambio. Notificaciones cuando haya stock bajo y un filtro de stock bajo tambien en inventario. explora el proyecto, cerramos cabos sueltos y vemos como implementarlo. Quiero que la nitifacion sea como cuando hay alguna accion en entransferencias, ahi en el panel izquierdo."

L2 (2025-12-14, usuario): umbral "configurable por almcaen/admin" para las dos clases; se compara contra "existing (lo fisico)"; "Un par de umbrales global"; se edita "dentro de catalogo creamos una seccion para esto"; alcance "Solo el badge y el filtro"; ubicaciones "Solo la sucursal del usuario logueado"; y ante la asimetria del contador eligio "A)".

L3 (2025-12-14, usuario): "recuerda que cada sucursal ya tiene su pantalla de inventario, sobre eso tenemos que trabajar". El trabajo no crea pantallas: se suma a la existente.

L4 (2025-12-14, hallazgo de exploracion, evidencia): hoy no existe ningun concepto de umbral en el repositorio; `apps/api/docs/inventory-api.md` y `apps/web/README.md` lo declaran ausente. El stock vive en `inventory_balances` con `available` generado como `existing - reserved`. El contador de Transferencias es `GET /api/transfers/counts` mas un badge en `apps/web/src/app/shell.tsx`, sin persistencia.

L5 (2025-12-14, entorno): la base de desarrollo se reinstalo limpia con `cmd/importer` (3 ubicaciones, 95 baterias con saldo 0, cuenta administrador). Las pruebas crean sus propios datos.

L6 (2025-12-14, verificador independiente, veredicto): siete de siete PASS sobre el candidato terminado. Incluye una corrida contra el binario real que probo que el contador se sirve: `GET /api/inventory/low-stock/counts` responde 401 en su ruta real sin sesion y 404 en una ruta mal escrita, asi que la ruta existe, esta montada, y no la esta contestando el 404 de la composicion.

L7 (2025-12-14, defecto encontrado y corregido, evidencia): los dos contratos nuevos respondian 400 `invalid_request` a una sesion con cambio de contraseña pendiente, donde las lecturas vecinas responden 403 `password_change_required`. El preflight quedo en la misma posicion que la composicion le da —despues del 404 de ruta exacta y antes del metodo—, asi que las cuatro rutas responden identico: `/api/inventory` y `/api/inventory/metadata`, y los dos contratos nuevos (`apps/api/internal/httpapi/low_stock_settings.go:133`, `apps/api/internal/httpapi/low_stock_count.go:94`). Cada prueba lo juzga contra las dos vecinas en la misma sesion, nunca contra una forma escrita a mano (`apps/api/internal/httpapi/low_stock_settings_test.go:172`, `apps/api/internal/httpapi/low_stock_count_test.go:238`).

L8 (2025-12-14, commits): `60f299a` el par de umbrales; `8e623af` el filtro del listado y el contrato del contador; `9bfd3e3` el arreglo del rechazo; `f2f10ed` el filtro, el contador y el bloque de umbrales del frontend.

L9 (2025-12-14, verificacion de cierre): gate completo sobre el arbol final. La suite Go entera paso en 495 s (`make test-pg`, exit 0). La suite web paso con 5.867 pruebas. El e2e dio un rojo en la primera corrida de cierre: `e2e/warranty/dispatch-requires-loan.spec.ts:38` no encontro en 15 s el aviso de que el caso salio de la sucursal. No se reprodujo aislado (5 verdes en 3 s) ni en una segunda corrida completa (177 verdes en 2m26s), asi que se registra como intermitente y no como verde: cada montaje de pantalla ahora emite una lectura mas para el contador de stock bajo, y eso puede estrechar los margenes del suite. Los documentos de esta unidad estan en `8f79295`.
