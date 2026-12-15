import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  addBatteryToCart, arrangeRunBattery, chooseBatteryKind, creationCart, expect, openTransferList, test, warehouseRole,
  warehouseSessionState,
} from './harness';

/**
 * S7 · auditoría del modal de creación de envío (`#/transferencias` → Crear envío) en escritorio,
 * tableta y móvil.
 *
 * La sesión del Almacén que el proyecto de sesiones ya dejó guardada abre la bandeja y toca
 * «Crear envío»: el flujo de creación entero —el paso del tipo, el catálogo de origen, el carrito y
 * la revisión— vive desde ahora dentro de un diálogo etiquetado (`role="dialog"` con su nombre
 * accesible) en lugar de la sección en pantalla completa que era antes. En las tres anchuras la
 * prueba mide lo que el rediseño promete:
 *
 *  - el diálogo del flujo de creación está presente, exactamente uno, y el paso del tipo es visible
 *    dentro de él;
 *  - el documento no se mueve de costado (`document.documentElement.scrollWidth <= window.innerWidth`);
 *  - ningún control del diálogo se sale del borde izquierdo o derecho del viewport;
 *  - el cuerpo del diálogo se desplaza dentro de sí mismo (el modal no estira el documento);
 *  - el listado de transferencias sigue montado detrás del diálogo —en el DOM, sin `display:none` ni
 *    `visibility:hidden`—: el fondo del modal no se borra (S11);
 *  - ninguna columna del área de creación (catálogo o carrito) desborda de costado dentro de sí
 *    misma: el scroll que la pasada de densidad (S12) deja en las columnas es sólo vertical.
 *
 * El arreglo de la captura llena el carrito con la batería de la corrida (dos líneas), para que la
 * revisión visual vea la densidad real: filas de una línea, el buscador del carrito y el pie pegado
 * con el total.
 *
 * Cada anchura deja su captura en la carpeta que la corrida conserva (`LUSON_E2E_OUTPUT_DIR` cuando el
 * arnés la declara, o el directorio de salida de Playwright en su defecto), bajo `creation-modal-visual/`,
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
  || join(tmpdir(), 'luson-creation-modal');

interface ClippedElement {
  readonly element: string;
  readonly left: number;
  readonly right: number;
}

/**
 * La misma regla del recorte que la auditoría del listado aplica: un elemento que se sale del
 * viewport sólo se admite dentro de una región con desplazamiento horizontal cuyo propio rectángulo
 * quede dentro del viewport. La medición es horizontal a propósito: el cuerpo del diálogo se
 * desplaza en vertical dentro de sí mismo, así que el contenido bajo el pliegue es alcanzable por
 * diseño y no es un recorte.
 */
interface Audit {
  readonly width: number;
  readonly height: number;
  readonly screenshot: string;
  readonly dialogCount: number;
  readonly scrollWidth: number;
  readonly innerWidth: number;
  readonly clipped: readonly ClippedElement[];
  readonly bodyScrollable: boolean;
  readonly kindStepVisible: boolean;
  readonly listMountedBehind: boolean;
  readonly columnsOverflowX: readonly string[];
}

test('el flujo de creación vive en un diálogo etiquetado sin desbordes ni recortes en 1440, 768 y 390 px',
  async ({ page, api }) => {
    const audits: Audit[] = [];

    // La batería de la corrida llena el carrito antes de la captura: la pasada de densidad (S12) se
    // revisa con líneas visibles, el pie pegado y el buscador del carrito presentes. Las unidades
    // sobran a propósito: tres anchuras consumen nueve de las treinta reservadas.
    const warehouse = await api.as(warehouseRole);
    const battery = await arrangeRunBattery(warehouse, 30);
    const [left, right] = [battery.variants[0], battery.variants[1]];
    if (left === undefined || right === undefined) throw new Error('la batería de la corrida no publicó sus dos polaridades');

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.goto('about:blank');
      await openTransferList(page);
      await expect(page.getByRole('button', { name: 'Crear envío' })).toBeEnabled();
      await page.getByRole('button', { name: 'Crear envío' }).click();

      // El marcador del producto (RED primero): el flujo ya no es una sección en pantalla completa,
      // es un diálogo etiquetado con el título del paso, y el paso del tipo vive dentro de él.
      const dialog = page.getByRole('dialog', { name: 'Crear envío' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('group', { name: 'Tipo de producto de la transferencia' }))
        .toBeVisible();

      // Arreglo para la captura: el carrito con dos líneas para que la densidad se vea.
      await chooseBatteryKind(page);
      await addBatteryToCart(page, battery, left, 2);
      await addBatteryToCart(page, battery, right, 1);
      await expect(creationCart(page).getByText('2 líneas · 3 unidades')).toBeVisible();

      // La captura se toma antes de las aserciones para que también la corrida roja deje evidencia.
      const screenshot = join(outputBase, 'creation-modal-visual', `${viewport.width}.png`);
      await mkdir(dirname(screenshot), { recursive: true });
      await page.screenshot({ path: screenshot, fullPage: true });

      const measured = await page.evaluate(() => {
        const dialogs = Array.from(document.querySelectorAll<HTMLElement>(
          '[role="dialog"].creation-modal'));
        const dialog = dialogs[0] ?? null;
        const innerWidth = window.innerWidth;
        const clipped: ClippedElement[] = [];
        if (dialog !== null) {
          const candidates = dialog.querySelectorAll<HTMLElement>(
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
        const body = dialog?.querySelector<HTMLElement>('.creation-modal-body') ?? null;
        const bodyOverflow = body === null ? '' : getComputedStyle(body).overflowY;
        const kindStep = dialog?.querySelector<HTMLElement>('.creation-kind-step') ?? null;
        const kindStyle = kindStep === null ? null : getComputedStyle(kindStep);
        const kindRect = kindStep?.getBoundingClientRect();
        const list = document.querySelector<HTMLElement>('main .transfer-pending');
        const listStyle = list === null ? null : getComputedStyle(list);
        // La pasada de densidad (S12) promete que el scroll vive dentro de cada columna y es
        // vertical: ninguna de las dos columnas del área de trabajo desborda de costado.
        const columnsOverflowX = Array.from(document.querySelectorAll<HTMLElement>(
          '.creation-catalog, .creation-cart'))
          .filter(element => element.scrollWidth > element.clientWidth)
          .map(element => `${element.className} scrollWidth=${element.scrollWidth} clientWidth=${element.clientWidth}`);
        return {
          dialogCount: dialogs.length,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth,
          clipped,
          bodyScrollable: bodyOverflow === 'auto' || bodyOverflow === 'scroll',
          kindStepVisible: kindStyle !== null && kindStyle.display !== 'none'
            && kindStyle.visibility !== 'hidden' && !!kindRect
            && kindRect.width > 0 && kindRect.height > 0,
          listMountedBehind: list !== null && listStyle !== null
            && listStyle.display !== 'none' && listStyle.visibility !== 'hidden',
          columnsOverflowX,
        };
      });

      audits.push({ ...viewport, screenshot, ...measured });
    }

    for (const audit of audits) {
      const at = `${audit.width}x${audit.height}`;
      expect(audit.dialogCount, `el diálogo del flujo de creación no existe a ${at}`).toBe(1);
      expect(audit.scrollWidth,
        `el documento desborda de costado a ${at}: scrollWidth=${audit.scrollWidth} `
        + `innerWidth=${audit.innerWidth}`).toBeLessThanOrEqual(audit.innerWidth);
      expect(audit.clipped, `hay controles del diálogo recortados fuera del viewport a ${at}`).toEqual([]);
      expect(audit.bodyScrollable,
        `a ${at} el cuerpo del diálogo no se desplaza dentro de sí mismo`).toBe(true);
      expect(audit.kindStepVisible, `a ${at} el paso del tipo no es visible dentro del diálogo`).toBe(true);
      expect(audit.listMountedBehind,
        `a ${at} el listado de transferencias no queda montado detrás del diálogo`).toBe(true);
      expect(audit.columnsOverflowX,
        `a ${at} una columna del área de creación desborda de costado dentro de sí misma: `
          + JSON.stringify(audit.columnsOverflowX)).toEqual([]);
      console.log(`creation-modal-audit: ${at} scrollWidth=${audit.scrollWidth} `
        + `innerWidth=${audit.innerWidth} captura=${audit.screenshot}`);
    }
  });
