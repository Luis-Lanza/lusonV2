import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CatalogScreen, ChatarraScreen } from './screens';
import type { NavigationRoute, ScreenContext } from './routes';

/**
 * The catalogue's five screens are one section of four hashed screens plus the local tab of the cash
 * motives. The tab is not a hash of its own: it lives over the screen it was opened on, so the only
 * thing that has to hold is that a hashed screen -- a click, a typed hash or the browser's back --
 * replaces the tab with the screen it names, in the render that draws it.
 */

const csrf = 'c'.repeat(43);

function context(route: NavigationRoute): ScreenContext {
  return {
    route,
    csrf,
    metadata: { locations: [{ id: 1, name: 'Almacén' }], brands: ['TOYO'] },
    adminOwner: 'admin-owner',
    navigate: () => {},
  } as unknown as ScreenContext;
}

// Every panel of the section reads on mount; a read that never answers keeps the test on the frame it
// is about, and no control of this section is disabled by a read in flight.
function silentFetch() {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const motives = () => screen.getByRole('button', { name: 'Motivos de caja' });

describe('catalogue screen tabs', () => {
  it('closes the local cash-motive tab when a hashed screen replaces the one it was opened over', () => {
    silentFetch();
    const view = render(<CatalogScreen context={context({ section: 'catalog' })} />);
    expect(screen.getByRole('heading', { name: 'Catálogo de precios' })).toBeInTheDocument();
    fireEvent.click(motives());
    expect(motives()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: 'Motivos de caja' })).toBeInTheDocument();

    view.rerender(<CatalogScreen context={context({ section: 'catalog', screen: 'batteries' })} />);
    // The tab is gone with the screen it was opened over, and the hashed screen is the one pressed.
    expect(screen.queryByRole('heading', { name: 'Motivos de caja' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Baterías del catálogo' })).toBeInTheDocument();
    expect(motives()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Baterías' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the tab over the screen it was opened on and closes it when its own tab is chosen', () => {
    silentFetch();
    const navigate = vi.fn();
    const view = render(<CatalogScreen context={{ ...context({ section: 'catalog', screen: 'prices' }), navigate }} />);
    fireEvent.click(motives());
    expect(motives()).toHaveAttribute('aria-pressed', 'true');
    // A repaint of the same screen neither closes the tab nor presses another one.
    view.rerender(<CatalogScreen context={{ ...context({ section: 'catalog', screen: 'prices' }), navigate }} />);
    expect(motives()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Precios' })).toHaveAttribute('aria-pressed', 'false');
    // Choosing a screen of the section closes it and asks the shell for that screen.
    fireEvent.click(screen.getByRole('button', { name: 'Proveedores' }));
    expect(navigate).toHaveBeenCalledWith({ section: 'catalog', screen: 'suppliers' });
    expect(motives()).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('chatarra screen mount', () => {
  it('mounts the warehouse chatarra screen with its two section tabs', () => {
    silentFetch();
    render(<ChatarraScreen context={context({ section: 'chatarra' })} />);
    expect(screen.getByRole('heading', { name: 'Chatarra y usadas' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Chatarra' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Baterías usadas' })).toBeInTheDocument();
  });
});
