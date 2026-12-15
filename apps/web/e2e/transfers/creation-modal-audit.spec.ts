import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  addBatteryToCart, arrangeRunBattery, chooseBatteryKind, creationCart, expect, openTransferList, test, warehouseRole,
  warehouseSessionState, type RunBattery, type RunBatteryVariant, type Session,
} from './harness';

/**
 * S7 · auditoría del modal de creación de envío (`#/transferencias` → Crear envío) en escritorio,
 * escritorio intermedio, tableta y móvil.
 *
 * La sesión del Almacén que el proyecto de sesiones ya dejó guardada abre la bandeja y toca
 * «Crear envío»: el flujo de creación entero —el paso del tipo, el catálogo de origen, el carrito y
 * la revisión— vive desde ahora dentro de un diálogo etiquetado (`role="dialog"` con su nombre
 * accesible) en lugar de la sección en pantalla completa que era antes. En cada anchura la prueba
 * mide lo que el rediseño promete:
 *
 *  - el diálogo del flujo de creación está presente, exactamente uno, y el paso del tipo es visible
 *    dentro de él;
 *  - el documento no se mueve de costado (`document.documentElement.scrollWidth <= window.innerWidth`);
 *  - ningún control del diálogo se sale del borde izquierdo o derecho del viewport;
 *  - el cuerpo del diálogo se desplaza dentro de sí mismo (el modal no estira el documento);
 *  - el listado de transferencias sigue montado detrás del diálogo —en el DOM, sin `display:none` ni
 *    `visibility:hidden`—: el fondo del modal no se borra (S11);
 *  - ninguna columna del área de creación (catálogo o carrito) desborda de costado dentro de sí
 *    misma: el scroll que la pasada de densidad (S12) deja en las columnas es sólo vertical;
 *  - cada línea del carrito contiene a sus propios descendientes (S13): ninguna fila del carrito
 *    puede quedar aplanada por debajo de su contenido — el régimen intermedio (900-1200 px) es el
 *    que corrige la superposición que el operador vio con el carrito lleno.
 *
 * El arreglo de la captura llena el carrito con la batería de la corrida (dos líneas), para que la
 * revisión visual vea la densidad real: filas de una línea, el buscador del carrito y el pie pegado
 * con el total. En la anchura intermedia el carrito se llena además con las tres baterías que esta
 * prueba arma por la API del Almacén (35, 45 y 55 Ah, para que ninguna línea comparta su detalle
 * con otra): ocho líneas desbordan la columna del carrito a 900 px o más, y esa es la condición —
 * carrito que se recorre dentro de sí mismo— bajo la que las filas colapsaron (S13).
 *
 * Cada anchura deja su captura en la carpeta que la corrida conserva (`LUSON_E2E_OUTPUT_DIR` cuando el
 * arnés la declara, o el directorio de salida de Playwright en su defecto), bajo `creation-modal-visual/`,
 * para que la revisión visual tenga la evidencia además del resultado de las aserciones.
 */

test.use({ storageState: warehouseSessionState });

const viewports = [
  { width: 1440, height: 900 },
  { width: 1044, height: 900 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
] as const;

/** La anchura intermedia (S13): el régimen de 900-1200 px, donde el carrito se recorre dentro de sí. */
const intermediateViewport = 1044;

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
  readonly rowsCollided: readonly string[];
  readonly cartScrolls: boolean;
}

/**
 * Una batería de capacidad propia de esta prueba, armada por los mismos actos que
 * `arrangeRunBattery` ejerce para la batería de la corrida: la publica el Almacén por su API, un
 * proveedor la ofrece como batería y el ingreso deja sus unidades en origen. La capacidad es lo que
 * distingue el detalle de cada línea — «35 Ah · L» y «45 Ah · L» no comparten fila — y es lo que el
 * operador vio en su captura (S13).
 */
async function arrangeBatteryWithCapacity(warehouse: Session, capacityAh: string, units: number): Promise<RunBattery> {
  const mark = `AUD${capacityAh.replace(/\D/g, '')}${Date.now().toString(36).toUpperCase()}`;
  const batteryReply = await warehouse.request.post('/api/catalog/batteries', {
    headers: { 'X-CSRF-Token': warehouse.csrf },
    data: { brand: `MARCA ${mark}`, model: `MODELO ${mark}`, capacity_ah: capacityAh, polarities: ['L', 'R'] },
  });
  if (batteryReply.status() !== 201) throw new Error(`la batería ${capacityAh} Ah no se publicó: ${await batteryReply.text()}`);
  const battery = await batteryReply.json() as { id: number; brand: string; model: string; variants: readonly { id: number; polarity: 'L' | 'R' }[] };
  const supplierReply = await warehouse.request.post('/api/suppliers', {
    headers: { 'X-CSRF-Token': warehouse.csrf },
    data: { name: `Proveedor auditoría ${mark}`, contact: '700-11111' },
  });
  if (supplierReply.status() !== 201) throw new Error(`el proveedor de ${capacityAh} Ah no se publicó: ${await supplierReply.text()}`);
  const supplier = await supplierReply.json() as { id: number };
  const offersReply = await warehouse.request.put(`/api/suppliers/${supplier.id}/offers`, {
    headers: { 'X-CSRF-Token': warehouse.csrf }, data: { catalog_entry_ids: [battery.id] },
  });
  if (offersReply.status() !== 200) throw new Error(`la oferta de ${capacityAh} Ah no se publicó: ${await offersReply.text()}`);
  const offered = await (await warehouse.request.get(`/api/suppliers/${supplier.id}/catalog?kind=battery`)).json() as
    { items: readonly { variant_id: number; name: string; detail: string }[] };
  const stockReply = await warehouse.request.post('/api/stock-entries', {
    headers: { 'X-CSRF-Token': warehouse.csrf },
    data: { operation_key: `auditoria-${mark}`, supplier_id: supplier.id, note: `Ingreso de auditoría ${mark}`,
      lines: battery.variants.map(variant => ({ variant_id: variant.id, quantity: units })) },
  });
  if (stockReply.status() !== 201) throw new Error(`el ingreso de ${capacityAh} Ah no se publicó: ${await stockReply.text()}`);
  const variants: readonly RunBatteryVariant[] = battery.variants.map(variant => {
    const row = offered.items.find(item => item.variant_id === variant.id);
    if (row === undefined) throw new Error(`la polaridad ${variant.polarity} de ${capacityAh} Ah no figura en el catálogo del proveedor`);
    return { variantId: variant.id, polarity: variant.polarity, detail: row.detail, label: `${battery.model} ${variant.polarity}` };
  });
  const first = variants[0];
  if (variants.length !== 2 || first === undefined || variants[1] === undefined) {
    throw new Error(`la batería de ${capacityAh} Ah no publicó sus dos polaridades`);
  }
  return {
    catalogueEntryId: battery.id, brand: battery.brand, model: battery.model, capacityAh,
    name: first.detail.split(' · ')[0] ?? battery.model, variants, line: first, units,
  };
}

test('el flujo de creación vive en un diálogo etiquetado sin desbordes ni recortes en 1440, 1044, 768 y 390 px',
  async ({ page, api }) => {
    const audits: Audit[] = [];

    // La batería de la corrida llena el carrito antes de la captura: la pasada de densidad (S12) se
    // revisa con líneas visibles, el pie pegado y el buscador del carrito presentes. Las unidades
    // sobran a propósito: cada anchura consume tres de las treinta reservadas, y en la anchura
    // intermedia (S13) las baterías del carrito lleno consumen además diez de las suyas.
    const warehouse = await api.as(warehouseRole);
    const battery = await arrangeRunBattery(warehouse, 30);
    const fullerCart = [
      await arrangeBatteryWithCapacity(warehouse, '35', 30),
      await arrangeBatteryWithCapacity(warehouse, '45', 30),
      await arrangeBatteryWithCapacity(warehouse, '55', 30),
    ];
    const [left, right] = [battery.variants[0], battery.variants[1]];
    if (left === undefined || right === undefined) throw new Error('la batería de la corrida no publicó sus dos polaridades');
    const fullerCartLines: readonly { battery: RunBattery; variant: RunBatteryVariant; units: number }[] = [
      { battery: fullerCart[0]!, variant: fullerCart[0]!.variants[0]!, units: 3 },
      { battery: fullerCart[0]!, variant: fullerCart[0]!.variants[1]!, units: 2 },
      { battery: fullerCart[1]!, variant: fullerCart[1]!.variants[0]!, units: 1 },
      { battery: fullerCart[1]!, variant: fullerCart[1]!.variants[1]!, units: 1 },
      { battery: fullerCart[2]!, variant: fullerCart[2]!.variants[0]!, units: 2 },
      { battery: fullerCart[2]!, variant: fullerCart[2]!.variants[1]!, units: 1 },
    ];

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

      // Arreglo para la captura: el carrito con dos líneas para que la densidad se vea; en la
      // anchura intermedia (S13) con ocho, para que la columna del carrito desborde y se recorra
      // dentro de sí misma — la condición bajo la que las filas colapsaron.
      await chooseBatteryKind(page);
      await addBatteryToCart(page, battery, left, 2);
      await addBatteryToCart(page, battery, right, 1);
      if (viewport.width === intermediateViewport) {
        for (const line of fullerCartLines) await addBatteryToCart(page, line.battery, line.variant, line.units);
        await expect(creationCart(page).getByText('8 líneas · 13 unidades')).toBeVisible();
      } else {
        await expect(creationCart(page).getByText('2 líneas · 3 unidades')).toBeVisible();
      }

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
        // Cada línea del carrito contiene a sus propios descendientes (S13): una fila aplanada por
        // debajo de su contenido — el nombre superpuesto con el paso — deja descendientes fuera de
        // la caja de su propia línea.
        const rowsCollided: string[] = [];
        for (const line of document.querySelectorAll<HTMLElement>('.creation-cart-line')) {
          const box = line.getBoundingClientRect();
          for (const child of line.querySelectorAll<HTMLElement>('*')) {
            const rect = child.getBoundingClientRect();
            if (rect.height <= 0 || rect.width <= 0) continue;
            if (rect.bottom > box.bottom + 1 || rect.top < box.top - 1
              || rect.left < box.left - 1 || rect.right > box.right + 1) {
              const classes = (child.className || child.tagName.toLowerCase()).toString();
              rowsCollided.push(`${classes} sale de su fila `
                + `(fila ${Math.round(box.top)}-${Math.round(box.bottom)}, hijo ${Math.round(rect.top)}-${Math.round(rect.bottom)})`);
            }
          }
        }
        const cart = dialog?.querySelector<HTMLElement>('.creation-modal .creation-cart') ?? null;
        const cartScrolls = cart !== null && cart.scrollHeight > cart.clientHeight;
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
          rowsCollided,
          cartScrolls,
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
      expect(audit.rowsCollided,
        `a ${at} una línea del carrito queda aplanada por debajo de su contenido: `
          + JSON.stringify(audit.rowsCollided)).toEqual([]);
      if (audit.width === intermediateViewport) {
        expect(audit.cartScrolls,
          `a ${at} el carrito lleno (S13) debería desbordar su columna: la condición bajo la que las `
          + 'filas colapsaron dejó de ejercerse').toBe(true);
      }
      console.log(`creation-modal-audit: ${at} scrollWidth=${audit.scrollWidth} `
        + `innerWidth=${audit.innerWidth} captura=${audit.screenshot}`);
    }
  });
