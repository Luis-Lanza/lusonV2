import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import {
  addBatteryToCart, arrangeApproved, arrangeInTransit, arrangePending, arrangeReceived, arrangeRunBattery,
  branchB, branchBSession, chooseBatteryKind, expect, filterTransfers, openReconciliation, openReview,
  openTransfer, openTransferList, test, warehouseRole, warehouseSessionState,
  type TransferRecord, type TransferStatus,
} from './harness';

/**
 * S7 · auditoría visual de todas las etapas del ciclo de una transferencia.
 *
 * Cada etapa se abre con el rol que la posee y con los flujos que el arnés ya ejercita: el Almacén
 * abre la bandeja, la decisión, el despacho, el acta, la actividad, la conciliación y su historial, y
 * también su propia auditoría de despachos; la Sucursal B abre la recepción, la revisión de creación y
 * la cancelación. Las etapas que la Sucursal B no posee se auditan con el Almacén, y viceversa, porque
 * el contrato de S7 pide abrir cada etapa por rol. Las doce etapas del contrato son alcanzables por
 * alguno de esos dos roles con los flujos existentes: `detail`, `activity`, `decision`, `actions`,
 * `dispatch`, `acta`, `receipt`, `review`, `cancellation`, `reconciliation`,
 * `reconciliation-history` y `audit`. Ninguna se omite por inalcanzable.
 *
 * A 1440x900, 768x1024 y 390x844 la prueba afirma el contrato de marcadores de S7 y la geometría que
 * el rediseño promete en S6:
 *
 *  - la raíz `[data-transfer-stage="<etapa>"]` existe y está visible;
 *  - el documento no se mueve de costado (`document.documentElement.scrollWidth <= window.innerWidth`);
 *  - ningún control visible de la etapa se recorta fuera del borde izquierdo o derecho del viewport,
 *    con la misma medición in-page de las auditorías existentes (una tabla ancha dentro de una región
 *    con desplazamiento horizontal propio y dentro del viewport no es un recorte);
 *
 * No se afirma copy ni nombres de clase que el rediseño pueda cambiar: el marcador y la geometría son
 * el contrato. Cada etapa y anchura deja su captura en
 * `${LUSON_E2E_OUTPUT_DIR}/transfer-stages-visual/<etapa>-<anchura>.png` (con los mismos resguardos de
 * salida que las auditorías existentes cuando la variable no está declarada).
 */

const viewports = [
  { width: 1440, height: 900 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
] as const;

type Viewport = (typeof viewports)[number];

const outputBase = process.env.LUSON_E2E_OUTPUT_DIR?.trim()
  || process.env.PLAYWRIGHT_OUTPUT_DIR?.trim()
  || join(tmpdir(), 'luson-transfer-stages');

type StageName =
  | 'detail' | 'activity' | 'decision' | 'actions' | 'dispatch' | 'acta'
  | 'receipt' | 'review' | 'cancellation' | 'reconciliation' | 'reconciliation-history' | 'audit';

interface ClippedElement {
  readonly element: string;
  readonly left: number;
  readonly right: number;
}

interface StageAudit {
  readonly stage: StageName;
  readonly width: number;
  readonly height: number;
  readonly screenshot: string;
  readonly markerCount: number;
  readonly markerVisible: boolean;
  readonly scrollWidth: number;
  readonly innerWidth: number;
  readonly clipped: readonly ClippedElement[];
}

interface MeasuredStage {
  readonly markerCount: number;
  readonly markerVisible: boolean;
  readonly scrollWidth: number;
  readonly innerWidth: number;
  readonly clipped: readonly ClippedElement[];
}

const statusLabels: Record<TransferStatus, string> = {
  pending: 'Pendientes',
  approved: 'Aprobadas',
  rejected: 'Rechazadas',
  in_transit: 'En tránsito',
  received: 'Recibidas',
  cancelled: 'Canceladas',
};

/**
 * Abre el detalle del documento con la sesión del rol que lo mira. En escritorio y tableta recorre la
 * bandeja y toca la fila, como el operador; a 390 px el tablero de tarjetas reemplaza la tabla del
 * Almacén, así que la ruta propia del detalle abre el mismo documento sin depender de una fila oculta.
 */
async function openDetailAs(
  page: Page, record: TransferRecord, width: number,
): Promise<Locator> {
  if (width <= 767) {
    await page.goto(`/#/transferencias/${record.id}`);
    const detail = page.getByRole('region', { name: 'Detalle de transferencia' });
    await expect(detail).toBeVisible();
    await expect(detail.getByRole('heading', { level: 1, name: record.reference })).toBeVisible();
    return detail;
  }
  await openTransferList(page);
  await filterTransfers(page, statusLabels[record.status]);
  return openTransfer(page, record);
}

/** La medición in-page de una etapa, con el marcador como raíz y la regla de recorte de las auditorías. */
async function measureStage(page: Page, stage: StageName): Promise<MeasuredStage> {
  return page.evaluate((stageName) => {
    const markers = Array.from(document.querySelectorAll<HTMLElement>(`[data-transfer-stage="${stageName}"]`));
    const root = markers.find(element => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    }) ?? null;
    const innerWidth = window.innerWidth;
    const clipped: ClippedElement[] = [];
    if (root !== null) {
      const candidates = root.querySelectorAll<HTMLElement>('button, input, select, textarea, table, article');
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
    return {
      markerCount: markers.length,
      markerVisible: root !== null,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth,
      clipped,
    };
  }, stage);
}

/** Recorre las tres anchuras de una etapa: abre, captura y mide. Las aserciones se hacen al final. */
async function auditStage(
  page: Page, stage: StageName, open: (viewport: Viewport) => Promise<void>,
): Promise<StageAudit[]> {
  const audits: StageAudit[] = [];
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.goto('about:blank');
    await open(viewport);
    // La captura se toma antes de las aserciones para que también la corrida roja deje evidencia.
    const screenshot = join(outputBase, 'transfer-stages-visual', `${stage}-${viewport.width}.png`);
    await mkdir(dirname(screenshot), { recursive: true });
    await page.screenshot({ path: screenshot, fullPage: true });
    const measured = await measureStage(page, stage);
    audits.push({ stage, ...viewport, screenshot, ...measured });
  }
  return audits;
}

function expectAudits(audits: readonly StageAudit[]): void {
  for (const audit of audits) {
    const at = `${audit.width}x${audit.height}`;
    expect(audit.markerCount,
      `la raíz [data-transfer-stage="${audit.stage}"] no existe a ${at}`).toBeGreaterThan(0);
    expect(audit.markerVisible,
      `la raíz [data-transfer-stage="${audit.stage}"] no está visible a ${at}`).toBe(true);
    expect(audit.scrollWidth,
      `el documento desborda de costado a ${at}: scrollWidth=${audit.scrollWidth} `
      + `innerWidth=${audit.innerWidth}`).toBeLessThanOrEqual(audit.innerWidth);
    expect(audit.clipped,
      `hay controles de la etapa ${audit.stage} recortados fuera del viewport a ${at}`).toEqual([]);
    console.log(`stage-audit: ${audit.stage} ${at} scrollWidth=${audit.scrollWidth} `
      + `innerWidth=${audit.innerWidth} captura=${audit.screenshot}`);
  }
}

test.describe('transfer stage-audit · Almacén', () => {
  test.use({ storageState: warehouseSessionState });

  test('transfer stage-audit: el Almacén audita listado, detalle, decisión y actividad', async ({ page, api }) => {
    const branch = await api.as(branchB);
    const warehouse = await api.as(warehouseRole);
    const battery = await arrangeRunBattery(warehouse, 12);
    const pending = await arrangePending(battery.line, { branch, warehouse }, 1);
    const audits: StageAudit[] = [];

    audits.push(...await auditStage(page, 'actions', async () => {
      await openTransferList(page);
      await expect(page.getByRole('region', { name: 'Listado de transferencias' }))
        .toContainText(pending.reference);
    }));

    audits.push(...await auditStage(page, 'detail', async viewport => {
      await openDetailAs(page, pending, viewport.width);
    }));

    audits.push(...await auditStage(page, 'decision', async viewport => {
      await openDetailAs(page, pending, viewport.width);
      await page.getByRole('button', { name: 'Aprobar solicitud' }).click();
      await expect(page.getByRole('dialog', { name: 'Confirmar aprobación' })).toBeVisible();
    }));

    audits.push(...await auditStage(page, 'activity', async viewport => {
      await openDetailAs(page, pending, viewport.width);
      const history = page.getByRole('button', { name: 'Ver historial' });
      await history.click();
      await expect(history).toHaveAttribute('aria-expanded', 'true');
    }));

    expectAudits(audits);
  });

  test('transfer stage-audit: el Almacén audita despacho, acta, conciliación e historial', async ({ page, api }) => {
    const branch = await api.as(branchB);
    const warehouse = await api.as(warehouseRole);
    const battery = await arrangeRunBattery(warehouse, 20);
    const approved = await arrangeApproved(battery.line, { branch, warehouse }, 1);
    const transit = await arrangeInTransit(battery.line, { branch, warehouse }, 2);
    const received = await arrangeReceived(battery.line, { branch, warehouse }, 2, 1);
    const audits: StageAudit[] = [];

    audits.push(...await auditStage(page, 'dispatch', async viewport => {
      await openDetailAs(page, approved, viewport.width);
      await page.getByRole('button', { name: 'Despachar solicitud' }).click();
      await expect(page.getByRole('dialog', { name: 'Confirmar despacho' })).toBeVisible();
    }));

    audits.push(...await auditStage(page, 'acta', async viewport => {
      await openDetailAs(page, transit, viewport.width);
      await expect(page.getByRole('heading', { level: 2, name: 'Acta de despacho' })).toBeVisible();
    }));

    audits.push(...await auditStage(page, 'reconciliation', async viewport => {
      await openDetailAs(page, received, viewport.width);
      await openReconciliation(page);
    }));

    audits.push(...await auditStage(page, 'reconciliation-history', async viewport => {
      await openDetailAs(page, received, viewport.width);
      const history = page.getByRole('button', { name: 'Ver historial' });
      await history.click();
      await expect(history).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('region', { name: 'Historial de conciliación unificada' })).toBeVisible();
    }));

    expectAudits(audits);
  });

  test('transfer stage-audit: el Almacén audita auditoría de despachos', async ({ page, api }) => {
    const branch = await api.as(branchB);
    const warehouse = await api.as(warehouseRole);
    const stock = await arrangeRunBattery(warehouse, 4);
    await arrangePending(stock.line, { branch, warehouse }, 1);
    const audits: StageAudit[] = [];

    audits.push(...await auditStage(page, 'audit', async () => {
      await page.goto('/#/auditoria-despachos');
      await expect(page.getByRole('heading', { level: 1, name: 'Auditoría de despachos' })).toBeVisible();
      await page.locator('table tbody tr').first().waitFor({ state: 'visible' });
    }));

    expectAudits(audits);
  });
});

test.describe('transfer stage-audit · Sucursal B', () => {
  test.use({ storageState: branchBSession });

  test('transfer stage-audit: la sucursal audita recepción, revisión y cancelación', async ({ page, api }) => {
    const branch = await api.as(branchB);
    const warehouse = await api.as(warehouseRole);
    const battery = await arrangeRunBattery(warehouse, 12);
    const pending = await arrangePending(battery.line, { branch, warehouse }, 1);
    const transit = await arrangeInTransit(battery.line, { branch, warehouse }, 2);
    const audits: StageAudit[] = [];

    audits.push(...await auditStage(page, 'receipt', async viewport => {
      await openDetailAs(page, transit, viewport.width);
      await page.getByRole('button', { name: 'Recibir solicitud' }).click();
      await expect(page.getByRole('dialog', { name: 'Registrar cantidades recibidas' })).toBeVisible();
    }));

    audits.push(...await auditStage(page, 'review', async () => {
      await openTransferList(page);
      await page.getByRole('button', { name: 'Nueva transferencia' }).click();
      await chooseBatteryKind(page);
      await addBatteryToCart(page, battery, battery.line, 1);
      await openReview(page, false);
    }));

    audits.push(...await auditStage(page, 'cancellation', async viewport => {
      await openDetailAs(page, pending, viewport.width);
      await page.getByRole('button', { name: 'Cancelar solicitud' }).click();
      await expect(page.getByRole('dialog', { name: 'Confirmar cancelación' })).toBeVisible();
    }));

    expectAudits(audits);
  });
});
