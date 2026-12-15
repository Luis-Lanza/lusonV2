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


S11. Corrección del humano tras ver el modal vivo (L5): el fondo del modal no se borra — el listado
de transferencias queda montado detrás del diálogo (el shell deja de reemplazar la pantalla al
componer; `app/shell.tsx`/`app/screens.tsx` montan el listado con el modal superpuesto). El enlace
«Volver a transferencias» dentro del modal desaparece (lo cubren X, Esc y el cierre por fondo).
Clic en el fondo cierra el modal **por el mismo camino que X/Esc**: pasa por los guards de cierre
existentes (la cautela de descarte del carrito se respeta; nunca se pierde un borrador por un clic
fuera). La auditoría e2e (S7) suma la aserción de que el listado sigue presente en el DOM detrás
del diálogo.


S12. Pasada de densidad del modal (L6): el problema declarado por el humano no es la velocidad de
añadir a mano, sino el espacio y el scroll: con 26-50 variantes las dos columnas (catálogo y
carrito) son interminables. Cambios: filas de una sola línea (~32-36px) en catálogo y carrito
(nombre + polaridad en línea, disponible como cifra, qty estrecho, acción compacta); modal más
ancho (~1200px o 90% del viewport, manteniendo márgenes); encabezados de columna sticky y pie del
carrito sticky con el total («N líneas · M unidades»); buscador dentro del carrito que filtra las
líneas ya cargadas (estado de presentación, sin tocar el carrito ni la API); catálogo como tabla
densa del molde aprobado. El volumen del documento no desborda: el scroll vive dentro de las
columnas. Ningún handler, función de carrito ni firma cambia; si un test fija la estructura de
filas, se actualiza esa aserción con cirugía mínima.


S13. Corrección del régimen intermedio (L8): a anchos de 900-1200px las filas del carrito no se
superponen ni solapan: cada línea del carrito y del catálogo es una fila legible de una o dos
líneas sin colisión de texto. El diagnóstico se hace con estilos computados en un navegador real a
~1044x900 (conflicto con `.transfer-creation .creation-cart article`, `.creation-remove`,
`.creation-stepper` de style.css), la corrección es scoped al modal (sin editar style.css), y la
auditoría e2e suma una anchura intermedia para que el régimen tenga evidencia visual.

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
- T5 · S11 · el listado queda montado detrás del modal, fuera «Volver a transferencias», el clic
  en el fondo cierra por los guards de cierre · hecho
- T6 · S12 · densidad del modal: filas de una línea, modal ancho, sticky headers/total, buscador
  de carrito, catálogo denso · hecho
- T7 · S13 · corrección del régimen 900-1200px: filas sin superposición a ~1044px, anchura
  intermedia en la auditoría e2e · hecho (causa real: flex-shrink en Firefox/Zen aplastaba las
  líneas del carrito a su min-height; `flex-shrink:0` en los hijos del carrito + `display:contents`
  del workspace y `flex:1 1 0%` de la grilla para que el scroll viva en las columnas en ambos
  motores; reproducción RED en Zen real con 97 líneas; auditoría ahora a 1440/1044/768/390 con
  aserciones rowsCollided y cartScrolls; vitest 5882/5882 y audit exit 0 del orquestador) (modal ~1200px, filas ~36px, thead y pie del carrito sticky
  con «N líneas · M unidades», filtro de carrito presentacional; vitest 5882/5882 con corrida
  completa del orquestador, lint, typecheck y build verdes, audit e2e 5/5 con capturas con
  carrito poblado) (`CreationScreen` renderiza
  TransfersScreen + TransferCreation; audit e2e afirma listado montado detrás; clic de fondo pasa
  por changeFlow('back') = cautela de descarte respetada; vitest 5880/5880, lint, typecheck y
  build verdes, ambas auditorías verdes, spot check exit 0; 15 edits quirúrgicos de tests
  itemizados en el handoff)

## Log

- L1. Pedido del humano, verbatim: «perfecto pa, ahora sigamos rediseniando transferencias, cuando
  le damos a crear envio [captura] dale esto, quiero que mejor esto sea un modal y lo rediseniemos
  para que tenga mas sentido que opinas?». Opinión dada y aceptada: modal grande con todo el flujo.

- L5. Correcciones del humano tras probar el modal, verbatim: «porque se borra el fondo y el modal
  esta horrible, no debe haber ese boton de volve a transferencias y clickeando en el fondo
  deberia cerrarse». Reabre el contenedor (S11, T5): el fondo vacío venía del shell, que hoy
  reemplaza la pantalla de transfers al componer.

- L6. T5 verificado por el orquestador: captura 1440 revisada (listado atenuado detrás, modal sin
  enlace de vuelta), diff de screens.tsx y de tests quirúrgicos revisado, spot check de re-corrida
  verde (exit 0). Commits en la rama de la serie.

- L6. Pregunta del humano, verbatim: «el problema no es aniadir a mano que demora, el problema es
  como se ve en la UI, ocupa mucho espacio, mucho scroll? hay alguna manera de optimizarlo?».
  Reabre el diseño del modal (S12, T6).

- L7. T6 verificado por el orquestador: captura 1440 revisada (modal ancho, filas densas, pie
  sticky con total y acción), vitest completo propio 5882/5882 (el fallo transitorio del writer no
  se reprodujo) y audit e2e exit 0. Commit en la rama de la serie.

- L8. Corrección del humano con captura a ~1044px, verbatim: «? porque se ve asi? todo compacto».
  El régimen de 900-1200px (columnas con scroll interno) rompe las filas del carrito: texto
  superpuesto y solapado entre filas — conflicto entre las reglas legacy de `.transfer-creation` en
  style.css (291-301: article display:grid/padding/position, remove absolute, stepper min-width)
  y las reglas de fila compacta del modal, franja de viewport que ninguna captura del audit
  revisó. Reabre (S13, T7): reproducir a 1044x900, diagnosticar la cascada con estilos
  computados, corregir scoped, y sumar una anchura intermedia (~1044) a la auditoría e2e.
