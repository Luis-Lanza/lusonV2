# Rediseño visual de Transferencias (`#/transferencias`)

Segundo rediseño de la serie, con el mismo molde aprobado por el humano en Inventario (rama
`feat/inventario-redisenio-visual`, commits 93df476/a8e2dd9, push visto y aprobado: «ooh perfecto si
ya lo note»). Solo capa visual y de estructura UI de la pantalla de listado de transferencias;
datos, lógica y rutas intocables.

## Specs

S1. Objetivo del humano, verbatim: «ahora commit push y vamos con #/transferencias igual a hacer el
redisenio». «Igual» = el mismo molde de Inventario: jerarquía de datos de un vistazo, franja de
filtros con etiquetas visibles, encabezado en tarjeta con CTA, micro-interacciones hover/press,
44px en móvil, cero desbordamiento horizontal, tokens existentes, sin violeta ni acentos nuevos.

S2. La vista objetivo es el **listado** de transferencias: `apps/web/src/features/transfer/ui.tsx`
(`TransfersScreen`, ruta hash `#/transferencias`). La pantalla de detalle (`TransferDetail`,
`#/transferencias/:id`) y el flujo de creación (`TransferCreation`) quedan **fuera de alcance**;
si comparten CSS con el listado, no se tocan.

S3. Stack y tokens que se conservan: React 19 + Vite, CSS propio, Inter, variables `:root` de
`apps/web/src/style.css:3-14` (`--wine #7A1F3D`, `--hover #5B162D`, `--tint #F5E8ED`,
`--page #F8F6F4`, `--border #DED7DA`, `--muted #6B6267`), base 14px.

S4. Aislamiento de estilos igual que en Inventario: los selectores compartidos de `style.css`
(`.filters`, `.results`, `.table-scroll`, `.cards`, `.variant`, `.pager`, `.page-controls`,
`.message`, `.primary`, `.tag`, `.creation-recovery`, `.transfer-cta`) no se modifican. Todo cambio
visual del listado va en un CSS nuevo (p. ej. `apps/web/src/transfer-list.css`) alcanzado solo por
un contenedor propio de la pantalla (`.transfers-view …`), importado desde `ui.tsx`. Cualquier CSS
de feature que ya exista para transferencias (`features/transfer/*.css`) no se edita: las reglas
nuevas ganan por especificidad.

S5. Lógica intocable: no cambian los hooks/modelos de datos de transferencias, los parámetros de
consulta, los manejadores de eventos (`state.change`, abrir detalle, abrir creación, filtros), las
firmas de props, ni las rutas de `app/routes.ts`. Se permiten subcomponentes visuales dentro de
`ui.tsx` que reciben los mismos datos y llaman a las mismas funciones. Los textos visibles que
cubren tests existentes se conservan, salvo lo que S10 ordena quitar.

S6. Jerarquía objetivo (S1 aplicada al dominio de transferencias): el **estado de cada transferencia**
y su destino/origen se leen de un vistazo en la tabla (y en tarjetas si el móvil las usa); los
metadatos (fechas, ids, montos) quedan como contexto secundario; el CTA de creación y los filtros
siguen el molde de Inventario.

S7. Verificación obligatoria: spec e2e nuevo `apps/web/e2e/transfers/visual-audit.spec.ts` siguiendo
los specs existentes de `apps/web/e2e/transfers/`: sesión de Almacén del harness, `#/transferencias`
con datos, anchuras 1440x900 / 768x1024 / 390x844, aserciones `scrollWidth <= innerWidth`, ningún
control recortado fuera del viewport, marcador `.transfers-view` presente, y capturas por anchura en
`LUSON_E2E_OUTPUT_DIR`. RED primero (falla por el marcador ausente), GREEN después.

S8. Verificación completa al cierre: `npx vitest run` (apps/web), `lint`, `typecheck`, `build`,
`./scripts/test-e2e.sh --grep visual-audit` verde, capturas revisadas, commits por unidad de trabajo
en la misma rama de la serie.

S9. Pasada de densidad (corrección del humano, L3): el sujeto de la pantalla es el listado, no el
anuncio. El encabezado pasa a una fila compacta: título más pequeño, el contador de documentos junto
al título, CTA compacto; la banda de atención pasa a una sola fila (texto, chips y CTA en línea,
tipografía menor, paddings menores). La regla de Taste aplicada: el contenido crítico arriba, sin
sección que compita con la tabla ni espacio vertical desperdiciado, un solo sistema tipográfico,
sin jerarquía nueva (sin acentos nuevos, mismos tokens). Hecho (T5, commit 19d25b6).

S10. Corrección fina (L4): el CTA «Ver acciones pendientes» queda pegado al borde derecho de la
banda, sin elemento colgando a su derecha; el desplegable «Sobre los totales» desaparece por
decisión del humano; el enlace «Volver al inventario» desaparece por decisión del humano (la
navegación queda a cargo del shell lateral). Si una aserción de `TransferPending.test.tsx` (u otro
test) fija esos elementos, se actualiza esa aserción solamente, con el cambio de producto como
razón; es un cambio ordenado por el humano, no un ajuste para que un test pase.

## Tasks

- T1 · S7 · spec de auditoría visual de transfers (RED primero) · hecho (RED: marcador ausente a
  1440; GREEN 6/6 con las dos auditorías; capturas 1440/768/390)
- T2 · S1, S5, S6 · estructura UI de `features/transfer/ui.tsx`: contenedor `.transfers-view`,
  subcomponentes visuales si limpian el archivo, jerarquía de estado/destino en tabla y tarjetas,
  sin cambiar handlers ni firmas · hecho
- T3 · S1, S3, S4 · CSS nuevo de listado bajo `.transfers-view` con el molde visual de Inventario ·
  hecho (`apps/web/src/transfer-list.css`)
- T4 · S8 · verificación completa + commits · hecho (vitest 5872/5872, lint, typecheck y build
  verdes; spot check verde exit 0; commits b721a69 y 3d78fef, push a
  origin/feat/inventario-redisenio-visual)
- T5 · S9 · pasada de densidad: encabezado compacto de una línea y banda de atención de una fila,
  conservando todos los textos que cubren tests y el contrato de accesibilidad · hecho (solo CSS en
  `transfer-list.css`, DOM de R05-U2 intacto; encabezado ~90→~52px, banda ~220→~75px a 1440;
  commit 19d25b6)
- T6 · S10 · corrección fina de la banda y el encabezado: CTA «Ver acciones pendientes» pegado al
  borde derecho, sin desplegable «Sobre los totales», sin «Volver al inventario» · hecho (CSS +
  remoción real del botón del listado; 8 pins de App.test.tsx re-enrutados al nav del shell y 1
  ausencia, 1 pin de TransferPending.test.tsx a ausencia; vitest 5872/5872, lint, typecheck y build
  verdes, auditoría 6/6 y spot check exit 0; commit 98bb54f)

## Log

- L1. Pedido del humano, verbatim: «ahora commit push y vamos con #/transferencias igual a hacer el
  redisenio» (tras aprobar el rediseño de Inventario viendo el A/B en vivo).
- L2. El humano pidió bajar la instancia de demostración al terminar («no te olvides de bajar esta
  instancia del proyecto para que no quede consumiendo ram»): contenedor y servers eliminados y
  verificados con `ss -ltn`.
- L3. Corrección del humano tras ver el A/B con datos, verbatim: «esta demasiado grande esta
  advertencia de transferencias que requieren mi atencion, ademas el titulo arriba en trasnferencias
  igual ocupa muchisimo espacio!». Reabre el diseño de la banda de atención y del encabezado (S9, T5);
  el resto del rediseño queda aprobado.
- L4. Correcciones del humano tras la pasada de densidad, verbatim: «el boton de ver acciones
  pendientes debe estar totalmente a la derecha, y ese boton de sobre los totales que se despliega lo
  eliminemos no debe estar» y «si vemos todo queda mucho espacio arriba eso que dice transferencias y
  arriba dice Volver a inventario, ese boton de volver a inventario lo eliminemos tambien». Reabre el
  diseño de la banda y el encabezado (S10, T6).
