# Rediseño visual de todas las etapas de la transferencia

Tercera pieza de la serie de rediseños de UI (Inventario, listado de Transferencias, modal de creación). Ahora todas las etapas del ciclo de una transferencia, con la disciplina de taste de design-taste-frontend. Solo capa visual y de estructura UI; datos, lógica, contratos, rutas y textos fijados por tests quedan intocables.

## Specs

S1. Pedido del humano, verbatim: «si te pones al dia con los redisenios de UI, si te fijas en trasnferencias hicimos un buen cambio, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las etapas de la transferencia, ya no solo la pantalla general».

S2. Alcance — todas las etapas del ciclo de transferencia, más allá del listado general y del shell del modal de creación (que ya tienen su rediseño y quedan fuera de alcance):
- detalle por estado (pendiente, aprobada, en tránsito, recibida, cerrada) y línea de actividad (`TransferDetail`, `TransferActivity`);
- decisión de aprobación/rechazo y banda de acciones pendientes (`TransferDecision`, `TransferActionSummary`);
- despacho y acta de despacho (`TransferDispatch`, `TransferDispatchAct`);
- recepción: conteo, vista previa y confirmación (`TransferReceipt`);
- revisión de creación (`TransferReview`);
- cancelación (`TransferCancellation`);
- reconciliación unificada y su historial (`TransferUnifiedReconciliation`, `TransferUnifiedReconciliationHistory`);
- auditoría de despachos del almacén (`WarehouseTransferAudit`).

S3. Stack y tokens que se conservan (mismo molde que Inventario y Transferencias): React 19 + Vite, CSS propio, Inter, variables `:root` de `apps/web/src/style.css:3-14` (`--wine #7A1F3D`, `--hover #5B162D`, `--tint #F5E8ED`, `--page #F8F6F4`, `--border #DED7DA`, `--muted #6B6267`), base 14px. Sin colores, fuentes, acentos ni tokens nuevos (nada de violeta ni acentos nuevos).

S4. Aislamiento de estilos: `apps/web/src/style.css`, `apps/web/src/inventory.css` y `apps/web/src/features/transfer/transfer-creation-modal.css` son de solo lectura y no se tocan. `apps/web/src/transfer-list.css` es de solo lectura salvo la corrección quirúrgica autorizada en L2 (recorte de columnas de la tabla de acciones pendientes a 768, recorte del paginador a 390 y legibilidad de la tabla de la lista a 390), que no cambia el diseño aprobado de escritorio. Cada etapa escribe sus reglas en su propio CSS de etapa (el archivo existente de la etapa o un archivo nuevo importado por su componente), con selectores anclados al contenedor de la etapa para que ganen por especificidad y no se filtren a otras pantallas. Un writer no edita reglas CSS de selectores de otra etapa dentro de un archivo compartido: en `transfer-detail.css` no se tocan reglas `.transfer-decision`, `.transfer-acta`, `.transfer-review`, `.transfer-dispatch`, `.transfer-receipt` ni `.transfer-cancellation`.

S5. Disciplina de taste (`/home/luis/.agents/skills/design-taste-frontend`): cada writer lee `SKILL.md` (house rules) y las referencias que apliquen de `references/system.md`, `references/layout-v4.md`, `references/motion.md`, `references/cards.md`, `references/copy.md`. Los planes de sitio del skill (hero, fotos, page types, `<html data-type>`, meta tags, escenas WebGL, `data-enter`, `.taste-skill/build.json`, scripts de gate) no aplican a pantallas internas de producto: aplica la disciplina — un solo sistema, bordes iguales, datos reales en pantalla, copy llano en el español del producto, contenido crítico arriba, una acción primaria por etapa, sin secciones que compitan con la tarea, micro-interacciones silenciosas (lift 2px en hover, press en click), `prefers-reduced-motion` respetado, cero slop.

S6. Jerarquía por etapa: el sujeto de cada etapa es la decisión o el dato que la persona vino a ver o hacer. Estado de la transferencia y recorrido (origen → destino) legibles de un vistazo arriba; metadatos (fechas, ids, montos secundarios) como contexto; totales y contadores con cifras tabulares; una acción primaria visible por etapa; en móvil la acción primaria queda alcanzable sin scroll horizontal. Blancos táctiles de 44px en móvil. Sin desbordamiento horizontal ni controles recortados en 1440, 768 y 390.

S7. Contrato de marcadores y auditoría visual: cada raíz de etapa lleva `data-transfer-stage="<nombre>"`, con nombres `detail`, `activity`, `decision`, `actions`, `dispatch`, `acta`, `receipt`, `review`, `cancellation`, `reconciliation`, `reconciliation-history`, `audit`. Se agrega un spec e2e de auditoría visual de etapas en `apps/web/e2e/transfers/stage-audit.spec.ts` que, reutilizando el harness y las sesiones existentes de `apps/web/e2e/transfers/`, abre cada etapa alcanzable por rol, verifica a 1440x900, 768x1024 y 390x844 (marcador presente, `scrollWidth <= innerWidth`, ningún control recortado fuera del viewport) y guarda capturas por etapa y anchura en `LUSON_E2E_OUTPUT_DIR`. El título de los tests incluye `stage-audit` para que `--grep stage-audit` los seleccione. RED primero (falla porque los marcadores y la estructura nueva aún no existen), GREEN cuando las etapas están hechas. Las etapas que no sean alcanzables en e2e por su rol o su flujo se documentan en el spec con la razón; el resto se audita.

S8. Lógica y textos intocables: no cambian hooks, modelos, APIs, parámetros de consulta, manejadores de eventos, firmas de props ni exports consumidos por otras etapas (p. ej. `ReceiptTable`), rutas, roles/nombres accesibles ni los textos visibles que cubren tests existentes. Si un test falla por estructura visual (selector de clase, estilo), se ajusta solo la aserción estructural y se documenta como cambio visual; nunca se toca lógica para acomodar un test.

S9. Verificación por writer (TDD): RED observado antes de escribir (test/aserción nueva que falla por la ausencia del rediseño), GREEN después (`npx vitest run <archivos>` en `apps/web`, `npm run lint`, `npm run typecheck`). Reporta `<comando>: <resultado observado>` y qué `S#` cubrió. No correr formatters ni instalaciones de repo completo.

S10. Cierre y commits: al terminar todas las etapas, `cd apps/web && npx vitest run`, `npm run lint`, `npm run typecheck`, `npm run build`, y `./scripts/test-e2e.sh --grep stage-audit` en verde (desde la raíz), capturas revisadas. Commits por unidad de trabajo en la rama `feat/transfer-etapas-redisenio-visual`, ~400 líneas cambiadas por commit, tests y docs junto al comportamiento, mensaje Conventional Commit. Push, PR y merge quedan para el humano.

## Tasks

- T1 · S7 · spec e2e de auditoría visual de etapas (`apps/web/e2e/transfers/stage-audit.spec.ts`) en RED, con harness si hace falta · writer · commit pendiente
- T2 · S2, S3, S4, S5, S6, S8, S9 · rediseño del detalle por estado y su actividad (`TransferDetail`, `TransferActivity`, CSS de detalle/aprobada/tránsito/recibida) · writer · commit pendiente
- T3 · S2, S3, S4, S5, S6, S8, S9 · rediseño de decisión, banda de acciones pendientes y cancelación (`TransferDecision`, `TransferActionSummary`, `TransferCancellation`, CSS propios y `transfer-decision.css` nuevo si hace falta) · writer · commit pendiente
- T4 · S2, S3, S4, S5, S6, S8, S9 · rediseño de despacho y acta de despacho (`TransferDispatch`, `TransferDispatchAct`, `transfer-dispatch.css` y nuevo `transfer-acta.css` si hace falta) · writer · commit pendiente
- T5 · S2, S3, S4, S5, S6, S8, S9 · rediseño de recepción y revisión de creación (`TransferReceipt`, `TransferReview`, `transfer-receipt.css` y nuevo `transfer-review.css` si hace falta) · writer · commit pendiente
- T6 · S2, S3, S4, S5, S6, S8, S9 · rediseño de reconciliación unificada y su historial (`TransferUnifiedReconciliation`, `TransferUnifiedReconciliationHistory`, `TransferUnifiedReconciliation.css`) · writer · commit pendiente
- T7 · S2, S3, S4, S5, S6, S8, S9 · rediseño de la auditoría de despachos del almacén (`WarehouseTransferAudit`, `warehouse-transfer-audit.css`) · writer · commit pendiente
- T8 · S10 · cierre: verificación completa, e2e `stage-audit` en verde, commits por unidad y actualización del documento · orquestador · commit pendiente

## Log

L1 (2026-12-15, pedido del humano, verbatim): «si te pones al dia con los redisenios de UI, si te fijas en trasnferencias hicimos un buen cambio, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las etapas de la transferencia, ya no solo la pantalla general».

L2 (2026-12-15, decisión del orquestador a partir de la revisión visual de `stage-audit`): se autoriza una corrección quirúrgica en `apps/web/src/transfer-list.css` para dos defectos responsive observados en las capturas de la etapa `actions`: a 768 la tabla de acciones pendientes recorta las columnas UNIDADES/TU ACCIÓN/DETALLE (`.pending-results` con `overflow: hidden` y tabla de 7 columnas con `white-space: nowrap` sin relajar `th` ni `.transfer-cell-units`/`.transfer-cell-open`), y a 390 el paginador recorta «Página 1» y parte «Siguiente transferencias» (`.page-controls .current-page` sin `flex: 0 0 auto` y botones sin `white-space: nowrap`). El diseño de escritorio aprobado no cambia.

L3 (2026-12-15, a partir de la segunda revisión visual de las capturas de `stage-audit`): se amplía la corrección quirúrgica en `apps/web/src/transfer-list.css` para que a 390 px la tabla de transferencias (visible en la etapa `actions` y detrás del diálogo de revisión) no colapse columnas ni parta palabras a mitad («EN T RÁ NS IT O»): la lista debe seguir siendo legible a 390 sin cambiar el diseño aprobado de escritorio.
