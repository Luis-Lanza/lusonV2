import { expect, openCatalogBatteries, test, warehouseSessionState } from './harness';

/**
 * La vista de Baterías a 390 px, según `design/catalogo-almacen/06-angosto-390.html`.
 *
 * En el ancho del teléfono la prueba mide lo que el rediseño promete antes de abrir un drawer y con el
 * alta abierta: el documento no se mueve de costado, los filtros quedan apilados en su propio renglón
 * con controles dentro del viewport, el disparador de alta y el paginador se ven, y el drawer mantiene
 * todo su contenido dentro del ancho de la pantalla. Las cotas son las del viewport real, no una
 * aproximación: cualquier desborde horizontal se reporta como fallo, nunca se tolera.
 */

test.use({ storageState: warehouseSessionState });

const narrow = { width: 390, height: 844 } as const;

interface Box {
  readonly left: number; readonly right: number;
  readonly top: number; readonly bottom: number;
  readonly width: number; readonly height: number;
}
interface ClippedControl {
  readonly element: string;
  readonly text: string;
  readonly left: number;
  readonly right: number;
}
interface PagerButtonAudit {
  readonly label: string;
  readonly width: number; readonly height: number;
  readonly clientWidth: number; readonly scrollWidth: number;
}
interface PageAudit {
  readonly innerWidth: number;
  readonly htmlClientWidth: number; readonly htmlScrollWidth: number;
  readonly bodyClientWidth: number; readonly bodyScrollWidth: number;
  readonly search: Box; readonly brand: Box; readonly capacity: Box;
  readonly create: Box; readonly pager: Box;
  readonly pagerButtons: readonly PagerButtonAudit[];
  readonly clipped: readonly ClippedControl[];
}
interface DrawerAudit {
  readonly innerWidth: number;
  readonly htmlClientWidth: number; readonly htmlScrollWidth: number;
  readonly bodyClientWidth: number; readonly bodyScrollWidth: number;
  readonly drawer: Box;
  readonly drawerClientWidth: number; readonly drawerScrollWidth: number;
  readonly drawerBodyClientWidth: number; readonly drawerBodyScrollWidth: number;
  readonly clipped: readonly ClippedControl[];
}

test('la pantalla de Baterías a 390 px no desborda y mantiene filtros, alta, pager y drawer visibles',
  async ({ page }) => {
    await page.setViewportSize(narrow);
    await openCatalogBatteries(page);
    await expect(page.locator('table.catalog-battery-table tbody tr').first()).toBeVisible();

    // El disparador de alta y el paginador son visibles en el viewport estrecho.
    await expect(page.getByRole('button', { name: 'Nueva batería' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Paginación del catálogo de baterías' })).toBeVisible();

    const pageAudit = await page.evaluate<PageAudit>(() => {
      const documentElement = document.documentElement;
      const body = document.body;
      const innerWidth = window.innerWidth;
      const boxOf = (element: Element): Box => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          width: rect.width, height: rect.height };
      };
      const candidates = Array.from(document.querySelectorAll<HTMLElement>(
        '.catalog-battery-filters *, .catalog-battery-create, .catalog-panel .pager, .catalog-panel .pager *'));
      const clipped: ClippedControl[] = [];
      for (const element of candidates) {
        const style = getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (rect.left < -0.5 || rect.right > innerWidth + 0.5) {
          const classes = (element.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean).join('.');
          clipped.push({
            element: `${element.tagName.toLowerCase()}${classes === '' ? '' : `.${classes}`}`,
            text: (element.textContent ?? '').trim().slice(0, 60),
            left: Math.round(rect.left), right: Math.round(rect.right),
          });
        }
      }
      const pagerButtons = Array.from(
        document.querySelectorAll<HTMLElement>('.catalog-battery-panel .pager button')).map(button => {
        const rect = button.getBoundingClientRect();
        return {
          label: (button.textContent ?? '').trim(),
          width: rect.width, height: rect.height,
          clientWidth: button.clientWidth, scrollWidth: button.scrollWidth,
        };
      });
      return {
        innerWidth,
        htmlClientWidth: documentElement.clientWidth, htmlScrollWidth: documentElement.scrollWidth,
        bodyClientWidth: body.clientWidth, bodyScrollWidth: body.scrollWidth,
        search: boxOf(document.querySelector('#catalog-batteries-search')!),
        brand: boxOf(document.querySelector('#catalog-batteries-brand')!),
        capacity: boxOf(document.querySelector('#catalog-batteries-capacity')!),
        create: boxOf(document.querySelector('.catalog-battery-create')!),
        pager: boxOf(document.querySelector('.catalog-battery-panel nav[aria-label="Paginación del catálogo de baterías"]')!),
        pagerButtons,
        clipped,
      };
    });

    // Ninguno de los dos contenedores de la página se mueve de costado.
    expect(pageAudit.htmlScrollWidth,
      `documentElement desborda a 390 px: scrollWidth=${pageAudit.htmlScrollWidth} `
      + `clientWidth=${pageAudit.htmlClientWidth}`).toBeLessThanOrEqual(pageAudit.htmlClientWidth);
    expect(pageAudit.bodyScrollWidth,
      `body desborda a 390 px: scrollWidth=${pageAudit.bodyScrollWidth} `
      + `clientWidth=${pageAudit.bodyClientWidth}`).toBeLessThanOrEqual(pageAudit.bodyClientWidth);
    expect(pageAudit.clipped, 'hay controles de filtros, alta o pager fuera del viewport a 390 px').toEqual([]);

    // Filtros apilados: la búsqueda ocupa su propio renglón y marca/capacidad bajan al siguiente, todos
    // dentro del viewport y con la altura mínima de toque.
    expect(pageAudit.search.bottom, 'la búsqueda no queda por encima de marca y capacidad')
      .toBeLessThanOrEqual(pageAudit.brand.top + 0.5);
    expect(pageAudit.search.left, 'la búsqueda no arranca alineada con los demás filtros')
      .toBeLessThanOrEqual(pageAudit.brand.left + 0.5);
    expect(pageAudit.search.right, 'la búsqueda no cubre las dos columnas de filtros')
      .toBeGreaterThanOrEqual(pageAudit.capacity.right - 0.5);
    expect(pageAudit.brand.right, 'marca y capacidad se pisan').toBeLessThanOrEqual(pageAudit.capacity.left + 0.5);
    for (const [name, control] of [['Buscar marca o modelo', pageAudit.search], ['Marca', pageAudit.brand],
      ['Capacidad', pageAudit.capacity]] as const) {
      expect(control.height, `${name} queda por debajo de los 44 px de toque`).toBeGreaterThanOrEqual(44);
      expect(control.left, `${name} se sale por la izquierda`).toBeGreaterThanOrEqual(-0.5);
      expect(control.right, `${name} se sale por la derecha`).toBeLessThanOrEqual(pageAudit.innerWidth + 0.5);
    }

    // El alta y el pager están dentro del viewport y con tamaño de toque.
    expect(pageAudit.create.height, 'Nueva batería queda por debajo de los 44 px').toBeGreaterThanOrEqual(44);
    expect(pageAudit.create.left).toBeGreaterThanOrEqual(-0.5);
    expect(pageAudit.create.right).toBeLessThanOrEqual(pageAudit.innerWidth + 0.5);
    expect(pageAudit.pager.left).toBeGreaterThanOrEqual(-0.5);
    expect(pageAudit.pager.right).toBeLessThanOrEqual(pageAudit.innerWidth + 0.5);
    // Los botones del pager conservan su etiqueta completa y el tamaño de toque a 390 px.
    expect(pageAudit.pagerButtons.length, 'el pager no expone sus botones').toBeGreaterThanOrEqual(2);
    for (const button of pageAudit.pagerButtons) {
      expect(button.scrollWidth,
        `«${button.label}» recorta o desborda su texto: scrollWidth=${button.scrollWidth} `
        + `clientWidth=${button.clientWidth}`).toBeLessThanOrEqual(button.clientWidth);
      expect(button.width, `«${button.label}» queda por debajo de los 44 px de ancho`)
        .toBeGreaterThanOrEqual(44);
      expect(button.height, `«${button.label}» queda por debajo de los 44 px de alto`)
        .toBeGreaterThanOrEqual(44);
    }

    // El drawer de alta se abre desde el disparador y conserva su contenido dentro del viewport.
    await page.getByRole('button', { name: 'Nueva batería' }).click();
    const drawer = page.getByRole('dialog', { name: 'Nueva batería' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'Crear batería' })).toBeVisible();
    // La entrada del drawer es una animación de 180 ms: se mide asentada, no a mitad de camino.
    await drawer.evaluate(async element => {
      await Promise.all(element.getAnimations().map(animation => animation.finished));
    });

    const drawerAudit = await page.evaluate<DrawerAudit>(() => {
      const documentElement = document.documentElement;
      const body = document.body;
      const innerWidth = window.innerWidth;
      const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const panelBody = panel.querySelector<HTMLElement>('.ui-drawer-body')!;
      const rect = panel.getBoundingClientRect();
      const candidates = Array.from(panel.querySelectorAll<HTMLElement>(
        'button, input, select, textarea, label, fieldset, .catalog-branch'));
      const clipped: ClippedControl[] = [];
      for (const element of candidates) {
        const style = getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const bounds = element.getBoundingClientRect();
        if (bounds.width <= 0 || bounds.height <= 0) continue;
        if (bounds.left < -0.5 || bounds.right > innerWidth + 0.5) {
          const classes = (element.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean).join('.');
          clipped.push({
            element: `${element.tagName.toLowerCase()}${classes === '' ? '' : `.${classes}`}`,
            text: (element.textContent ?? '').trim().slice(0, 60),
            left: Math.round(bounds.left), right: Math.round(bounds.right),
          });
        }
      }
      return {
        innerWidth,
        htmlClientWidth: documentElement.clientWidth, htmlScrollWidth: documentElement.scrollWidth,
        bodyClientWidth: body.clientWidth, bodyScrollWidth: body.scrollWidth,
        drawer: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          width: rect.width, height: rect.height },
        drawerClientWidth: panel.clientWidth, drawerScrollWidth: panel.scrollWidth,
        drawerBodyClientWidth: panelBody.clientWidth, drawerBodyScrollWidth: panelBody.scrollWidth,
        clipped,
      };
    });

    expect(drawerAudit.htmlScrollWidth,
      `el documento desborda con el drawer abierto: scrollWidth=${drawerAudit.htmlScrollWidth} `
      + `clientWidth=${drawerAudit.htmlClientWidth}`).toBeLessThanOrEqual(drawerAudit.htmlClientWidth);
    expect(drawerAudit.bodyScrollWidth,
      `el body desborda con el drawer abierto: scrollWidth=${drawerAudit.bodyScrollWidth} `
      + `clientWidth=${drawerAudit.bodyClientWidth}`).toBeLessThanOrEqual(drawerAudit.bodyClientWidth);
    expect(drawerAudit.drawer.left, 'el drawer se sale por la izquierda').toBeGreaterThanOrEqual(-0.5);
    expect(drawerAudit.drawer.right, 'el drawer se sale por la derecha')
      .toBeLessThanOrEqual(drawerAudit.innerWidth + 0.5);
    expect(drawerAudit.drawerScrollWidth,
      `el drawer desborda de costado: scrollWidth=${drawerAudit.drawerScrollWidth} `
      + `clientWidth=${drawerAudit.drawerClientWidth}`)
      .toBeLessThanOrEqual(drawerAudit.drawerClientWidth);
    expect(drawerAudit.drawerBodyScrollWidth,
      `el cuerpo del drawer desborda: scrollWidth=${drawerAudit.drawerBodyScrollWidth} `
      + `clientWidth=${drawerAudit.drawerBodyClientWidth}`)
      .toBeLessThanOrEqual(drawerAudit.drawerBodyClientWidth);
    expect(drawerAudit.clipped, 'hay controles del drawer fuera del viewport a 390 px').toEqual([]);
  });
