import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  arrangePending, arrangeRunStock, branchB, expect, openTransferList, test, transferByReference,
  warehouseRole, warehouseSessionState,
} from './harness';

/**
 * S7 · auditoría visual de `#/transferencias` en escritorio, tableta y móvil.
 *
 * La bandeja se abre con la sesión del Almacén que el proyecto de sesiones ya dejó guardada, con un
 * documento propio de la corrida —la solicitud que la Sucursal B crea sobre el producto que el Almacén
 * ingresó— de modo que el listado nunca se muestra vacío. A 390 px el lado del Almacén recorre su
 * tablero móvil de tarjetas y a 768 y 1440 px su tabla de escritorio. En las tres anchuras la prueba
 * mide lo que el rediseño promete:
 *
 *  - el documento no se mueve de costado (`document.documentElement.scrollWidth <= window.innerWidth`);
 *  - ningún control visible ni la tabla se salen del borde izquierdo o derecho del viewport;
 *  - el contenedor propio de la pantalla, `.transfers-view`, existe y agrupa la vista;
 *  - a 390 px se usa el tablero de tarjetas y a 768/1440 px la tabla.
 *
 * Cada anchura deja su captura en la carpeta que la corrida conserva (`LUSON_E2E_OUTPUT_DIR` cuando el
 * arnés la declara, o el directorio de salida de Playwright en su defecto), bajo `transfers-visual/`,
 * para que la revisión visual tenga la evidencia además del resultado de las aserciones.
 */

test.use({ storageState: warehouseSessionState });

const viewports = [
  { width: 1440, height: 900 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
] as const;

const outputBase = process.env.LUSON_E2E_OUTPUT_DIR?.trim()
  || process.env.PLAYWRIGHT_OUTPUT_DIR?.trim()
  || join(tmpdir(), 'luson-transfers-visual');

/** La bandeja del Almacén con el documento de la corrida ya listado. */
async function openTransfersWithData(page: Page, reference: string): Promise<void> {
  await openTransferList(page);
  await expect(page.getByRole('region', { name: 'Listado de transferencias' }))
    .toContainText(reference);
}

interface ClippedElement {
  readonly element: string;
  readonly left: number;
  readonly right: number;
}

/**
 * La regla del recorte, que la medición aplica dentro del navegador: el listado conserva el
 * `.table-scroll` que ya compartía con el resto de las pantallas, así que una tabla más ancha que la
 * banda se desplaza dentro de su región y no es un recorte. Lo que la página no puede hacer llegar al
 * operador —un control recortado por la página misma, o el contenido de una región que a su vez se
 * recorta— es un recorte real y la auditoría lo nombra.
 */
interface Audit {
  readonly width: number;
  readonly height: number;
  readonly screenshot: string;
  readonly markerCount: number;
  readonly scrollWidth: number;
  readonly innerWidth: number;
  readonly clipped: readonly ClippedElement[];
  readonly tableVisible: boolean;
  readonly cardsVisible: boolean;
}

test('la bandeja de transferencias no desborda ni recorta controles en 1440, 768 y 390 px',
  async ({ page, api }) => {
    // El documento de la corrida: el Almacén ve la solicitud que la Sucursal B crea sobre el
    // producto que el Almacén mismo ingresó, así que el listado abre con datos presentes.
    const branch = await api.as(branchB);
    const warehouse = await api.as(warehouseRole);
    const stock = await arrangeRunStock(warehouse, 6);
    const pending = await arrangePending(stock, { branch, warehouse }, 2);
    const record = await transferByReference(warehouse, 'pending', pending.reference);

    const audits: Audit[] = [];

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.goto('about:blank');
      await openTransfersWithData(page, record.reference);

      // La captura se toma antes de las aserciones para que también la corrida roja deje evidencia.
      const screenshot = join(outputBase, 'transfers-visual', `${viewport.width}.png`);
      await mkdir(dirname(screenshot), { recursive: true });
      await page.screenshot({ path: screenshot, fullPage: true });

      const measured = await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>('.transfers-view');
        const innerWidth = window.innerWidth;
        const clipped: ClippedElement[] = [];
        if (root !== null) {
          const candidates = root.querySelectorAll<HTMLElement>(
            'button, input, select, textarea, table, article');
          for (const element of candidates) {
            const style = getComputedStyle(element);
            if (style.display === 'none' || style.visibility === 'hidden') continue;
            const rect = element.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            if (rect.left < -0.5 || rect.right > innerWidth + 0.5) {
              // Un elemento que se sale del viewport sólo se admite dentro de una región con
              // desplazamiento horizontal cuyo propio rectángulo quede dentro del viewport.
              let reachable = false;
              for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
                const parentStyle = getComputedStyle(parent);
                if (parentStyle.overflowX !== 'auto' && parentStyle.overflowX !== 'scroll') continue;
                const region = parent.getBoundingClientRect();
                if (region.left >= -0.5 && region.right <= innerWidth + 0.5) { reachable = true; break; }
              }
              if (!reachable) {
                const classes = (element.getAttribute('class') ?? '')
                  .trim().split(/\s+/).filter(Boolean).join('.');
                clipped.push({
                  element: `${element.tagName.toLowerCase()}${classes === '' ? '' : `.${classes}`}`,
                  left: Math.round(rect.left),
                  right: Math.round(rect.right),
                });
              }
            }
          }
        }
        const visible = (selector: string) => {
          const element = root?.querySelector<HTMLElement>(selector) ?? null;
          if (element === null) return false;
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden'
            && rect.width > 0 && rect.height > 0;
        };
        return {
          markerCount: root === null ? 0 : 1,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth,
          clipped,
          tableVisible: visible('table'),
          cardsVisible: visible('.pending-cards'),
        };
      });

      audits.push({ ...viewport, screenshot, ...measured });
    }

    for (const audit of audits) {
      const at = `${audit.width}x${audit.height}`;
      expect(audit.markerCount, `la raíz .transfers-view no existe a ${at}`).toBeGreaterThan(0);
      expect(audit.scrollWidth,
        `el documento desborda de costado a ${at}: scrollWidth=${audit.scrollWidth} `
        + `innerWidth=${audit.innerWidth}`).toBeLessThanOrEqual(audit.innerWidth);
      expect(audit.clipped, `hay controles o tablas recortados fuera del viewport a ${at}`).toEqual([]);
      if (audit.width <= 767) {
        expect(audit.cardsVisible, `a ${at} no se monta el tablero de tarjetas`).toBe(true);
        expect(audit.tableVisible, `a ${at} la tabla de escritorio sigue visible`).toBe(false);
      } else {
        expect(audit.tableVisible, `a ${at} no se monta la tabla de escritorio`).toBe(true);
      }
      console.log(`visual-audit: ${at} scrollWidth=${audit.scrollWidth} innerWidth=${audit.innerWidth} `
        + `captura=${audit.screenshot}`);
    }
  });
