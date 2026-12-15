import { Icon } from '../shared/ui/icons';
import { groupItems } from '../domains/model';
import type { Item, StockFilter } from '../domains/model';
import type { Controller } from '../useInventory';
import type { ScreenProps } from './routes';
import '../inventory.css';

/**
 * The inventory screen: the table the shell refuses every hash to, and the one screen nothing gates.
 * It moved here out of `App.tsx` unchanged, so the route table can state it as the fallback entry.
 * The visual structure lives inside `.inventory-view`; its rules are in `inventory.css` so the
 * shared selectors of `style.css` stay untouched for the other screens.
 */

function Available({ item }: { item: Item }) {
  return <span className={item.available === 0n ? 'available zero' : 'available'}>{item.available.toString()}{item.available === 0n && <small className="badge">Sin disponible</small>}</span>;
}

function StockTable({ items, locationName }: { items: Item[]; locationName: string }) {
  return <div className="table-scroll">
    <table>
      <caption className="sr-only">Inventario de {locationName}</caption>
      <thead><tr>{['Producto', 'Detalle', 'Existencias', 'Reservadas', 'Disponibles'].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{items.map(item => <tr key={item.variant_id} data-variant-id={item.variant_id} data-catalog-entry-id={item.catalog_entry_id} data-kind={item.kind}>
        <td className="product-cell"><span className="name">{item.name}</span>{item.kind === 'other' && <small className="tag">Otro producto</small>}</td>
        <td className="detail">{item.detail === item.name ? '' : item.detail}</td>
        <td className="stock-figure stock-existing"><span className="stock-number">{item.existing.toString()}</span></td>
        <td className="stock-figure stock-reserved"><span className="stock-number">{item.reserved.toString()}</span></td>
        <td className="stock-figure stock-available"><Available item={item} /></td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function Cards({ items }: { items: Item[] }) {
  return <div className="cards">{groupItems(items).map(group => {
    const first = group[0];
    return <article className="product-card" key={first.catalog_entry_id} data-catalog-entry-id={first.catalog_entry_id} data-kind={first.kind}>
      <header><h2><i />{first.name}</h2><small className="badge">{group.length} {group.length === 1 ? 'variante' : 'variantes'}</small></header>
      <div className="variants">{group.map(item => <div className="variant" key={item.variant_id} data-variant-id={item.variant_id}>
        <div className="variant-top"><div className="detail-label"><strong className="detail">{item.detail === item.name ? '' : item.detail}</strong>{item.kind === 'other' && <span className="tag">Otro producto</span>}</div><div className="quantity"><small>Disponibles</small><Available item={item} /></div></div>
        <div className="variant-bottom"><span className="variant-metric existing-metric">Existencias: <b>{item.existing.toString()}</b></span><span className="variant-metric reserved-metric">Reservadas: <b>{item.reserved.toString()}</b></span></div>
      </div>)}</div>
    </article>;
  })}</div>;
}
const kindOptions = [['all', 'Todas'], ['battery', 'Baterías'], ['other', 'Otros productos']] as const;
function Pager({ state }: { state: Controller }) {
  const { data, query } = state;
  const total = data?.total_variants ?? 0;
  const first = data?.items.length ? (data.page - 1) * data.page_size + 1 : 0;
  const last = data?.items.length ? first + data.items.length - 1 : 0;
  return <footer className="pager">
    <span className="range" aria-live="polite">{data ? <>Mostrando <strong>{first}–{last}</strong> de <strong>{total}</strong> variantes</> : state.loading ? 'Consultando variantes…' : 'Sin resultados cargados.'}</span>
    <div className="page-controls"><label htmlFor="page-size">Filas por página</label><select id="page-size" value={query.size} disabled={state.authBusy} onChange={e => state.change({ size: Number(e.target.value) })}>{[10, 25, 50].map(n => <option key={n} value={n}>{n}</option>)}</select>
      <button type="button" aria-label="Página anterior" disabled={!data || query.page <= 1 || state.authBusy} onClick={() => state.change({ page: query.page - 1 }, true)}>‹<span>Anterior</span></button>
      <span className="current-page" aria-current="page">{query.page}</span>
      <button type="button" aria-label="Página siguiente" disabled={!data || query.page * query.size >= total || query.page >= 1000000 || state.authBusy} onClick={() => state.change({ page: query.page + 1 }, true)}><span>Siguiente</span>›</button>
    </div>
  </footer>;
}

export default function InventoryScreen({ context }: ScreenProps) {
  const { state, identity, warehouse, metadata, recoverable, creationAvailable, openCreation } = context;
  const { query, data } = state;
  const mobile = context.mobile;
  // The stock screen is the one surface where both kinds are visible at once, and both the
  // kind filter and the stock filter belong to the caller's own listing, exactly as the read
  // treats them: a branch reads its own product stock and its own low stock too. Consulting
  // another location is read-only, so it never shows a selection that read ignores.
  const ownListing = query.location === identity.location.id;
  // Products alone never send the battery attributes, which the endpoint would
  // otherwise apply to them.
  const productsOnly = ownListing && query.kind === 'other';
  // The empty state speaks of the low stock only when the read was the narrowed one.
  const lowStockListing = ownListing && query.stock === 'low';
  const selected = metadata?.locations.find(l => l.id === query.location);
  return <div className="inventory-view">
      {recoverable && <section className="creation-recovery" aria-label="Recuperación de solicitud"><p>{recoverable.phase === 'ready' ? 'Tenés una revisión preparada, todavía no enviada.' : 'Tenés un intento pendiente de confirmación.'}</p>
        <button type="button" disabled={!creationAvailable} onClick={openCreation}>{recoverable.phase === 'ready' ? 'Retomar revisión' : 'Retomar misma solicitud'}</button>
        <p>Recargar o cerrar la pestaña pierde esta recuperación en memoria.</p></section>}
      <section className="inventory-heading">
        <div className="title-row"><div><h1>Inventario</h1><p>Consulta de existencias y disponibilidad en almacén y red de sucursales.</p></div><button className="primary transfer-cta" type="button" disabled={!creationAvailable} onClick={openCreation}><Icon name={warehouse ? 'transfer' : 'plus'} /><span className="desktop-cta">Nueva transferencia</span><span className="mobile-cta">Crear envío</span></button></div>
        <fieldset className="location-tabs" hidden={mobile} aria-label="Vista de stock"><span>Vista de stock:</span>{metadata?.locations.map(l => <button type="button" key={l.id} aria-pressed={query.location === l.id} disabled={state.authBusy} onClick={() => state.change({ location: l.id })}>{l.name}<small>{l.id === identity.location.id ? 'Mi ubicación · Consulta' : 'Solo consulta'}</small></button>)}</fieldset>
      </section>
      <section className="mobile-location" hidden={!mobile}>
        <label htmlFor="consult-location">Consultar ubicación</label><select id="consult-location" value={query.location} disabled={!metadata || state.authBusy} onChange={e => state.change({ location: Number(e.target.value) })}>{metadata?.locations.map(l => <option key={l.id} value={l.id}>{l.name} ({l.id === identity.location.id ? 'Mi ubicación · Consulta' : 'Solo consulta'})</option>)}</select>
        <strong>Estado: {selected?.id === identity.location.id ? 'Mi ubicación · Solo consulta' : 'Solo consulta'}</strong><p>La consulta a otras ubicaciones es de solo lectura y no reasigna la cuenta activa.</p>
      </section>
      <section className="filters" aria-label="Filtros de inventario">
        {ownListing && <div className="filter-field kind-field"><span className="filter-label" aria-hidden="true">Tipo de producto</span>
          <fieldset className="kind-filter" aria-label="Filtrar por tipo de producto">
            {kindOptions.map(([kind, label]) => <button type="button" key={kind} aria-pressed={query.kind === kind} disabled={state.authBusy} onClick={() => state.change({ kind })}>{label}</button>)}
          </fieldset>
        </div>}
        {ownListing && <div className="filter-field stock-field"><label htmlFor="stock">Stock</label><select id="stock" value={query.stock ?? 'all'} disabled={state.authBusy} onChange={e => state.change({ stock: e.target.value as StockFilter })}><option value="all">Todo el stock</option><option value="low">Stock bajo (físico)</option></select></div>}
        <div className="search-field filter-field"><label htmlFor="search">Buscar marca, modelo o nombre</label><div className="search-control"><Icon name="search" /><input id="search" type="search" placeholder="Buscar marca, modelo o nombre…" value={query.search} disabled={state.authBusy} onChange={e => state.change({ search: e.target.value })} aria-describedby="results-message" /></div></div>
        <div className="filter-pair brand-polarity-field">
          <div><label htmlFor="brand">Marca</label><select id="brand" value={query.brand} disabled={productsOnly || !metadata || state.authBusy} aria-describedby={productsOnly ? 'battery-filter-note' : undefined} onChange={e => state.change({ brand: e.target.value })}><option value="">Todas las marcas</option>{metadata?.brands.map(b => <option key={b} value={b}>{b}</option>)}</select></div>
          <div><label htmlFor="polarity">Polaridad</label><select id="polarity" value={query.polarity} disabled={productsOnly || state.authBusy} aria-describedby={productsOnly ? 'battery-filter-note' : undefined} onChange={e => state.change({ polarity: e.target.value as '' | 'L' | 'R' })}><option value="">Todas</option><option value="L">Izquierda [L]</option><option value="R">Derecha [R]</option></select></div>
        </div>
        {productsOnly && <p className="message" id="battery-filter-note">Marca y polaridad son atributos de las baterías: no se aplican a otros productos.</p>}
      </section>
      <div className="formula"><Icon name="info" /><p><strong>Regla de cálculo:</strong> Disponible = existencias − reservadas. Las unidades reservadas permanecen físicamente en almacén hasta confirmación de salida.</p></div>
      <section className="results" aria-label="Resultados de inventario" aria-busy={state.loading}>
        <div id="results-message" aria-live="polite">{state.loading && <p role="status" className="message">Cargando inventario…</p>}{state.resultsError && <div className="message" role="alert">{state.resultsError}<button type="button" onClick={state.retryInventory} disabled={state.authBusy}>Reintentar</button></div>}{data?.items.length === 0 && <p role="status" className="message">{lowStockListing ? 'No hay variantes con stock bajo (físico) para esta consulta.' : 'No hay variantes para esta consulta.'}</p>}</div>
        {data && data.items.length > 0 && <>{!mobile && <StockTable items={data.items} locationName={data.location.name} />}{mobile && <Cards items={data.items} />}</>}
        <Pager state={state} />
      </section>
  </div>;
}
