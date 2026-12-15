# Rediseño visual de Inventario (`#/inventario`)

Rediseño de la capa visual y de estructura UI de la pantalla de Inventario: jerarquía tipográfica,
espaciado, alineación y composición de filtros, métricas de stock y tabla, sin tocar datos ni lógica.
Brief adaptado del pedido del humano (S1) al stack real del proyecto (React 19 + Vite, CSS propio con
variables de tema, hash router) y a la skill `design-taste-frontend`.

## Specs

S1. Pedido del humano, verbatim:

> Usa la skill `design-taste-frontend` (Taste Skill) para rediseñar y refactorizar únicamente la capa
> visual y de estructura UI de la vista ubicada en `[RUTA_DEL_ARCHIVO_O_CARPETA, ej. src/pages/InventoryView.tsx]`.
>
> ### 1. Objetivo visual y UX
> - Mejora la jerarquía tipográfica, el espaciado, la alineación y la composición general de la pantalla.
> - [AÑADE AQUÍ TU OBJETIVO ESPECÍFICO, ej.: "Organiza los filtros, métricas clave y la tabla principal para que la información crítica se lea de un vistazo sin saturar la pantalla."]
> - Mantén el stack actual del proyecto (`[ej. React + Tailwind CSS]`) y respeta los tokens o variables de tema existentes si aplican.
>
> ### 2. Restricciones estrictas (NO TOCAR)
> - **Contratos de datos y endpoints:** No modifiques URLs, payloads, parámetros de consulta, nombres de propiedades de respuesta ni la lógica de fetching/mutación (`[ej. hooks de React Query, servicios en src/api/, etc.]`).
> - **Estado y lógica de negocio:** Conserva intactos los manejadores de eventos (`onClick`, `onSubmit`, validaciones, permisos/roles) y las firmas de `props` de los componentes que interactúan con el backend o el estado global.
> - **Rutas y navegación:** No cambies las rutas definidas ni los parámetros de URL (`params` / `searchParams`).
> - Si necesitas extraer subcomponentes visuales para limpiar el código, mantén toda la lógica conectada exactamente a los mismos estados y funciones originales.
>
> ### 3. Verificación obligatoria con Taste Skill
> - Levanta el servidor de desarrollo local (`[ej. http://localhost:5173/ruta-de-la-vista]`) y ejecuta la auditoría visual en escritorio (`1440px`), tableta (`768px`) y móvil (`390px`).
> - Corrige cualquier problema de desbordamiento horizontal, texto pegado a los bordes, solapamiento de botones o tablas rotas en móvil antes de finalizar.
> - Al terminar, muéstrame un resumen breve de los cambios visuales aplicados y confirma que los endpoints y flujos de datos permanecieron intactos.
>
> adaptemos esto al proyecto que tenemos, quiero hacer un redisenio

S2. La vista objetivo elegida por el humano es **Inventario**: `apps/web/src/app/inventory.tsx`
(componente `InventoryScreen`, ruta hash `#/inventario`), con sus estilos en
`apps/web/src/style.css` (bloques `.inventory-heading`, `.title-row`, `.location-tabs`,
`.mobile-location`, `.filters`, `.kind-filter`, `.filter-pair`, `.search-field`, `.formula`,
`.results`, `.table-scroll`, `.cards`, `.product-card`, `.variant*`, `.available`, `.badge`,
`.pager`, `.page-controls`, `.current-page`, `.creation-recovery`, `.transfer-cta`).

S3. Stack y sistema visual que se conservan: React 19 + Vite, CSS propio (sin utilidades Tailwind
nuevas), Inter, y las variables `:root` de `apps/web/src/style.css:3-14`: `--wine #7A1F3D`,
`--hover #5B162D`, `--tint #F5E8ED`, `--page #F8F6F4`, `--border #DED7DA`, `--muted #6B6267`,
base 14px. No se introduce violeta ni un acento nuevo fuera de esos tokens.

S4. Objetivo visual adaptado del pedido (lo que se entiende por «información crítica de un vistazo»):
los tres números de cada variante (existencias, reservadas, disponibles) se leen de un vistazo y tienen
jerarquía propia frente al nombre y el detalle; los filtros se agrupan en una franja coherente con
etiquetas visibles; el resultado (tabla en escritorio, tarjetas en móvil) es el bloque dominante de la
pantalla; la regla de cálculo y los mensajes de estado quedan subordinados sin competir con los datos.

S5. Estructuras de datos, contratos y lógica intocables: no cambian `apps/web/src/useInventory.ts`,
`domains/model.ts`, `shared/http.ts`, los parámetros de consulta (`location`, `kind`, `stock`, `brand`,
`polarity`, `search`, `page`, `size`), los manejadores (`state.change`, `state.retryInventory`,
`openCreation`, cambio de página), las firmas de `ScreenProps`/`Controller`/`Item`, ni las rutas de
`app/routes.ts`. Se permiten subcomponentes visuales dentro de `inventory.tsx` que reciben los mismos
datos y llaman a las mismas funciones. El texto visible que cubren los tests existentes se conserva.

S6. Aislamiento de estilos: los selectores compartidos de `style.css` (`.filters`, `.results`,
`.table-scroll`, `.cards`, `.variant`, `.pager`, `.page-controls`, `.message`, `.primary`, `.tag`,
`.creation-recovery`, `.transfer-cta`) los usan otras pantallas y **no se modifican**. Todo cambio
visual de Inventario se escribe en un archivo nuevo `apps/web/src/inventory.css`, con reglas
alcanzadas solo a través de un contenedor propio de la pantalla (p. ej. `.inventory-view …`), y se
importa desde `inventory.tsx`. `style.css` queda sin cambios.

S7. Subconjunto aplicable de `design-taste-frontend` a una pantalla interna de aplicación (la skill
está escrita para sitios/landing; su gate de héroe, secciones, fotografías y paleta «dealt» no aplica):
jerarquía tipográfica y una sola escala; un sistema (un botón primario, un radio por familia, un
look de filtros); bordes izquierdo y derecho iguales; objetivos táctiles de 44px en móvil; contraste
de texto; micro-interacción de hover/press en controles; nada de tarjetas que aparecen al scrollear,
nada torcido ni solapado; cero desbordamiento horizontal.

S8. Verificación obligatoria: la app se levanta con el harness real del repo
(`./scripts/test-e2e.sh`, que trae PostgreSQL efímero en Docker, el server Go con `local-trial` y Vite
con proxy `/api`) y se audita la vista autenticada en 1440x900, 768x1024 y 390x844 con evidencia de
capturas. Criterios de aceptación observables: `document.documentElement.scrollWidth <= innerWidth` en
las tres anchuras, sin texto pegado a los bordes, sin botones solapados y sin tabla rota o recortada en
móvil (en móvil la pantalla usa el layout de tarjetas existente).

## Tasks

- T1 · S7-S8 · e2e visual-audit spec (RED primero): `apps/web/e2e/inventory/visual-audit.spec.ts`
  inicia sesión con el harness, abre `#/inventario` en las tres anchuras, afirma
  `scrollWidth <= innerWidth`, que no hay controles fuera del viewport y guarda capturas por anchura ·
  hecho (RED observado: marker ausente a 1440; GREEN 5/5; commit 93df476)
- T2 · S4-S5 · estructura UI de `apps/web/src/app/inventory.tsx`: subcomponentes visuales con la misma
  lógica, contenedor `.inventory-view`, franja de métricas/encabezado y jerarquía de números en tabla y
  tarjetas, sin cambiar handlers ni firmas · hecho (commit a8e2dd9)
- T3 · S3, S6, S7 · `apps/web/src/inventory.css`: escala tipográfica, espaciado, alineación, filtros,
  tabla y tarjetas bajo `.inventory-view`, respetando los tokens `:root` · hecho (commit a8e2dd9)
- T4 · S8 · verificación completa: `npm --prefix apps/web test`, `lint`, `typecheck`, `build`,
  `./scripts/test-e2e.sh --grep visual-audit` con capturas revisadas a 1440/768/390, y commit por
  unidad de trabajo · hecho (vitest 5872/5872, lint 0 errores, typecheck/build ok, audit GREEN 5/5,
  capturas 1440/768/390 revisadas, spot check de re-corrida verde 5/5; commits 93df476, a8e2dd9)

## Log

- L1. Pedido del humano (verbatim): ver S1. Cierre: «adaptemos esto al proyecto que tenemos, quiero
  hacer un redisenio».
- L2. Decisión del humano: la vista a rediseñar es Inventario (`#/inventario`), elegida de la lista de
  candidatas que dio el explorer.
