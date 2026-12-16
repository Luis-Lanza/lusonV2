# Rediseño visual del Catálogo del Almacén (`#/catalogo`)

Estado: exploración registrada; pendiente la elección de diseño y la implementación.
Alcance: las cuatro pantallas de «Catálogo» del almacén —Precios, Baterías, Otros productos y Proveedores—, con la disciplina de `design-taste-frontend` sobre `design/system.md`. «Motivos de caja» queda fuera de este rediseño.

## Specs

S1. Pedido del humano, verbatim: «si te pones al dia con los redisenios de UI, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a "catalogo" en el almacen. Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se puede mejorar para tener UX UI, ten en cuenta que en "catalogo" va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso. Entonces exploremos ingresos y veamos como esta organizado "catalogo" en el almacen primero»

S2. Decisión de alcance del humano, verbatim: «Solo las 4 pantallas de catálogo» — Precios, Baterías, Otros productos y Proveedores. «Motivos de caja» (la quinta solapa de la sección) queda fuera de este rediseño porque ya tiene un rediseño propio implementado (`design/caja-motivos-admin`).

S3. Requisito de escala del catálogo (pedido del humano, verbatim): «en "catalogo" va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso». La interfaz debe estar optimizada para 50–100+ baterías.

S4. Evaluación de modales/drawers y mejora UX/UI (pedido del humano, verbatim): «Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se puede mejorar para tener UX UI». El diseño se hace con la skill `design-taste-frontend` (pedido, verbatim: «con la skill /skill:design-taste-frontend»).

S5. Seguir el sistema de diseño existente (`design/system.md`, al día) y la familia de rediseños existente (`design/catalog-prices`, `design/caja-motivos-admin`, `odd/tasks/ingresos-almacen-redisenio-visual.md`, `odd/tasks/ajustes-almacen-redisenio-visual.md`).

## Tasks

- T1 · S1-S5 · autorar los artboards y `design.json` en `design/catalogo-almacen/` para las cuatro pantallas de «Catálogo» — done · route: design-writer — commits: 267a3d9, 98aced7 (el commit de diseño supera ~400 líneas autorales: límite de porciones registrado; entrega a definir al publicar)
- T2a · S1-S5 · soporte API aditivo: `page_size` hasta 100 en los endpoints del catálogo, filtros `search`/`estado` y paginación en proveedores · route: gentle-ai-worker — commit: pendiente
- T2b · S1-S5 · rediseño de Precios + Umbrales (drawer de edición, filtros, page size hasta 100) · route: gentle-ai-worker — commit: pendiente
- T2c · S1-S5 · Baterías (drawer de alta/edición, modal de retiro, filtros marca/capacidad, page size hasta 100, estado vacío) · route: gentle-ai-worker — commit: pendiente
- T2d · S1-S5 · Otros productos (drawer con campos dinámicos, modal de archivo, page size hasta 100) · route: gentle-ai-worker — commit: pendiente
- T2e · S1-S5 · Proveedores (tabla filtrable, drawer de alta/edición, modal de retiro, `OfferEditor` en drawer con búsqueda y paginación) · route: gentle-ai-worker — commit: pendiente
- T3 · S1-S5 · verificación visual (escritorio y 390px) y actualización de documentos · route: gentle-ai-worker — commit: pendiente

## Log

L1 (pedido del humano, verbatim): «si te pones al dia con los redisenios de UI, pero ahora quiero rediseniar de nuevo con la skill /skill:design-taste-frontend, todas las pantallas correspondientes a "catalogo" en el almacen. Y tambien valorar si hay pantallas que pueden convertirse en modal, algo que se pueda mejorar para tener UX UI, ten en cuenta que en "catalogo" va haber de muchisimas baterias como ser 100 o 50 asi que la interfaz tiene que estar optimizada para eso. Entonces exploremos ingresos y veamos como esta organizado "catalogo" en el almacen primero»

L2 (decisión de alcance del humano, verbatim): «Solo las 4 pantallas de catálogo» — Precios, Baterías, Otros productos y Proveedores; «Motivos de caja» queda fuera por tener ya un rediseño implementado propio.

L3 (exploración registrada): rutas en `apps/web/src/app/routes.ts:11` (tipo de ruta `{ section: 'catalog'; screen?: 'prices' | 'batteries' | 'other-products' | 'suppliers' }`) y `apps/web/src/app/routes.ts:157-175` (`#/catalogo` abre Precios; `#/catalogo/baterias`, `#/catalogo/otros-productos`, `#/catalogo/proveedores`), todas con audiencia `warehouse` y `component: CatalogScreen`. Registro y solapas en `apps/web/src/app/screens.tsx:78-124` (`CatalogScreens`): las cuatro solapas hasheadas más «Motivos de caja» como solapa local (`CashCategories`, sin hash publicado); `CatalogScreen` monta el conjunto bajo `CatalogSectionBoundary`. Pantallas en `apps/web/src/features/catalog/`: `CatalogPrices.tsx` (467 líneas), `CatalogBatteries.tsx` (362), `CatalogOtherProducts.tsx` (400), `CatalogSuppliers.tsx` (519), más `CatalogThresholds.tsx` (167) embebido en Precios (`CatalogPrices.tsx:5,465`). Estilos compartidos en `apps/web/src/shared/catalog-prices.css` (121 líneas, importado también por `wholesale/ui.tsx` y `closing/CashCategories.tsx`). Artefactos de diseño existentes: `design/catalog-prices/` cubre solo Precios (3 artboards y `design.json`), `design/caja-motivos-admin/` cubre Motivos de caja; no hay artboards para Baterías, Otros productos, Proveedores ni Umbrales. `design/system.md` está al día pero registra `apps/web/src/catalog-prices.css` con 116 líneas (ruta sin `shared/` y deriva de líneas 116→121 frente a `apps/web/src/shared/catalog-prices.css`). Endpoints por pantalla: Precios lee `/api/catalog/prices` (con `kind`, `page`, `page_size`; `catalogBatteriesAPI` usa la misma lectura filtrada `kind=battery` y escrituras `/api/catalog/batteries`); Baterías CRUD `/api/catalog/batteries`; Otros productos CRUD `/api/catalog/other-products`; Proveedores CRUD `/api/suppliers` y sus ofertas `/api/suppliers/:id/offers`, y el catálogo del proveedor `/api/suppliers/catalog` sin parámetro `page`.

L4 (aprobación del humano, verbatim, tras la revisión del artboard de Proveedores): «Ahora sí, implementar todo».
