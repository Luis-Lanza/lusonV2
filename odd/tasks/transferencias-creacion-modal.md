# Modal de creación de envío (`#/transferencias` → Crear envío)

Tercera vertical de la serie de rediseños de transferencias: el flujo de creación ("Crear envío")
pasa de sección en pantalla completa a un **modal** sobre el listado, rediseñado con el molde
aprobado. Datos, lógica y rutas intocables.

## Specs

S1. Pedido del humano, verbatim: «ahora sigamos rediseniando transferencias, cuando le damos a crear
envio [captura de la pantalla de creación con breadcrumb, volver, título y pestañas Baterías/Otros
productos] dale esto, quiero que mejor esto sea un modal y lo rediseniemos para que tenga mas
sentido que opinas». Opinión del orquestador, aceptada: modal grande que contiene todo el flujo
(~960px escritorio, hoja completa en móvil), no un mini-modal solo del paso de tipo.

S2. Alcance: el flujo de creación completo (`features/transfer/TransferCreation.tsx` y sus piezas de
presentación: paso de tipo, catálogo de origen paginado, carrito con cantidades, revisión) se
renderiza dentro de un diálogo (`role="dialog"`, etiquetado) superpuesto al listado de
transferencias, en lugar de la sección en pantalla completa actual. Pantallas de detalle, decisión,
despacho y recepción quedan **fuera de alcance**.

S3. Rutas intactas: componer ya hoy mantiene el hash `#/transferencias` (routes.ts:130-133, «the one
screen of the table whose frame is not a hash of its own»); el modal no agrega ni cambia rutas.
Cerrar (Esc, botón X, «Volver») regresa al listado. El borrador conservado (recovery) se comporta
igual que hoy: «Retomar revisión» abre el modal con la revisión recuperada.

S4. Accesibilidad y foco: diálogo etiquetado con su título, foco atrapado dentro mientras está
abierto y devuelto al disparador al cerrar, Esc cierra, el fondo es inerte para el flujo de foco.
Se reutiliza la maquinaria existente (`features/transfer/transferModalFocus.ts`) donde aplique.

S5. Lógica intocable: no cambian el carrito (`transferCart.ts`), el recovery (`transferRecovery.ts`),
el catálogo de origen (`sourceInventory.ts`), la API (`transferAPI.ts`), las firmas de props, los
manejadores de eventos ni los contratos de datos. Solo presentación y estructura de contenedor. Si
un test fija el contenedor de creación como sección en pantalla, se actualiza esa aserción con
cirugía mínima (cambio de producto ordenado, no ajuste para que pase).

S6. Diseño del modal (molde aprobado): tokens existentes (`--wine #7A1F3D`, `--hover #5B162D`,
`--tint #F5E8ED`, `--page #F8F6F4`, `--border #DED7DA`, `--muted #6B6267`), sin violeta ni acentos
nuevos. Encabezado del modal de una línea (título del paso + X), cuerpo denso con jerarquía de
pasos, pie con acción primaria; catálogo y carrito densos como la tabla aprobada; 44px táctil en
móvil, hoja completa en móvil con desplazamiento interno; cero desbordamiento del documento en las
tres anchuras. Reglas en un CSS nuevo `apps/web/src/features/transfer/transfer-creation-modal.css`
o bloque equivalente alcanzado solo por el contenedor del diálogo; `style.css` y los CSS de feature
existentes no se editan (las reglas ganan por especificidad).

S7. Verificación obligatoria: spec e2e nuevo `apps/web/e2e/transfers/creation-modal-audit.spec.ts`
siguiendo los specs existentes: sesión de Almacén, abre «Crear envío», afirma que el diálogo está
presente y etiquetado, que el documento no desborda (`scrollWidth <= innerWidth`) y que ningún
control queda recortado, a 1440x900 / 768x1024 / 390x844, con capturas por anchura en
`LUSON_E2E_OUTPUT_DIR`. RED primero (falla por la ausencia del diálogo), GREEN después.

S8. Verificación completa al cierre: `npx vitest run` (apps/web), `lint`, `typecheck`, `build`,
`./scripts/test-e2e.sh --grep 'visual-audit|creation-modal'` verde, capturas revisadas, commits por
unidad de trabajo en la rama de la serie.

## Tasks

- T1 · S7 · spec e2e de auditoría del modal de creación (RED primero) · hecho (RED: diálogo
  ausente en creation-modal-audit.spec.ts:78; GREEN 5/5, spot check exit 0)
- T2 · S2, S3, S4, S5 · contenedor de diálogo: `TransferCreation` se renderiza como modal (foco
  atrapado, Esc, X, «Volver», recovery intacto) · hecho; matiz: el shell monta la composición en
  lugar de la pantalla de transfers (routes.ts), así que el diálogo se superpone al frame de la
  entrada con el shell atenuado detrás — el listado no queda montado detrás del modal
- T3 · S6 · diseño visual del modal y sus pasos (tipo, catálogo, carrito, revisión) con el molde ·
  hecho (`transfer-creation-modal.css` nuevo, reglas prefijadas `main.inventory-main`, tokens
  existentes, hoja completa en móvil; vitest 5877/5877, lint, typecheck y build verdes; los 18
  specs e2e de transferencias pasan con el modal)
- T4 · S8 · verificación completa + commits · hecho (commits 5f1889c feat + docs, push a
  origin/feat/inventario-redisenio-visual)

## Log

- L1. Pedido del humano, verbatim: «perfecto pa, ahora sigamos rediseniando transferencias, cuando
  le damos a crear envio [captura] dale esto, quiero que mejor esto sea un modal y lo rediseniemos
  para que tenga mas sentido que opinas?». Opinión dada y aceptada: modal grande con todo el flujo.
