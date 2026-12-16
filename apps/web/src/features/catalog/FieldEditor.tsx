import { catalogOtherProductsMaxFields, type CatalogOtherFieldKind } from './catalogOtherProductsModel';

/** One field row of the form: every box is a string, and the kind picks the value. */
export interface FieldRow {
  readonly key: number; readonly name: string; readonly kind: CatalogOtherFieldKind;
  readonly unit: string; readonly number: string; readonly text: string;
}

export interface FieldEditorProps {
  prefix: string;
  rows: readonly FieldRow[];
  disabled: boolean;
  onAdd: () => void;
  onRemove: (key: number) => void;
  onChange: (key: number, patch: Partial<FieldRow>) => void;
}

/**
 * The repeatable field rows: the operator picks number or text, writes the value,
 * and a number field admits an optional unit. A text field never offers a unit.
 */
export default function FieldEditor({ prefix, rows, disabled, onAdd, onRemove, onChange }: FieldEditorProps) {
  return <fieldset className="catalog-branches catalog-field-rows">
    <legend>Campos personalizados</legend>
    {rows.length === 0 && <p className="catalog-hint">Sin campos: el producto se guarda solo con su nombre.</p>}
    {rows.map((row, index) => {
      const isText = row.kind === 'text';
      return <fieldset key={row.key} aria-label={`Campo ${index + 1}`}
        className={'catalog-field-row' + (isText ? ' catalog-field-row-text' : '')}>
        <label htmlFor={`${prefix}-field-name-${row.key}`}>Nombre del campo
          <input id={`${prefix}-field-name-${row.key}`} value={row.name} autoComplete="off" disabled={disabled}
            onChange={event => onChange(row.key, { name: event.target.value })} />
        </label>
        <label htmlFor={`${prefix}-field-kind-${row.key}`}>Tipo
          <select id={`${prefix}-field-kind-${row.key}`} value={row.kind} disabled={disabled}
            onChange={event => onChange(row.key, { kind: event.target.value === 'text' ? 'text' : 'number' })}>
            <option value="number">Número</option>
            <option value="text">Texto</option>
          </select>
        </label>
        {!isText && <label htmlFor={`${prefix}-field-unit-${row.key}`}>Unidad (opcional)
          <input id={`${prefix}-field-unit-${row.key}`} value={row.unit} autoComplete="off" disabled={disabled}
            onChange={event => onChange(row.key, { unit: event.target.value })} />
        </label>}
        <label htmlFor={`${prefix}-field-value-${row.key}`}>Valor
          <input id={`${prefix}-field-value-${row.key}`} inputMode={isText ? undefined : 'decimal'}
            value={isText ? row.text : row.number} autoComplete="off" disabled={disabled}
            onChange={event => onChange(row.key, isText
              ? { text: event.target.value } : { number: event.target.value })} />
        </label>
        <button type="button" className="catalog-cancel catalog-field-row-remove" disabled={disabled}
          aria-label={`Quitar campo ${index + 1}`} onClick={() => onRemove(row.key)}>Quitar campo</button>
      </fieldset>;
    })}
    <div className="catalog-field-add">
      <button type="button" className="catalog-clear-filters" disabled={disabled || rows.length >= catalogOtherProductsMaxFields}
        onClick={onAdd}>Agregar campo</button>
    </div>
  </fieldset>;
}
