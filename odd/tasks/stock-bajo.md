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
| T1 | S1, S3 | Migracion con la tabla de umbrales globales | commit 1 |
| T2 | S2, S10 | Lectura y escritura de umbrales, autoridad de administracion | commit 1 |
| T3 | S4, S5, S6 | Predicado de stock bajo y parametro de filtro en la consulta de inventario | commit 2 |
| T4 | S7, S8 | Endpoint de conteo de la ubicacion asignada | commit 2 |
| T5 | S5 | Filtro en la pantalla de inventario | commit 3 |
| T6 | S7, S8, S10 | Contador en el panel izquierdo | commit 3 |
| T7 | S2, S10 | Bloque de umbrales en Catalogo | commit 3 |
| T8 | S1-S10 | Contratos y README que hoy niegan el umbral | commit 3 |

## Log

L1 (2025-12-14, usuario, literal): "bien pa ahora quiero hacer el siguiente cambio. Notificaciones cuando haya stock bajo y un filtro de stock bajo tambien en inventario. explora el proyecto, cerramos cabos sueltos y vemos como implementarlo. Quiero que la nitifacion sea como cuando hay alguna accion en entransferencias, ahi en el panel izquierdo."

L2 (2025-12-14, usuario): umbral "configurable por almcaen/admin" para las dos clases; se compara contra "existing (lo fisico)"; "Un par de umbrales global"; se edita "dentro de catalogo creamos una seccion para esto"; alcance "Solo el badge y el filtro"; ubicaciones "Solo la sucursal del usuario logueado"; y ante la asimetria del contador eligio "A)".

L3 (2025-12-14, usuario): "recuerda que cada sucursal ya tiene su pantalla de inventario, sobre eso tenemos que trabajar". El trabajo no crea pantallas: se suma a la existente.

L4 (2025-12-14, hallazgo de exploracion, evidencia): hoy no existe ningun concepto de umbral en el repositorio; `apps/api/docs/inventory-api.md` y `apps/web/README.md` lo declaran ausente. El stock vive en `inventory_balances` con `available` generado como `existing - reserved`. El contador de Transferencias es `GET /api/transfers/counts` mas un badge en `apps/web/src/app/shell.tsx`, sin persistencia.

L5 (2025-12-14, entorno): la base de desarrollo se reinstalo limpia con `cmd/importer` (3 ubicaciones, 95 baterias con saldo 0, cuenta administrador). Las pruebas crean sus propios datos.
