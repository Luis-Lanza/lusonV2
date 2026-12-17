import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import FieldEditor, { type FieldRow } from './FieldEditor';
import { catalogOtherProductsMaxFields } from './catalogOtherProductsModel';

const row = (key: number, overrides: Partial<FieldRow> = {}): FieldRow => ({
  key, name: '', kind: 'number', unit: '', number: '', text: '', ...overrides,
});

function renderEditor(rows: readonly FieldRow[], overrides: {
  disabled?: boolean; onAdd?: () => void; onRemove?: (key: number) => void;
  onChange?: (key: number, patch: Partial<FieldRow>) => void;
} = {}) {
  const onAdd = overrides.onAdd ?? vi.fn();
  const onRemove = overrides.onRemove ?? vi.fn();
  const onChange = overrides.onChange ?? vi.fn();
  render(<FieldEditor prefix="test" rows={rows} disabled={overrides.disabled ?? false}
    onAdd={onAdd} onRemove={onRemove} onChange={onChange} />);
  return { onAdd, onRemove, onChange };
}

function StatefulEditor({ initial }: { initial: FieldRow }) {
  const [rows, setRows] = useState([initial]);
  return <FieldEditor prefix="state" rows={rows} disabled={false}
    onAdd={vi.fn()} onRemove={vi.fn()}
    onChange={(key, patch) => setRows(current => current.map(row => row.key === key ? { ...row, ...patch } : row))} />;
}

describe('the dynamic field editor', () => {
  it('renders one labelled group per field with name, type and value', () => {
    renderEditor([
      row(1, { name: 'volumen en L', unit: 'L', number: '5' }),
      row(2, { name: 'origen', kind: 'text', text: 'importado' }),
    ]);
    const first = within(screen.getByRole('group', { name: 'Campo 1' }));
    expect(first.getByLabelText('Nombre del campo')).toHaveValue('volumen en L');
    expect(first.getByLabelText('Tipo')).toHaveValue('number');
    expect(first.getByLabelText('Unidad (opcional)')).toHaveValue('L');
    expect(first.getByLabelText('Valor')).toHaveValue('5');
    const second = within(screen.getByRole('group', { name: 'Campo 2' }));
    expect(second.getByLabelText('Nombre del campo')).toHaveValue('origen');
    expect(second.getByLabelText('Tipo')).toHaveValue('text');
    expect(second.queryByLabelText('Unidad (opcional)')).not.toBeInTheDocument();
    expect(second.getByLabelText('Valor')).toHaveValue('importado');
  });

  it('shows the optional unit only for a numeric field and drops it on switching to text', () => {
    render(<StatefulEditor initial={row(1)} />);
    const first = within(screen.getByRole('group', { name: 'Campo 1' }));
    expect(first.getByLabelText('Unidad (opcional)')).toBeInTheDocument();
    fireEvent.change(first.getByLabelText('Tipo'), { target: { value: 'text' } });
    expect(first.queryByLabelText('Unidad (opcional)')).not.toBeInTheDocument();
    expect(first.getByLabelText('Valor')).not.toHaveAttribute('inputmode', 'decimal');
  });

  it('reports every field change with its own key and keeps number and text boxes apart', () => {
    const { onChange } = renderEditor([
      row(1, { name: 'volumen en L', unit: 'L', number: '5' }),
      row(2, { name: 'origen', kind: 'text', text: 'importado' }),
    ]);
    const first = within(screen.getByRole('group', { name: 'Campo 1' }));
    fireEvent.change(first.getByLabelText('Nombre del campo'), { target: { value: 'volumen' } });
    expect(onChange).toHaveBeenLastCalledWith(1, { name: 'volumen' });
    fireEvent.change(first.getByLabelText('Unidad (opcional)'), { target: { value: 'mL' } });
    expect(onChange).toHaveBeenLastCalledWith(1, { unit: 'mL' });
    fireEvent.change(first.getByLabelText('Valor'), { target: { value: '7' } });
    expect(onChange).toHaveBeenLastCalledWith(1, { number: '7' });
    const second = within(screen.getByRole('group', { name: 'Campo 2' }));
    fireEvent.change(second.getByLabelText('Valor'), { target: { value: 'nacional' } });
    expect(onChange).toHaveBeenLastCalledWith(2, { text: 'nacional' });
  });

  it('adds a field and removes the row the operator names', () => {
    const onAdd = vi.fn();
    const onRemove = vi.fn();
    renderEditor([row(1), row(2)], { onAdd, onRemove });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar campo' }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Quitar campo 2' }));
    expect(onRemove).toHaveBeenCalledWith(2);
  });

  it('explains an empty field set and offers adding the first one', () => {
    renderEditor([]);
    expect(screen.getByText('Sin campos: el producto se guarda solo con su nombre.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Agregar campo' })).not.toBeDisabled();
  });

  it('disables every control while a write is in flight', () => {
    renderEditor([row(1)], { disabled: true });
    expect(screen.getByRole('button', { name: 'Agregar campo' })).toBeDisabled();
    expect(screen.getByLabelText('Nombre del campo')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Quitar campo 1' })).toBeDisabled();
  });

  it('disables adding a field once the server limit is reached', () => {
    const atLimit = Array.from({ length: catalogOtherProductsMaxFields }, (_, index) => row(index + 1));
    renderEditor(atLimit);
    expect(screen.getByRole('button', { name: 'Agregar campo' })).toBeDisabled();
  });
});
