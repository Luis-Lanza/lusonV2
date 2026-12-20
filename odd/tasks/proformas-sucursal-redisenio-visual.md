# Rediseño visual de Proformas e Historial de proformas (sucursal)

Estado: exploración completa (mapa en L2), diseño abierto. Alcance: las pantallas de sucursal `#/proformas` (el mostrador que arma y emite la cotización) e `#/proformas/historial` (lista, detalle y anulación). El papel/PDF queda intacto.

## Specs

S1. Alcance de sucursal, verbatim del humano: «todas las pantallas correspondientes a "proformos e historial de proformas" en la sucursal». Son `#/proformas` e `#/proformas/historial`. El modo almacén de los mismos componentes (`warehouse=true`) debe seguir funcionando y con su suite verde, pero no se rediseña en este feature.

S2. Método, verbatim: «quiero rediseniar de nuevo con la skill /skill:design-taste-frontend». Se dibujan primero direcciones distintas en `design/proformas-sucursal/` sobre `design/system.md`; ninguna implementación toca código de la app hasta que el humano elija una dirección. Las demás quedan alternativas.

S3. Modales y overlays, verbatim: «Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se pueda mejorar para tener UX UI». Las direcciones y un tablero de estados superpuestos evalúan explícitamente qué bloques de hoy pasan a modal o drawer —selector de catálogo, detalle del historial, anulación con motivo y nota, confirmación de emisión— y cuáles se quedan en la página, con su razón.

S4. Escala 50–100 baterías, verbatim: «en "proformos e historial de proformas" va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso». Catálogo con cientos de variantes, documento de hasta 190 líneas (límite de dominio vigente) y páginas de 10/25/50 en el historial.

S5. Papel intacto, verbatim: «los pdfs no los toquemos!». No se toca `apps/api/internal/proforma/`, `apps/api/internal/paper/`, `design/proformas/04-proforma-a4.html`, ni el endpoint `GET /api/proformas/{id}/proforma.pdf`; el enlace «Descargar PDF» y la conducta de descarga quedan como están.

S6. Los artboards usan sólo tokens y reglas de `design/system.md`, son autocontenidos (CSS, JS y SVG inline; fuentes del sistema; ninguna URL externa), con contenido realista en español y a 1440 y a 390.

S7. Dirección elegida (L4), verbatim: «01 · Tabla densa con rail». Se implementa `design/proformas-sucursal/01-tabla-densa-con-rail.html` para `#/proformas` de sucursal: catálogo en tabla densa (filas ~44 px, búsqueda, filtro por tipo con contadores sobre todo el catálogo, pager 25/50/100) y la cotización en rail sticky de 400 px (líneas en scroll para documentos de hasta 190 líneas, cliente, validez 1–365 días, emisión y estado emitido con número y «Descargar PDF»). Las direcciones 02 y 03 quedan alternativas y no se implementan.

S8. Contrato de catálogo (L4), verbatim: «Sí: kind + contadores + page_size 25/50/100». Cambio aditivo en `GET /api/proformas/catalog`: parámetro `kind` (`battery|other`), contadores por tipo sobre todo el catálogo, y `page_size` que acepta 100 además de los 10/25/50 ya publicados (no se quita ninguno); documentado en `apps/api/docs/proformas.md`. La pantalla pagina de 25 en 25, 50 o 100.

S9. Overlays (L4), verbatim: «Drawer detalle + modal anular y emitir». El detalle de `#/proformas/historial` pasa a drawer lateral con `shared/ui/Drawer`; la anulación (motivo 1–200 + nota ≤500) y la confirmación de emisión se confirman en `shared/ui/ConfirmModal`; el resto queda en la página.

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 | — | parent (tracking): este documento + espejo Engram + todo | en este documento |
| T2 | S2, S3, S4, S5, S6 | writer `gentle-ai-worker`: direcciones 01–03, 04 estados superpuestos, 05 angosto 390, `design.json` en `design/proformas-sucursal/` | commit de diseño (ver abajo) |
| T3a | S8, S5 | writer `gentle-ai-worker`: API aditiva del catálogo (`kind`, contadores por tipo, `page_size` 100) + docs + tests Go; papel/PDF intacto | pendiente |
| T3b | S7, S9, S1–S4, S6 | writer `gentle-ai-worker`: pantallas de sucursal — mostrador con tabla densa + rail, drawer de detalle, modales de anulación y emisión; tests web y e2e | pendiente (depende de T3a) |
| T4 | S1–S9 | verificación + cierre | pendiente |

## Log

L1 (pedido original del humano, verbatim): «si te pones al dia con los redisenios de UI, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a "proformos e historial de proformas" en la sucursal. Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se pueda mejorar para tener UX UI, ten en cuenta que en "proformos e historial de proformas" va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso. Entonces exploremos y veamos como esta organizado "proformos e historial de proformas" en el sucursal primero. los pdfs no los toquemos!»

L2 (mapa explorado el 2026-12-20, read-only). Rutas `apps/web/src/app/routes.ts:210-220`; montaje `apps/web/src/app/screens.tsx:152-162`; pantalla `apps/web/src/features/proformas/ui.tsx` (525 líneas) con panel de catálogo + rail sticky de 380 px, y `ProformaHistory.tsx` (389 líneas) con panel de lista + aside de detalle de 380 px y fieldset de anulación inline; `proformas.css` 238 líneas, media ≤1100 y ≤767. Overlays existentes `shared/ui/Drawer.tsx`, `ConfirmModal.tsx` ya usados en POS, historial de ventas, catálogo, rendiciones y caja; estas dos pantallas no los usan. Datos: `GET/POST /api/proformas`, `GET /api/proformas/{id}`, `POST /api/proformas/{id}/void`, `GET /api/proformas/catalog` (paginado en servidor, una página por pedido; las solapas de tipo filtran sólo la página actual en el cliente, `ui.tsx:162-168`), historial con búsqueda/filtro/paginación en servidor (`ProformaHistory.tsx:95-118`); página 10/25/50 (default 25), 190 líneas máximo, validez 1–365 días (default 15), motivo de anulación 1–200. Papel: `apps/api/internal/proforma/render.go`, `internal/paper/paper.go`, `internal/httpapi/proformas.go:842-905,1059-1129`. Diseño previo: `design/proformas/` (elegido `01-mostrador-con-rail.html`, implementado 2026-12-07) y `odd/tasks/proformas.md` T1–T10 cerradas. Pruebas: `Proformas.test.tsx`, `ProformaHistory.test.tsx`, `proformasAPI.test.ts`, `proformasModel.test.ts`; e2e `apps/web/e2e/proformas/{branch-quote,warehouse-quote,void-keeps-the-paper,not-a-sale,refusals,layout-767}.spec.ts`.

L4 (decisiones del humano el 2026-12-20, verbatim, y lo que fijan). Dirección: «01 · Tabla densa con rail» — se implementa `design/proformas-sucursal/01-tabla-densa-con-rail.html` (S7); 02 y 03 quedan alternativas. Contrato de catálogo: «Sí: kind + contadores + page_size 25/50/100» — cambio aditivo en `GET /api/proformas/catalog` con `kind`, contadores por tipo sobre todo el catálogo y `page_size` que suma 100 a los 10/25/50 vigentes (S8). Overlays: «Drawer detalle + modal anular y emitir» — detalle del historial en drawer, anulación y confirmación de emisión en `ConfirmModal` (S9). El papel/PDF sigue intacto (S5).

L3 (T2, artboards de dirección entregados el 2026-12-20 en `design/proformas-sucursal/`). Tres direcciones estructuralmente distintas para `#/proformas` a 1440 px: `01-tabla-densa-con-rail.html` (catálogo en tabla densa y cotización en rail de 400 px), `02-documento-en-hoja-con-cargador.html` (banda de catálogo arriba y documento de la proforma a todo el ancho como planilla) y `03-documento-con-cajon-de-catalogo.html` (documento central y catálogo en cajón lateral de 480 px); cada una con filtro por tipo y contadores sobre todo el catálogo (propuesta de contrato: `kind` y `page_size` 25/50/100 frente al 10/25/50 actual), búsqueda, proforma de 64 líneas de ejemplo (límite 190), cliente, validez 1–365 (15 por defecto), emisión y estado emitido con número y «Descargar PDF». El tablero `04-estados-superpuestos.html` reúne la familia de overlays (selector de catálogo y detalle del historial en drawer, anulación con motivo 1–200 y nota ≤500 y confirmación de emisión en modal, resultado emitido), la decisión S3 explícita de qué bloque pasa a overlay y cuál se queda en la página, la pantalla `#/proformas/historial` con búsqueda/estado/pager 10/25/50 y los estados vacíos, de carga y de error; `05-angosto-390.html` da las versiones angostas del mostrador y el historial en una columna. `design/proformas-sucursal/design.json` lista los cinco artboards; el papel/PDF queda intacto (S5). Queda abierta la elección humana de dirección para T3.
