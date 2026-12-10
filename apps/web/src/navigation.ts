import { entryForHash, hashOfRoute, type NavigationRoute } from './app/routes';
import { transferDetailPath } from './domains/transferModel';

/**
 * The hash a session reads and writes. The hash-to-screen mapping itself is the route table's
 * (`app/routes.ts`): this module only reads the hash the browser holds and writes the one a route
 * states, so a screen added to the table is reachable without touching a second list.
 */

export type { NavigationRoute };

export function readNavigation(): NavigationRoute {
  const hash = window.location.hash;
  const entry = entryForHash(hash);
  if (entry) return entry.route;
  const match = /^#\/transferencias\/([^/]+)$/.exec(hash);
  if (match) {
    try {
      transferDetailPath(match[1]);
      return { section: 'transfers', id: match[1] };
    } catch { /* Invalid routes never become API requests. */ }
  }
  return { section: 'inventory' };
}

export function navigationHash(route: NavigationRoute): string {
  return hashOfRoute(route);
}

export function writeNavigation(route: NavigationRoute, replace = false) {
  const hash = navigationHash(route);
  if (window.location.hash !== hash) window.history[replace ? 'replaceState' : 'pushState'](null, '', hash);
}
