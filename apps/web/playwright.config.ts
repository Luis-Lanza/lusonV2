import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';
import { branchASession } from './e2e/warranty/sessions';

/**
 * The origin of the server the suite drives, stated once for every use of it: the browser's `baseURL`
 * here and the `origin` constant of `e2e/warranty/harness.ts`, which is what every spec's API context
 * and every second browser signs in on. `LUSON_E2E_ORIGIN` is the one input, and the default is the
 * address every documented local command uses, so a run that states nothing keeps working untouched.
 * `scripts/test-e2e.sh` states it for the server it starts itself, on a port it chose.
 */
export const origin = process.env.LUSON_E2E_ORIGIN?.trim() || 'http://127.0.0.1:8080';

/**
 * The end-to-end harness of the battery warranty vertical (S35). It drives a real browser against the
 * local server the operator already started: this config never boots, restarts or builds anything, so
 * `baseURL` is that running origin (see above) and there is no `webServer`.
 *
 * One worker, because every spec shares the one database the server is reading: two browsers arranging
 * sales and cases at once would race on the stock of a variant. Each spec arranges its own data with its
 * own unique serial, so the order never matters and no spec waits for another.
 *
 * `sesiones` signs each role in once — the server throttles ten logins per minute per address — and the
 * specs start from that cookie. What a failure leaves behind is meant to diagnose it: a trace and a
 * screenshot of the moment, both written outside the worktree so a red run never becomes an untracked
 * file in the change.
 */
export default defineConfig({
  testDir: './e2e',
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR ?? join(tmpdir(), 'luson-warranty-e2e-output'),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: origin,
    headless: true,
    viewport: { width: 1440, height: 960 },
    locale: 'es-BO',
    timezoneId: 'America/La_Paz',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    storageState: branchASession,
  },
  projects: [
    // El proyecto que abre las dos sesiones del run; ningún spec firma un login propio.
    { name: 'sesiones', testMatch: /auth\.setup\.ts/, use: { storageState: { cookies: [], origins: [] } } },
    // El piso de stock que todos los grupos dan por sentado, declarado una vez por corrida.
    { name: 'suministro', testMatch: /stock\.setup\.ts/, dependencies: ['sesiones'] },
    // Los flujos de la vertical de garantías, como el operador los hace: sobre la sucursal A.
    { name: 'garantías', testMatch: /warranty\/.*\.spec\.ts/, dependencies: ['suministro'] },
    // El acto de ajuste de la sucursal (S36), el mismo operador sobre su propio stock.
    { name: 'ajustes', testMatch: /adjustments\/.*\.spec\.ts/, dependencies: ['suministro'] },
    // El consolidado del Almacén (odd/tasks/metricas-consolidada.md): su dueño es un proyecto propio
    // porque la sesión que lo ejerce no es la de la sucursal, y el grupo de flujos corre sobre la A.
    // `metrics-consolidated/` se declara antes de `flujos` y no dentro de su expresión: el patrón de
    // `flujos` empieza por `metrics/` y un directorio nuevo no debe heredar esa sesión.
    {
      name: 'consolidado',
      testMatch: /metrics-consolidated\/.*\.spec\.ts/,
      dependencies: ['sesiones'],
    },
    // El libro de todo del Almacén (odd/tasks/libro-de-todo.md): su dueño es la sesión de la administración,
    // como el consolidado, así que tiene proyecto propio y se declara antes de `flujos` por la misma razón.
    {
      name: 'libro',
      testMatch: /ledger\/.*\.spec\.ts/,
      dependencies: ['sesiones'],
    },
    // La proforma (odd/tasks/proformas.md, T8): su dueño es la sucursal que cotiza y el Almacén que cotiza
    // para una sucursal, así que el grupo corre con el mismo piso de stock que los otros flujos y se declara
    // antes de `flujos` para que su directorio no herede ninguna de las sesiones de la expresión de allá.
    {
      name: 'proformas',
      testMatch: /proformas\/.*\.spec\.ts/,
      dependencies: ['suministro'],
    },
    // El acta de despacho (odd/tasks/acta-de-despacho.md, T6): el papel de una transferencia despachada, sus
    // tres audiencias —origen, destino y el Almacén que audita— y la negativa de todo lo que todavía no
    // salió. Cada spec arma su propia mercadería y su propio stock con los actos de la suite, así que no
    // necesita el piso de stock de los flujos: depende sólo de las sesiones, y se declara antes de `flujos`
    // por la misma razón que la proforma.
    {
      name: 'acta',
      testMatch: /acta-despacho\/.*\.spec\.ts/,
      dependencies: ['sesiones'],
    },
    // La auditoría de despachos del Almacén (odd/tasks/auditoria-despachos.md, T5): la pantalla que lee las
    // transferencias de todas las sucursales, incluidas las que se movieron entre dos sucursales sin pasar por
    // el Almacén, y la única acción que ofrece —el acta de lo que ya salió. Su dueña es la sesión de la
    // administración, como el libro y el consolidado, así que tiene proyecto propio y se declara antes de
    // `flujos` por la misma razón: el directorio nuevo no debe heredar la sesión de la sucursal A que la
    // expresión de `flujos` declara. Tampoco hereda el piso de stock: cada spec arma sus propias
    // transferencias con los actos del acta, que es de donde reusa el arnés.
    {
      name: 'auditoría',
      testMatch: /auditoria-despachos\/.*\.spec\.ts/,
      dependencies: ['sesiones'],
    },
    // La venta mayorista (odd/tasks/venta-mayorista.md; T7 de odd/tasks/refactor-frontend.md): su dueño es el
    // Almacén, y su plata y su stock son los del Almacén, así que la suite la ejerce con esa sesión en un
    // navegador propio y no con la sucursal A que declara `use`. Cada spec arma su batería, su precio
    // mayorista, su stock y su negocio con los actos públicos de la suite, así que no necesita el piso de
    // stock de la sucursal: depende sólo de las sesiones, y se declara antes de `flujos` por la misma razón
    // que el consolidado, el libro y la auditoría.
    {
      name: 'mayorista',
      testMatch: /wholesale\/.*\.spec\.ts/,
      dependencies: ['sesiones'],
    },
    // La chatarra y usadas del almacén (odd/tasks/chatarra-almacen.md, T6): su dueño es el
    // administrador del almacén y cada spec arma su propia entrega por una rendición cerrada y su
    // propio comprador, así que no necesita el piso de stock de la sucursal: depende sólo de las
    // sesiones, y se declara antes de `flujos` para que su directorio no herede esa sesión.
    {
      name: 'chatarra',
      testMatch: /chatarra\/.*\.spec\.ts/,
      dependencies: ['sesiones'],
    },
    // El resto del producto, un directorio por grupo de pantallas (odd/tasks/e2e-all-flows.md).
    {
      name: 'flujos',
      testMatch: /(inventory|sales|purchases|cash|closings|metrics|transfers|entries|catalog|administration|account)\/.*\.spec\.ts/,
      dependencies: ['suministro'],
    },
  ],
});
