# Rediseño visual y de flujo de Ingresos al Almacén (`#/ingresos`)

Rediseño visual y de flujo de las pantallas de ingreso de mercadería al Almacén, con la disciplina de
`design-taste-frontend` y las reglas de `gentle-design` sobre `design/system.md`. Fase actual: solo
artboards en `design/ingresos-almacen/`; la implementación se planifica después de que el humano
apruebe una dirección.

## Specs

S1. Pedido del humano, verbatim: «si te pones al dia con los redisenios de UI, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a ingresos en el almacen.»

S2. Pedido del humano, verbatim: «Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se puede mejorar para tener UX UI, ten en cuenta que en ingresos va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso.»

S3. Decisión del humano registrada en la conversación: «Sí: índice + vista de carga dedicada (recomendada)» — `#/ingresos` = índice de ingresos filtrable; «Nuevo ingreso» abre una vista dedicada a pantalla completa de dos paneles (catálogo | documento) con alta rápida y confirmación en modal.

S4. Contexto de la decisión (pedido del humano, verbatim: «que me recomiendas y porque»): el ingreso de 50-100 baterías es una sesión de trabajo larga que necesita el ancho completo; el modal se reserva para tareas cortas —confirmación y alta rápida— y el índice es para consulta.

## Tasks

- T1 · S1, S2, S3, S4 · crear el documento ODD de la feature (`odd/tasks/ingresos-almacen-redisenio-visual.md`) · — 
- T2 · S1, S2, S3, S4 · autorar los artboards y `design.json` en `design/ingresos-almacen/` · —

## Log

L1 (2026-12-15, pedido del humano, verbatim): «si te pones al dia con los redisenios de UI, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a ingresos en el almacen. Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se puede mejorar para tener UX UI, ten en cuenta que en ingresos va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso.»

L2 (2026-12-15, decisión del humano a partir de «que me recomiendas y porque»): se recomienda y elige la opción 2, «Sí: índice + vista de carga dedicada (recomendada)»: `#/ingresos` queda como índice de ingresos filtrable y «Nuevo ingreso» abre una vista dedicada a pantalla completa de dos paneles (catálogo | documento) con alta rápida y confirmación en modal. Razón: un ingreso de 50-100 baterías es una sesión larga que necesita ancho completo; el modal se reserva para tareas cortas (confirmación y alta rápida) y el índice es para consulta.

L3 (2026-12-15, diseño): se autoran `design/ingresos-almacen/design.json` y seis artboards en `design/ingresos-almacen/` — `01-indice-ingresos.html` (índice filtrable), `02-carga-documento.html` (dirección A, mesa de dos paneles), `03-carga-teclado.html` (dirección B, command-first), `04-confirmar-ingreso.html` (confirmación en modal con error de líneas), `05-detalle-y-reversion.html` (detalle y contra-asiento como dos estados del mismo modal) y `06-angosto-carga.html` (carga a 390 px) —, con `feature` apuntando a este documento. Queda pendiente la aprobación del humano antes de planificar la implementación.
