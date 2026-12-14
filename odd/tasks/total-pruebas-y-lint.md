# Total de la venta, pruebas sincronizadas y avisos del linter

Tres deudas que el dueño aprobó juntas: el total de una venta guardada dejó de juzgarse, dos
pruebas del front consultan antes de que la pantalla pida sus datos, y el linter de `apps/web`
carga 318 avisos que el proyecto decidió visibles pero no bloqueantes.

## Specs

S1. El total de la venta se juzga también cuando se tocan sus renglones, no sólo al crear el
documento. Pedido del dueño, verbatim: «El total de la venta sigue juzgándose sólo al crear el
documento. Si le agregás un renglón a una venta guardada, las series ya no se pueden saltear pero
el total puede quedar desactualizado. Se cierra igual que hoy si querés.» La forma es la de
`apps/api/migrations/092_sale_line_units_door.sql`: la regla una sola vez, alcanzable desde la
cabecera y desde sus renglones, con el rechazo y el mensaje que ya existen. La venta guardada
sigue siendo intocable: el cambio de renglones se rechaza, no se recalcula.

S2. Las dos pruebas que consultan antes de que la pantalla pida sus datos dejan de depender del
tiempo y son verdes en cualquier orden. Pedido, verbatim: «Deuda latente que no toqué:
TransferDispatch.test.tsx:434 tiene el mismo vicio de sincronización y falla si la suite corre en
orden aleatorio (CI no lo hace).» La segunda es `apps/web/src/App.test.tsx:2805`, que falló una de
cinco corridas completas. Se arregla la prueba, nunca la pantalla: el producto no cambia.

S3. Los 318 avisos del linter se corrigen por familia de regla, hasta cero. Pedido, verbatim: «Y
quedan 318 warnings de lint, 101 de dependencias de hooks, en warn por decisión del proyecto.» No
se sube ni se baja la severidad de ninguna regla, no se silencia ninguna, no se edita
`apps/web/biome.jsonc` ni el script de lint, y ningún test, typecheck, build ni e2e cambia de
resultado.

## Tasks

T1 | S1 | gentle-ai-worker | migración 093, su prueba y los fixtures que esquivan las puertas de la regla | commit 1
T2 | S2 | gentle-ai-worker | TransferDispatch.test.tsx, App.test.tsx | commit 2
T3 | S3 | gentle-ai-worker | avisos mecánicos: noUnusedImports 5, noUnusedVariables 5, useImportType 2, noUnusedFunctionParameters 10, noImplicitAnyLet 6, noIdenticalTestTitle 1, noExportsInTest 7, noComponentHookFactories 10, useIterableCallbackReturn 13 | commit 3
T4 | S3 | gentle-ai-worker | accesibilidad y estilos: useButtonType 28, useSemanticElements 24, useAriaPropsSupportedByRole 23, noImportantStyles 14, noArrayIndexKey 1, a11y/noStaticElementInteractions 1, a11y/useKeyWithClickEvents 1 | commit 4
T5 | S3 | gentle-ai-worker | noVoidTypeReturn 66 | commit 5
T6 | S3 | gentle-ai-worker | useExhaustiveDependencies 101, por pantalla, con prueba de que no cambia cuándo se piden los datos | commits 6 en adelante

## Log

L1 (dueño, verbatim): «arreglamos los 3 pa»

L0 (dueño, verbatim, el mensaje que los aprueba): los tres textos citados en S1, S2 y S3.

L2 (padre, corrección de diagnóstico): el rojo de CI era `noRedeclare` en
`apps/web/src/features/catalog/CatalogThresholds.tsx`, no `useInventory.ts`; `useExhaustiveDependencies`
está en `warn` por decisión del proyecto en `apps/web/biome.jsonc`, así que sus 101 avisos nunca
fueron el rojo. Corregido en `cc0326b`.

L3 (padre, alcance): el conteo de avisos por familia es el que emite
`npx biome lint src --max-diagnostics=2000`, 318 en total, y se toma como el objetivo de S3.

L4 (padre, extensión de S2): el mismo vicio apareció una tercera vez en `apps/web/src/App.test.tsx:2747` y una cuarta, sensible a la carga y no al orden, en `apps/web/src/features/wholesale/WholesaleSale.test.tsx:277`, donde el ayudante espera una lectura y la consulta siguiente lee el contenido de otra. Se corrigen los cuatro casos: la prueba espera el hecho que afirma, el producto no cambia.

L5 (padre, excepción de S3, aceptada): S3 queda en 14 avisos, no en cero, por decisión del dueño implícita en su propia regla de que nada deba debilitarse. Trece `noImportantStyles` son la garantía que hace ganar `@media (prefers-reduced-motion: reduce)` sobre cualquier regla de componente (`warehouse-transfer-audit.css`, `warehouse-warranty.css`, `warranty-cases.css`) y el guarda `[hidden] { display: none !important }` de `style.css`, que sin él pierde contra reglas de layout y reaparece lo oculto. El decimocuarto es `useSemanticElements` en el formulario de corrección de la caja (`Cash.tsx:615`): un `fieldset` no puede enviar el formulario, y el visible sería perder el submit con Enter. El único `!important` que era un selector que no ganaba por especificidad se arregló como tal (`TransferUnifiedReconciliation.css`, `.unified-body .unified-check`). Reabrir la excepción exige una configuración por archivo en `apps/web/biome.jsonc`, que no se tocó.

L6 (padre, incidente de T6a): la primera pasada del escritor de T6a quedó hecha y sin evidencia por un corte de sesión, y la verificación independiente devolvió FAIL con dos defectos que introdujo: una condición debilitada que descartaba consulta y selección en un cambio de época (`useTransfers.ts:168`) y un objeto literal nuevo en cada render dentro de la lista de dependencias de un efecto que reportaba al padre (`TransferDetail.tsx:192`), que era un bucle infinito de renders que colgaba tres archivos de la suite. Corregidos y con prueba de regresión; el commit del corte (`62884fd`) ya los lleva corregidos y verificados.

L7 (padre, cierre): los 101 avisos de `useExhaustiveDependencies` quedaron en cero sin silenciar nada y sin cambiar ninguna condición de efecto; suite web completa verde con orden fijo y en dos órdenes aleatorios; ciclo de navegador completo verde; el e2e intermitente ya registrado en `odd/tasks/stock-bajo.md:61` (`dispatch-requires-loan.spec.ts:38`) se reprodujo una vez y volvió a verde dos veces aislado, por lo que sigue clasificado como intermitente y no como defecto de este corte. Corte total: 9 commits de trabajo sobre `master` (`35b3af8`…`b4f3ba0`).
