import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  addBattery, arrangeBatterySupplier, arrangeEntry, assignOffers, catalogSearch, chooseSupplier, confirmButton,
  createBattery, createSupplier, detailDialog, expect, noteField, openEntries, reversalDialog, showEntryRow,
  supplierCatalog, test, uniqueTag, warehouseRole, warehouseSessionState, type Session,
} from '../entries/harness';

/**
 * S2 · auditoría visual de las pantallas rediseñadas de Ingresos al Almacén en 1440, 1024, 768 y 390 px.
 *
 * La prueba recorre el índice filtrable, la mesa de carga de dos paneles y los modales de confirmación,
 * detalle y contra-asiento. En cada anchura mide geometría y estilos calculados con la misma regla de
 * recorte de las demás auditorías visuales: el documento no se mueve de costado y ningún control
 * visible se sale del viewport ni de su región con desplazamiento horizontal propio dentro del viewport.
 */

test.use({ storageState: warehouseSessionState });

const viewports = [
  { width: 1440, height: 900 },
  { width: 1024, height: 900 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
] as const;

const outputBase = process.env.LUSON_E2E_OUTPUT_DIR?.trim()
  || process.env.PLAYWRIGHT_OUTPUT_DIR?.trim()
  || join(tmpdir(), 'luson-ingress-visual');

const draftStorageKey = 'luson.stockEntry.draft.v1';

interface ClippedElement {
  readonly element: string;
  readonly left: number;
  readonly right: number;
}

async function arrangeAuditSupplier(warehouse: Session, batteryCount: number) {
  const tag = uniqueTag();
  const supplierName = `Proveedor baterías industriales del altiplano ${tag}`;
  const supplier = await createSupplier(warehouse, supplierName);
  const batteries = [];
  for (let index = 0; index < batteryCount; index += 1) {
    batteries.push(await createBattery(warehouse, {
      brand: `AUD${tag}`,
      model: `MOD ${tag} ${index}`,
      capacityAh: String(40 + index * 5),
      polarities: ['L', 'R'],
    }));
  }
  await assignOffers(warehouse, supplier.id, batteries.map(battery => battery.id));
  const items = await supplierCatalog(warehouse, supplier.id, 'battery');
  if (items.length === 0) throw new Error('el proveedor de auditoría no publicó variantes en su catálogo');
  return { supplier, supplierName, items };
}

async function screenshot(page: Page, name: string): Promise<string> {
  const path = join(outputBase, 'ingress-visual', name);
  await mkdir(dirname(path), { recursive: true });
  await page.screenshot({ path, fullPage: true });
  return path;
}

interface DialogMeasurement {
  readonly rootVisible: boolean;
  readonly fitsViewport: boolean;
  readonly scrollWidth: number;
  readonly innerWidth: number;
  readonly clipped: readonly ClippedElement[];
}

async function measureDialog(page: Page): Promise<DialogMeasurement> {
  return page.evaluate(() => {
    const dialog = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).find(element => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden'
        && rect.width > 0 && rect.height > 0;
    }) ?? null;
    const innerWidth = window.innerWidth;
    const innerHeight = window.innerHeight;
    const clipped: ClippedElement[] = [];
    if (dialog !== null) {
      const candidates = dialog.querySelectorAll<HTMLElement>(
        'button, input, select, textarea, table, h1, h2, h3');
      for (const element of candidates) {
        const style = getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (rect.left < -0.5 || rect.right > innerWidth + 0.5) {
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
    const rect = dialog?.getBoundingClientRect();
    return {
      rootVisible: dialog !== null && rect !== undefined && rect.width > 0 && rect.height > 0,
      fitsViewport: rect !== undefined
        && rect.left >= -0.5 && rect.right <= innerWidth + 0.5
        && rect.top >= -0.5 && rect.bottom <= innerHeight + 0.5,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth,
      clipped,
    };
  });
}

interface IndexAudit {
  readonly width: number;
  readonly height: number;
  readonly screenshot: string;
  readonly rootVisible: boolean;
  readonly scrollWidth: number;
  readonly innerWidth: number;
  readonly clipped: readonly ClippedElement[];
  readonly filterControls: number;
  readonly controlsUsable: boolean;
  readonly controlsEnabled: boolean;
  readonly filtersNoOverflow: boolean;
  readonly historyNoOverflow: boolean;
  readonly supplierMatches: boolean;
  readonly supplierOverflow: number;
  readonly tableVisible: boolean;
  readonly visibleRows: number;
  readonly minCellFont: number;
  readonly rowHeight: number;
}

test('el índice de ingresos no desborda, conserva la barra de filtros usable y la tabla legible en 1440, 1024, 768 y 390 px',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const arranged = await arrangeAuditSupplier(warehouse, 1);
    const variant = arranged.items[0];
    if (variant === undefined) throw new Error('el proveedor de auditoría no publicó su variante');
    const entry = await arrangeEntry(warehouse, {
      supplierId: arranged.supplier.id,
      note: `Remito auditoría ${uniqueTag()}`,
      lines: [{ variantId: variant.variant_id, quantity: 3 }],
    });
    const audits: IndexAudit[] = [];
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.goto('about:blank');
      await openEntries(page);
      await expect(page.locator('.stock-index-filters select')).toBeEnabled();
      await showEntryRow(page, entry.id);
      await expect(page.locator(`tr[data-entry-id="${entry.id}"] td[data-label="Proveedor"]`))
        .toContainText(arranged.supplierName);
      const path = await screenshot(page, `index-${viewport.width}.png`);
      const measured = await page.evaluate(({ entryId, supplierName }) => {
        const root = document.querySelector<HTMLElement>('.stock-entry.stock-index');
        const filters = root?.querySelector<HTMLElement>('.stock-index-filters') ?? null;
        const history = root?.querySelector<HTMLElement>('.stock-history') ?? null;
        const innerWidth = window.innerWidth;
        const clipped: ClippedElement[] = [];
        if (root !== null) {
          const candidates = root.querySelectorAll<HTMLElement>(
            'button, input, select, textarea, table, article, h1, h2');
          for (const element of candidates) {
            const style = getComputedStyle(element);
            if (style.display === 'none' || style.visibility === 'hidden') continue;
            const rect = element.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            if (rect.left < -0.5 || rect.right > innerWidth + 0.5) {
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
        const controls = filters === null ? [] : Array.from(
          filters.querySelectorAll<HTMLElement>('input, select, button')).filter(element => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden'
            && rect.width > 0 && rect.height > 0;
        });
        const controlsUsable = controls.every(element => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height >= 43.5
            && rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
        });
        const select = filters?.querySelector<HTMLSelectElement>('select') ?? null;
        const controlsEnabled = select !== null && !select.disabled
          && controls.every(element => !(element instanceof HTMLButtonElement && element.disabled));
        const table = root?.querySelector<HTMLElement>('.stock-history-table') ?? null;
        const tableRect = table?.getBoundingClientRect();
        const tableVisible = table !== null && tableRect !== undefined
          && getComputedStyle(table).display !== 'none'
          && getComputedStyle(table).visibility !== 'hidden'
          && tableRect.width > 0 && tableRect.height > 0;
        const rows = table === null ? [] : Array.from(
          table.querySelectorAll<HTMLElement>('tbody tr[data-entry-id]'));
        const visibleRows = rows.filter(row => {
          const rect = row.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        }).length;
        const row = root?.querySelector<HTMLElement>(`tr[data-entry-id="${entryId}"]`) ?? null;
        const supplierCell = row?.querySelector<HTMLElement>('td[data-label="Proveedor"]') ?? null;
        const supplierSpan = supplierCell?.querySelector<HTMLElement>('.stock-supplier') ?? null;
        const supplierText = (supplierSpan?.textContent ?? supplierCell?.textContent ?? '').trim();
        const supplierOverflow = Math.max(
          supplierCell === null ? 0 : supplierCell.scrollWidth - supplierCell.clientWidth,
          supplierSpan === null ? 0 : supplierSpan.scrollWidth - supplierSpan.clientWidth,
        );
        const cellFonts = table === null ? [] : Array.from(
          table.querySelectorAll<HTMLElement>('tbody td'))
          .map(cell => parseFloat(getComputedStyle(cell).fontSize))
          .filter(size => Number.isFinite(size));
        const minCellFont = cellFonts.length === 0 ? 0 : Math.min(...cellFonts);
        const rowRect = row?.getBoundingClientRect();
        const rootRect = root?.getBoundingClientRect();
        return {
          rootVisible: root !== null && rootRect !== undefined
            && getComputedStyle(root).display !== 'none'
            && getComputedStyle(root).visibility !== 'hidden'
            && rootRect.width > 0 && rootRect.height > 0,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth,
          clipped,
          filterControls: controls.length,
          controlsUsable,
          controlsEnabled,
          filtersNoOverflow: filters !== null && filters.scrollWidth <= filters.clientWidth + 1,
          historyNoOverflow: history !== null && history.scrollWidth <= history.clientWidth + 1,
          supplierMatches: supplierText === supplierName,
          supplierOverflow,
          tableVisible,
          visibleRows,
          minCellFont,
          rowHeight: rowRect?.height ?? 0,
        };
      }, { entryId: entry.id, supplierName: arranged.supplierName });
      audits.push({ ...viewport, screenshot: path, ...measured });
    }
    for (const audit of audits) {
      const at = `${audit.width}x${audit.height}`;
      expect(audit.rootVisible, `la raíz .stock-entry.stock-index no existe a ${at}`).toBe(true);
      expect(audit.scrollWidth,
        `el documento desborda de costado a ${at}: scrollWidth=${audit.scrollWidth} `
        + `innerWidth=${audit.innerWidth}`).toBeLessThanOrEqual(audit.innerWidth);
      expect(audit.clipped, `hay controles o tablas recortados fuera del viewport a ${at}`).toEqual([]);
      expect(audit.filterControls,
        `la barra de filtros no publica todos sus controles a ${at}`).toBeGreaterThanOrEqual(8);
      expect(audit.controlsUsable,
        `un control de la barra de filtros no es usable a ${at}`).toBe(true);
      expect(audit.controlsEnabled,
        `un control de la barra de filtros permanece deshabilitado a ${at}`).toBe(true);
      expect(audit.filtersNoOverflow,
        `la barra de filtros desborda de costado a ${at}`).toBe(true);
      expect(audit.historyNoOverflow,
        `el panel del historial desborda de costado a ${at}`).toBe(true);
      expect(audit.supplierMatches,
        `la fila no publica el nombre del proveedor largo a ${at}`).toBe(true);
      expect(audit.supplierOverflow,
        `el nombre largo del proveedor se recorta en su celda a ${at}`).toBeLessThanOrEqual(1);
      expect(audit.tableVisible, `la tabla del historial no está visible a ${at}`).toBe(true);
      expect(audit.visibleRows, `la tabla no publica filas visibles a ${at}`).toBeGreaterThan(0);
      expect(audit.minCellFont,
        `el texto de la tabla queda por debajo de 11 px a ${at}`).toBeGreaterThanOrEqual(11);
      expect(audit.rowHeight,
        `la fila del historial queda demasiado baja para leerse a ${at}`).toBeGreaterThanOrEqual(40);
      console.log(`ingress-visual: índice ${at} scrollWidth=${audit.scrollWidth} `
        + `innerWidth=${audit.innerWidth} captura=${audit.screenshot}`);
    }
  });
interface DeskAudit {
  readonly width: number;
  readonly height: number;
  readonly screenshot: string;
  readonly rootVisible: boolean;
  readonly panels: number;
  readonly scrollWidth: number;
  readonly innerWidth: number;
  readonly clipped: readonly ClippedElement[];
  readonly panelHeights: readonly number[];
  readonly panelsBounded: boolean;
  readonly scrollOverflow: boolean;
  readonly scrollHeightsBounded: boolean;
  readonly docFootSticky: boolean;
  readonly docFootFits: boolean;
  readonly mobileSummaryVisible: boolean;
  readonly mobileSummaryPosition: string;
  readonly mobileSummaryFits: boolean;
  readonly duplicatesVisible: boolean;
  readonly sideBySide: boolean;
  readonly stacked: boolean;
}
test('la mesa de carga de dos paneles queda acotada, con resumen fijo, estado de duplicados y apilada a 390 px',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const arranged = await arrangeAuditSupplier(warehouse, 6);
    const first = arranged.items[0];
    if (first === undefined) throw new Error('el proveedor de auditoría no publicó su variante');
    const note = `Remito auditoría ${uniqueTag()}`;
    const draft = {
      version: 1,
      supplier_id: arranged.supplier.id,
      kind: 'battery',
      note,
      lines: [
        { variant_id: first.variant_id, quantity: '1' },
        { variant_id: first.variant_id, quantity: '2' },
      ],
      saved_at: new Date().toISOString(),
    };
    const audits: DeskAudit[] = [];
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.goto('about:blank');
      await openEntries(page);
      await page.evaluate(({ key, value }) => localStorage.setItem(key, value),
        { key: draftStorageKey, value: JSON.stringify(draft) });
      await page.getByRole('button', { name: 'Nuevo ingreso' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Nuevo ingreso de stock' })).toBeVisible();
      await expect(page.locator('.stock-resume')).toBeVisible();
      await expect(page.locator('.stock-entry-panels')).toBeVisible();
      await expect(page.locator('.stock-catalog-panel')).toHaveAttribute('aria-busy', 'false');
      await expect(page.locator('.stock-catalog-scroll tbody tr[data-variant-id]').first()).toBeVisible();
      await expect(page.locator('.stock-doc-scroll tr[data-variant-id]').first()).toBeVisible();
      await expect(page.locator('.stock-validation')).toContainText(/línea duplicada|líneas duplicadas/);
      const path = await screenshot(page, `desk-${viewport.width}.png`);
      const measured = await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>('.stock-entry');
        const catalogPanel = root?.querySelector<HTMLElement>('.stock-catalog-panel') ?? null;
        const documentPanel = root?.querySelector<HTMLElement>('.stock-document-panel') ?? null;
        const catalogScroll = root?.querySelector<HTMLElement>('.stock-catalog-scroll') ?? null;
        const docScroll = root?.querySelector<HTMLElement>('.stock-doc-scroll') ?? null;
        const docFoot = root?.querySelector<HTMLElement>('.stock-doc-foot') ?? null;
        const mobileSummary = root?.querySelector<HTMLElement>('.stock-mobile-summary') ?? null;
        const validation = root?.querySelector<HTMLElement>('.stock-validation') ?? null;
        const innerWidth = window.innerWidth;
        const innerHeight = window.innerHeight;
        const clipped: ClippedElement[] = [];
        if (root !== null) {
          const candidates = root.querySelectorAll<HTMLElement>(
            'button, input, select, textarea, table, article, h1, h2');
          for (const element of candidates) {
            const style = getComputedStyle(element);
            if (style.display === 'none' || style.visibility === 'hidden') continue;
            const rect = element.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            if (rect.left < -0.5 || rect.right > innerWidth + 0.5) {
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
        const visible = (element: HTMLElement | null) => {
          if (element === null) return false;
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden'
            && rect.width > 0 && rect.height > 0;
        };
        const catalogRect = catalogPanel?.getBoundingClientRect();
        const docRect = documentPanel?.getBoundingClientRect();
        const panelHeights = [catalogRect?.height ?? 0, docRect?.height ?? 0];
        const sideBySide = catalogRect !== undefined && docRect !== undefined
          && catalogRect.right <= docRect.left + 1 && Math.abs(catalogRect.top - docRect.top) <= 2;
        const stacked = catalogRect !== undefined && docRect !== undefined
          && catalogRect.bottom <= docRect.top + 1;
        const catalogOverflow = catalogScroll === null ? '' : getComputedStyle(catalogScroll).overflowY;
        const docOverflow = docScroll === null ? '' : getComputedStyle(docScroll).overflowY;
        const scrollHeightsBounded = catalogScroll !== null && docScroll !== null
          && catalogScroll.clientHeight > 0 && docScroll.clientHeight > 0
          && (innerWidth <= 767
            ? catalogScroll.clientHeight <= 160 && docScroll.clientHeight <= 230
            : catalogRect !== undefined && docRect !== undefined
              && catalogScroll.clientHeight <= catalogRect.height
              && docScroll.clientHeight <= docRect.height);
        const docFootStyle = docFoot === null ? null : getComputedStyle(docFoot);
        const docFootRect = docFoot?.getBoundingClientRect();
        const mobileStyle = mobileSummary === null ? null : getComputedStyle(mobileSummary);
        const mobileRect = mobileSummary?.getBoundingClientRect();
        const mobileVisible = visible(mobileSummary);
        const mobileFits = mobileVisible && mobileRect !== undefined
          && mobileRect.left >= -0.5 && mobileRect.right <= innerWidth + 0.5
          && mobileRect.top >= -0.5 && mobileRect.bottom <= innerHeight + 0.5;
        const duplicatesVisible = validation !== null
          && validation.textContent?.includes('duplicada') === true
          && validation.querySelector('.stock-pill.warn') !== null;
        return {
          rootVisible: visible(root),
          panels: [catalogPanel, documentPanel].filter(visible).length,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth,
          clipped,
          panelHeights,
          panelsBounded: panelHeights.every(height => height > 0
            && height <= (innerWidth > 1150 ? Math.max(685, Math.min(940, innerHeight - 80)) : 685)),
          scrollOverflow: (catalogOverflow === 'auto' || catalogOverflow === 'scroll')
            && (docOverflow === 'auto' || docOverflow === 'scroll'),
          scrollHeightsBounded,
          docFootSticky: docFootStyle?.position === 'sticky' && docFootRect !== undefined
            && docFootRect.width > 0 && docFootRect.height > 0
            && docFootRect.left >= -0.5 && docFootRect.right <= innerWidth + 0.5,
          docFootFits: docFootRect !== undefined
            && docFootRect.left >= -0.5 && docFootRect.right <= innerWidth + 0.5,
          mobileSummaryVisible: mobileVisible,
          mobileSummaryPosition: mobileStyle?.position ?? '',
          mobileSummaryFits: mobileFits,
          duplicatesVisible,
          sideBySide,
          stacked,
        };
      });
      audits.push({ ...viewport, screenshot: path, ...measured });
    }
    for (const audit of audits) {
      const at = `${audit.width}x${audit.height}`;
      expect(audit.rootVisible, `la raíz .stock-entry no existe a ${at}`).toBe(true);
      expect(audit.panels, `la mesa no publica sus dos paneles a ${at}`).toBe(2);
      expect(audit.scrollWidth,
        `el documento desborda de costado a ${at}: scrollWidth=${audit.scrollWidth} `
        + `innerWidth=${audit.innerWidth}`).toBeLessThanOrEqual(audit.innerWidth);
      expect(audit.clipped, `hay controles o tablas recortados fuera del viewport a ${at}`).toEqual([]);
      expect(audit.panelsBounded, `un panel excede el alto acotado a ${at}`).toBe(true);
      expect(audit.scrollOverflow, `las listas no tienen scroll propio a ${at}`).toBe(true);
      expect(audit.scrollHeightsBounded,
        `las listas no quedan acotadas dentro de su panel a ${at}`).toBe(true);
      expect(audit.docFootSticky, `el pie del documento no queda fijo a ${at}`).toBe(true);
      expect(audit.docFootFits, `el pie del documento se sale del viewport a ${at}`).toBe(true);
      expect(audit.duplicatesVisible,
        `el aviso de líneas duplicadas no queda visible con su píldora a ${at}`).toBe(true);
      if (audit.width > 1150) {
        expect(audit.sideBySide, `los dos paneles no quedan lado a lado a ${at}`).toBe(true);
        expect(audit.stacked, `los paneles se apilan a ${at}`).toBe(false);
      } else {
        expect(audit.sideBySide, `los paneles quedan lado a lado a ${at}`).toBe(false);
        expect(audit.stacked, `los paneles no se apilan a ${at}`).toBe(true);
      }
      if (audit.width <= 767) {
        expect(audit.mobileSummaryVisible, `no se monta el resumen móvil a ${at}`).toBe(true);
        expect(audit.mobileSummaryPosition, `el resumen móvil no queda fijo a ${at}`).toBe('fixed');
        expect(audit.mobileSummaryFits, `el resumen móvil se sale del viewport a ${at}`).toBe(true);
      } else {
        expect(audit.mobileSummaryVisible, `el resumen móvil aparece a ${at}`).toBe(false);
      }
      console.log(`ingress-visual: mesa ${at} scrollWidth=${audit.scrollWidth} `
        + `innerWidth=${audit.innerWidth} captura=${audit.screenshot}`);
    }
  });

interface ModalAudit extends DialogMeasurement {
  readonly width: number;
  readonly height: number;
  readonly surface: string;
  readonly screenshot: string;
}

test('los modales de confirmación, detalle y contra-asiento caben y no recortan controles en 1440, 1024, 768 y 390 px',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const supplier = await arrangeBatterySupplier(warehouse, { polarities: ['L'], capacityAh: '45' });
    const variant = supplier.variants[0];
    if (variant === undefined) throw new Error('el proveedor de auditoría no publicó su variante');
    const note = `Remito auditoría ${uniqueTag()}`;
    const document = await arrangeEntry(warehouse, {
      supplierId: supplier.supplierId,
      note,
      lines: [{ variantId: variant.variantId, quantity: 3 }],
    });
    const audits: ModalAudit[] = [];
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.goto('about:blank');
      await openEntries(page);
      await page.getByRole('button', { name: 'Nuevo ingreso' }).click();
      await chooseSupplier(page, warehouse, supplier.supplierId);
      await catalogSearch(page, 'battery').fill(supplier.model);
      await addBattery(page, supplier.brand, supplier.model, variant.polarity).click();
      await noteField(page).fill(note);
      await confirmButton(page).click();
      const confirm = page.getByRole('dialog', { name: 'Confirmar ingreso' });
      await expect(confirm).toBeVisible();
      await expect(confirm.locator('tbody tr[data-variant-id]')).toHaveCount(1);
      audits.push({
        ...viewport,
        surface: 'confirmación',
        screenshot: await screenshot(page, `confirm-${viewport.width}.png`),
        ...(await measureDialog(page)),
      });
      await confirm.getByRole('button', { name: 'Volver al documento' }).click();
      await expect(confirm).toBeHidden();
      await openEntries(page);
      const row = await showEntryRow(page, document.id);
      await row.getByRole('button', { name: `Ver detalle del ingreso #${document.id}` }).click();
      const detail = detailDialog(page, document.id);
      await expect(detail).toBeVisible();
      await expect(detail.locator('tbody tr[data-variant-id]')).toHaveCount(1);
      audits.push({
        ...viewport,
        surface: 'detalle',
        screenshot: await screenshot(page, `detail-${viewport.width}.png`),
        ...(await measureDialog(page)),
      });
      await detail.getByRole('button', { name: 'Volver' }).click();
      await expect(detail).toBeHidden();
      const reversalRow = await showEntryRow(page, document.id);
      await reversalRow.getByRole('button', { name: `Anular ingreso #${document.id}` }).click();
      const reversal = reversalDialog(page);
      await expect(reversal).toBeVisible();
      await expect(reversal.getByLabel('Motivo del contra-asiento')).toBeVisible();
      audits.push({
        ...viewport,
        surface: 'contra-asiento',
        screenshot: await screenshot(page, `reversal-${viewport.width}.png`),
        ...(await measureDialog(page)),
      });
      await reversal.getByRole('button', { name: 'Cancelar' }).click();
      await expect(reversal).toBeHidden();
    }
    for (const audit of audits) {
      const at = `${audit.width}x${audit.height}`;
      const where = `${audit.surface} a ${at}`;
      expect(audit.rootVisible, `el diálogo no se montó en ${where}`).toBe(true);
      expect(audit.fitsViewport, `el diálogo se sale del viewport en ${where}`).toBe(true);
      expect(audit.scrollWidth,
        `el documento desborda de costado en ${where}: scrollWidth=${audit.scrollWidth} `
        + `innerWidth=${audit.innerWidth}`).toBeLessThanOrEqual(audit.innerWidth);
      expect(audit.clipped, `hay controles recortados fuera del viewport en ${where}`).toEqual([]);
      console.log(`ingress-visual: modal ${audit.surface} ${at} scrollWidth=${audit.scrollWidth} `
        + `innerWidth=${audit.innerWidth} captura=${audit.screenshot}`);
    }
  });
