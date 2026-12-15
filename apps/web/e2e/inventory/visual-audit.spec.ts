import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, results, test } from './harness';
import { warehouseSessionState } from '../warranty/sessions';

/**
 * S7, S8 · auditoría visual de `#/inventario` en escritorio, tableta y móvil.
 *
 * La pantalla se abre con la sesión del Almacén que el proyecto de sesiones ya dejó guardada, de modo
 * que a 390 px se recorra el tablero móvil de tarjetas que el armazón monta para ese lado y a 768 y
 * 1440 px la tabla de escritorio. En las tres anchuras la prueba mide lo que el rediseño promete:
 *
 *  - el documento no se mueve de costado (`document.documentElement.scrollWidth <= window.innerWidth`);
 *  - ningún control visible ni la tabla se salen del borde izquierdo o derecho del viewport;
 *  - el contenedor propio de la pantalla, `.inventory-view`, existe y agrupa la vista;
 *  - a 390 px se usa el layout de tarjetas existente y a 768/1440 px la tabla.
 *
 * Cada anchura deja su captura en la carpeta que la corrida conserva (`LUSON_E2E_OUTPUT_DIR` cuando el
 * arnés la declara, o el directorio de salida de Playwright en su defecto), bajo `inventory-visual/`,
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
  || join(tmpdir(), 'luson-inventory-visual');

/** La vista de inventario con datos ya cargados: la región de resultados dejó de estar ocupada. */
async function openInventoryWithData(page: Page): Promise<void> {
  await page.goto('/#/inventario');
  await expect(page.getByRole('heading', { level: 1, name: 'Inventario' })).toBeVisible();
  await expect(results(page)).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('#inventario [data-variant-id]').first()).toBeVisible();
}

interface ClippedElement {
  readonly element: string;
  readonly left: number;
  readonly right: number;
}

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

test('la pantalla de inventario no desborda ni recorta controles en 1440, 768 y 390 px',
  async ({ page }) => {
    const audits: Audit[] = [];

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.goto('about:blank');
      await openInventoryWithData(page);

      // La captura se toma antes de las aserciones para que también la corrida roja deje evidencia.
      const screenshot = join(outputBase, 'inventory-visual', `${viewport.width}.png`);
      await mkdir(dirname(screenshot), { recursive: true });
      await page.screenshot({ path: screenshot, fullPage: true });

      const measured = await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>('.inventory-view');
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
          cardsVisible: visible('.cards'),
        };
      });

      audits.push({ ...viewport, screenshot, ...measured });
    }

    for (const audit of audits) {
      const at = `${audit.width}x${audit.height}`;
      expect(audit.markerCount, `la raíz .inventory-view no existe a ${at}`).toBeGreaterThan(0);
      expect(audit.scrollWidth,
        `el documento desborda de costado a ${at}: scrollWidth=${audit.scrollWidth} `
        + `innerWidth=${audit.innerWidth}`).toBeLessThanOrEqual(audit.innerWidth);
      expect(audit.clipped, `hay controles o tablas recortados fuera del viewport a ${at}`).toEqual([]);
      if (audit.width <= 767) {
        expect(audit.cardsVisible, `a ${at} no se monta el layout de tarjetas`).toBe(true);
        expect(audit.tableVisible, `a ${at} la tabla de escritorio sigue visible`).toBe(false);
      } else {
        expect(audit.tableVisible, `a ${at} no se monta la tabla de escritorio`).toBe(true);
      }
      console.log(`visual-audit: ${at} scrollWidth=${audit.scrollWidth} innerWidth=${audit.innerWidth} `
        + `captura=${audit.screenshot}`);
    }
  });
