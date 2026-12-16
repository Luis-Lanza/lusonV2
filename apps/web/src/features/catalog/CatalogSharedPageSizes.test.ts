import { fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import CatalogOtherProducts from './CatalogOtherProducts';
import CatalogSuppliers from './CatalogSuppliers';
import {
  catalogOtherProductsPageSizes, parseCatalogOtherProductPage, validCatalogOtherProductsQuery,
} from './catalogOtherProductsModel';
import {
  parseSupplierCatalogPage, parseSupplierListPage, validSupplierCatalogQuery, validSupplierListQuery,
} from './catalogSuppliersModel';
import { catalogPricesPageSizes } from '../../domains/catalogPricesModel';

const csrf = 'c'.repeat(43);
const json = (body: string) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
const otherProductsPage = JSON.stringify({ products: [], page: 1, page_size: 10, total_products: 0 });
const supplierListPage = JSON.stringify({
  suppliers: [{ id: 3, name: 'Baterías del Sur', contact: '', retired: false, kinds: [], offers: 0 }],
  page: 1, page_size: 10, total_suppliers: 1,
});
const supplierDetail = JSON.stringify({
  id: 3, name: 'Baterías del Sur', contact: '', retired: false, offers: [], kinds: [],
});
const supplierCatalogPage = JSON.stringify({ entries: [], page: 1, page_size: 10, total_entries: 0 });

describe('catalogue page sizes stay within each module server cap', () => {
  it('keeps prices and batteries at 10, 25, 50 and 100', () => {
    expect(catalogPricesPageSizes).toEqual([10, 25, 50, 100]);
  });

  it('keeps other products parser, validator and UI consistent at 10, 25, 50 and 100', async () => {
    expect(catalogOtherProductsPageSizes).toEqual([10, 25, 50, 100]);
    const query = { search: '', page: 1, page_size: 100 };
    expect(validCatalogOtherProductsQuery(query)).toBe(true);
    expect(() => parseCatalogOtherProductPage(otherProductsPage)).not.toThrow();
    expect(() => parseCatalogOtherProductPage(JSON.stringify({ products: [], page: 1, page_size: 100, total_products: 0 })))
      .not.toThrow();
    expect(validCatalogOtherProductsQuery({ ...query, page_size: 15 })).toBe(false);
    expect(validCatalogOtherProductsQuery({ ...query, page_size: 101 })).toBe(false);
    expect(() => parseCatalogOtherProductPage(JSON.stringify({ products: [], page: 1, page_size: 15, total_products: 0 })))
      .toThrow();

    const fetcher = vi.fn<typeof fetch>(async () => json(otherProductsPage));
    render(createElement(CatalogOtherProducts, { csrf, fetcher }));
    const select = await screen.findByLabelText('Productos por página');
    expect([...select.children].map(option => option.textContent)).toEqual(['10', '25', '50', '100']);
  });

  it('keeps suppliers list and catalog parsers, validators and UI consistent at 10, 25, 50 and 100', async () => {
    expect(validSupplierListQuery({ page: 1, page_size: 100 })).toBe(true);
    expect(() => parseSupplierListPage(JSON.stringify({
      suppliers: [], page: 1, page_size: 100, total_suppliers: 0,
    }))).not.toThrow();
    expect(validSupplierListQuery({ page: 1, page_size: 15 })).toBe(false);
    expect(validSupplierListQuery({ page: 1, page_size: 101 })).toBe(false);
    expect(validSupplierCatalogQuery({ kind: '', search: '', page_size: 100 })).toBe(true);
    expect(() => parseSupplierCatalogPage(JSON.stringify({
      entries: [], page: 1, page_size: 100, total_entries: 0,
    }), 1)).not.toThrow();
    expect(validSupplierCatalogQuery({ kind: '', search: '', page_size: 15 })).toBe(false);
    expect(validSupplierCatalogQuery({ kind: '', search: '', page_size: 101 })).toBe(false);

    const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      const url = String(input);
      const method = init.method ?? 'GET';
      if (url.startsWith('/api/suppliers/catalog?')) return json(supplierCatalogPage);
      if (url === '/api/suppliers/3' && method === 'GET') return json(supplierDetail);
      if (url.startsWith('/api/suppliers?')) return json(supplierListPage);
      throw new Error('Unexpected mocked URL: ' + method + ' ' + url);
    });
    render(createElement(CatalogSuppliers, { csrf, fetcher }));
    const listSelect = await screen.findByLabelText('Proveedores por página');
    expect([...listSelect.children].map(option => option.textContent)).toEqual(['10', '25', '50', '100']);
    fireEvent.click(screen.getByRole('button', { name: 'Asignar productos a Baterías del Sur' }));
    const catalogSelect = await screen.findByLabelText('Resultados por página');
    expect([...catalogSelect.children].map(option => option.textContent)).toEqual(['10', '25', '50', '100']);
  });

});
