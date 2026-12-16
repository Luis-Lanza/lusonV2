import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Kind, VariantIdentity } from '../../domains/model';
import { identityOf, validSearch } from '../../domains/model';
import { createStockEntryAPI, StockEntryAPIError } from './stockEntryAPI';
import {
  canonicalStockEntryInput, newStockEntryOperationKey, stockEntryDocumentSummary, stockEntryErrorMessages,
  stockEntryFailureIsDefinite, stockEntryKindLabels, stockEntryKinds, stockEntryMaxLines, stockEntryMaxNote,
  stockEntryMaxQuantity,
  groupSupplierCatalog, supplierCatalogGroupDraftUnits, supplierCatalogGroupKeyOf, supplierCatalogProductCount,
  supplierCatalogProductDraftUnits,
  stockSupplierDraftNotOffered, stockSupplierNoOffers, stockSupplierRequired, readStockSupplierChoices,
  unofferedStockEntryVariantIDs, validStockQuantity,
  type StockEntryErrorCode, type StockEntryInput, type SupplierCatalogProduct, type SupplierCatalogRow,
  type SupplierChoice,
} from './stockEntryModel';
import {
  clearStockEntryDraft, readStockEntryDraft, writeStockEntryDraft,
  type StockEntryDraft, type StockEntryDraftLine,
} from './stockEntryDraft';
import { parseStockEntryPaste, previewStockEntryPaste, type StockEntryPasteProblem } from './stockEntryPaste';
import { stockWindowFallbackViewport, stockWindowRange, stockWindowRowHeight } from './stockEntryWindow';
import './stock-entry.css';

// One line of the draft: the identity of the picked variant plus the quantity as
// the user typed it. Nothing battery-specific is added to a product line.
interface DocumentLine extends VariantIdentity { readonly quantity: string }
interface CatalogState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly items: readonly SupplierCatalogRow[];
  readonly problem: string;
}
interface CatalogDeskRow {
  readonly groupKey: string;
  readonly product: SupplierCatalogProduct;
  readonly variant: SupplierCatalogRow;
  readonly index: number;
}
// The suppliers the screen can choose from are their own read: a failed read
// never leaves a picker or a document behind. Every active supplier is here, not
// only the first page of them, so the one that sorts last is as selectable as the
// one that sorts first.
interface SupplierState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly choices: readonly SupplierChoice[];
  readonly problem: string;
}
export interface StockEntryCreateProps {
  // The parent remounts this section per session fence, so a rotated session or
  // CSRF token can never publish a result into a newer warehouse session.
  csrf: string;
  fetcher?: typeof globalThis.fetch;
  onBack?: () => void;
}
const supplierUnavailable = 'No se pudo consultar la lista de proveedores. Revisá la conexión e intentá de nuevo.';
const supplierCatalogUnavailable =
  'No se pudo consultar el catálogo del proveedor elegido. Revisá la conexión e intentá de nuevo.';
// What the supplier brings in, said before choosing it, so an empty supplier is
// obvious and never a surprise inside the picker. One count per concept: the
// catalogue counts products and the document counts lines.
const offerCount = (choice: SupplierChoice) => choice.offers === 0
  ? 'Sin productos asignados'
  : `${choice.offers} ${choice.offers === 1 ? 'producto' : 'productos'}`;
const supplierName = (supplier: { readonly name: string } | null) => supplier === null ? 'sin proveedor' : supplier.name;
const countLabel = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
// The accessible name of a picker row. A battery is named by its brand and model
// because the row no longer repeats the brand inside the group.
const variantName = (row: SupplierCatalogRow) => row.battery === null ? row.name : `${row.battery.brand} ${row.battery.model}`;
// The draft names the exact variant, so the two lines of one product (its two
// polarities) are never two controls with the same accessible name.
const lineName = (line: VariantIdentity) =>
  line.battery === null ? line.name : `${line.name} polaridad ${line.battery.polarity}`;
const lineDetail = (line: VariantIdentity) =>
  line.battery === null ? line.detail : `${line.battery.capacity_ah} Ah · Polaridad ${line.battery.polarity}`;
// The paste preview names every reason a pasted line cannot join the document,
// in the same Spanish the rest of the desk speaks.
function pasteProblemLabel(problem: StockEntryPasteProblem | null): string {
  switch (problem) {
    case 'duplicate': return 'Duplicada: ya está en el documento';
    case 'unmatched': return 'Sin coincidencia en el catálogo';
    case 'invalid-quantity': return 'Cantidad inválida';
    case 'missing-product': return 'Falta el producto';
    case 'excess': return `Supera el máximo de ${stockEntryMaxLines} líneas`;
    default: return 'Se agrega';
  }
}

export default function StockEntryCreate({ csrf, fetcher = globalThis.fetch, onBack }: StockEntryCreateProps) {
  const api = useMemo(() => createStockEntryAPI(fetcher), [fetcher]);
  // The document names the supplier whose products it brings in: the supplier is
  // chosen first and nothing is read or saved until it is.
  const [supplier, setSupplier] = useState<SupplierChoice | null>(null);
  const [supplierSwitch, setSupplierSwitch] = useState<{ next: SupplierChoice; trigger: HTMLElement } | null>(null);
  const supplierDialog = useRef<HTMLElement>(null);
  const [suppliersState, setSuppliersState] = useState<SupplierState>(
    { phase: 'loading', choices: [], problem: supplierUnavailable });
  const [suppliersRevision, setSuppliersRevision] = useState(0);
  // The document declares its kind, and the kind is chosen before any catalog or
  // document appears: one document never mixes the two kinds.
  const [kind, setKind] = useState<Kind | null>(null);
  const [kindSwitch, setKindSwitch] = useState<{ next: Kind; trigger: HTMLButtonElement } | null>(null);
  const kindDialog = useRef<HTMLElement>(null);
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);
  const [catalog, setCatalog] = useState<CatalogState>(
    { phase: 'loading', items: [], problem: supplierCatalogUnavailable });
  // The catalogue is shown as products grouped by brand (H): the group where the
  // operator is working opens by default, everything else stays collapsed, and
  // 'all' is the state the "Ver todos los productos" row sets.
  const [expandedGroups, setExpandedGroups] = useState<readonly string[] | 'all' | null>(null);
  const [lines, setLines] = useState<readonly DocumentLine[]>([]);
  const [note, setNote] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [pasteOpen, setPasteOpen] = useState<{ trigger: HTMLElement | null } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState<{ trigger: HTMLElement | null } | null>(null);
  const [confirmError, setConfirmError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  // The browser draft is read once per mount; while it is being restored the
  // auto-save stays off so the empty initial desk never overwrites it.
  const [initialDraft] = useState<StockEntryDraft | null>(() => readStockEntryDraft());
  const [resumed, setResumed] = useState(false);
  const draftSavingEnabled = useRef(initialDraft === null);
  const pendingDraftLines = useRef<readonly StockEntryDraftLine[] | null>(
    initialDraft === null ? null : initialDraft.lines);
  const restoreApplied = useRef(false);
  const skipNextSave = useRef(false);
  const [catalogScrollTop, setCatalogScrollTop] = useState(0);
  const [catalogViewport, setCatalogViewport] = useState(stockWindowFallbackViewport);
  const [focusedVariantID, setFocusedVariantID] = useState<number | null>(null);
  const [docScrollTop, setDocScrollTop] = useState(0);
  const [docViewport, setDocViewport] = useState(stockWindowFallbackViewport);
  const [focusedLineVariantID, setFocusedLineVariantID] = useState<number | null>(null);
  // Every variant the chosen supplier actually offered while this document was
  // being typed: a line outside it can never be confirmed (S5).
  const offered = useRef<Set<number>>(new Set());
  const lifetime = useRef(new AbortController());
  const mounted = useRef(true);
  const pending = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const pasteButton = useRef<HTMLButtonElement>(null);
  const pasteDialog = useRef<HTMLElement>(null);
  const confirmDialog = useRef<HTMLElement>(null);
  const pasteTextarea = useRef<HTMLTextAreaElement>(null);
  const pasteRows = useMemo(() => parseStockEntryPaste(pasteText), [pasteText]);
  const pasteDocumentLines = useMemo(() => lines.map(line => ({ variant_id: line.variant_id })), [lines]);
  const pastePreview = useMemo(
    () => previewStockEntryPaste(pasteRows, catalog.items, pasteDocumentLines),
    [pasteRows, catalog.items, pasteDocumentLines],
  );
  // One key per unchanged draft: an uncertain retry replays exactly, an edit becomes a new document.
  const operationKey = useRef<string | null>(null);
  useEffect(() => {
    const flight = lifetime.current;
    mounted.current = true;
    return () => { mounted.current = false; flight.abort(); };
  }, []);

  // The supplier choices the picker offers, asked again on every generation of the read: the descriptor holds the
  // reader and that generation, so it is built once per generation and never once per render.
  const suppliersRequest = useMemo(() => ({
    generation: suppliersRevision,
    read: (page: number, pageSize: number, signal?: AbortSignal) => api.suppliers(page, pageSize, signal),
  }), [api, suppliersRevision]);
  useEffect(() => {
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setSuppliersState(current => ({ phase: 'loading', choices: current.choices, problem: supplierUnavailable }));
    void (async () => {
      try {
        // The supplier read admits only page and page_size and has no search, so the
        // picker walks every page the server itself counted instead of the first
        // one: a search over one page would only search the fifty suppliers that page
        // already holds, and a supplier that sorts last would stay unreachable.
        const choices = await readStockSupplierChoices(suppliersRequest.read, controller.signal);
        if (!alive()) return;
        setSuppliersState({ phase: 'ready', choices, problem: '' });
      } catch {
        if (alive()) setSuppliersState(current => ({ ...current, phase: 'error', problem: supplierUnavailable }));
      }
    })();
    return () => controller.abort();
  }, [suppliersRequest]);

  // A valid draft restores its supplier, kind and note once the supplier read is
  // ready; its lines wait for the catalogue so every line keeps the exact
  // identity of the variant the supplier actually offers. The restore yields to
  // the first tick so an operator who starts another document immediately is
  // never overridden by the stored draft.
  useEffect(() => {
    if (suppliersState.phase !== 'ready' || initialDraft === null || restoreApplied.current) return;
    const timer = setTimeout(() => {
      if (restoreApplied.current) return;
      restoreApplied.current = true;
      const choice = suppliersState.choices.find(candidate => candidate.id === initialDraft.supplier_id);
      if (choice === undefined) {
        pendingDraftLines.current = null;
        draftSavingEnabled.current = true;
        return;
      }
      operationKey.current = null;
      offered.current = new Set();
      setSupplier(choice);
      const draftedKind = initialDraft.kind;
      const restoredKind = choice.kinds.includes(draftedKind)
        ? draftedKind : (choice.kinds.length === 1 ? choice.kinds[0] : null);
      setKind(restoredKind);
      setNote(initialDraft.note);
      setSearch('');
      setStatus('');
      setCatalog({ phase: 'loading', items: [], problem: supplierCatalogUnavailable });
      setExpandedGroups(null);
      setLines([]);
      setCatalogScrollTop(0);
      setDocScrollTop(0);
      setFocusedVariantID(null);
      setFocusedLineVariantID(null);
      setResumed(true);
      if (initialDraft.lines.length === 0 || restoredKind === null) {
        pendingDraftLines.current = null;
        draftSavingEnabled.current = true;
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [suppliersState, initialDraft]);

  // The draft lines join the document once their catalogue is ready, keeping
  // the stored quantity text and dropping variants the catalogue no longer offers.
  useEffect(() => {
    if (catalog.phase !== 'ready' || pendingDraftLines.current === null) return;
    const pending = pendingDraftLines.current;
    pendingDraftLines.current = null;
    const restored: DocumentLine[] = [];
    for (const draftLine of pending) {
      const item = catalog.items.find(candidate => candidate.variant_id === draftLine.variant_id);
      if (item === undefined) continue;
      restored.push({ ...identityOf(item), quantity: draftLine.quantity });
    }
    setLines(restored);
    draftSavingEnabled.current = true;
  }, [catalog.phase, catalog.items]);

  // Every change of the draft state persists the document in this browser.
  useEffect(() => {
    if (!draftSavingEnabled.current) return;
    if (supplier === null || kind === null) return;
    if (skipNextSave.current) { skipNextSave.current = false; return; }
    writeStockEntryDraft({
      supplier_id: supplier.id,
      kind,
      note,
      lines: lines.map(line => ({ variant_id: line.variant_id, quantity: line.quantity })),
    });
  }, [supplier, kind, note, lines]);

  // The supplier's catalogue, described once per supplier, kind, search and generation: nothing is read before
  // the supplier and its kind are chosen, and only that supplier's catalogue is read after -- there is no
  // all-products path.
  const catalogRequest = useMemo(() => ({ supplier, kind, search, generation: revision }),
    [supplier, kind, search, revision]);
  useEffect(() => {
    const supplierChoice = catalogRequest.supplier;
    const kindChoice = catalogRequest.kind;
    if (supplierChoice === null || kindChoice === null) return;
    if (!validSearch(catalogRequest.search)) {
      setCatalog({ phase: 'error', items: [], problem: 'La búsqueda admite hasta 128 bytes UTF-8, sin caracteres inválidos.' });
      return;
    }
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setCatalog({ phase: 'loading', items: [], problem: supplierCatalogUnavailable });
    void (async () => {
      try {
        const items = await api.supplierCatalog(supplierChoice.id, kindChoice, catalogRequest.search, controller.signal);
        if (!alive()) return;
        // Every row the supplier answered with is a variant this draft may name,
        // whatever the current search hides afterwards.
        for (const item of items) offered.current.add(item.variant_id);
        setCatalog({ phase: 'ready', items, problem: '' });
      } catch {
        if (alive()) setCatalog({ phase: 'error', items: [], problem: supplierCatalogUnavailable });
      }
    })();
    return () => controller.abort();
  }, [api, catalogRequest]);

  const catalogGroups = useMemo(() => groupSupplierCatalog(catalog.items), [catalog.items]);
  // A group key of a catalogue that is gone is dropped, so a search never leaves
  // every group closed behind it.
  useEffect(() => {
    setExpandedGroups(current => {
      if (current === null || current === 'all') return current;
      const kept = current.filter(key => catalogGroups.some(group => group.key === key));
      return kept.length === current.length ? current : kept;
    });
  }, [catalogGroups]);
  // The window reads the real height of each scroll region as it mounts; before it
  // is measured, the shared fallback viewport keeps the first slice rendered.
  const measureCatalogScroll = useCallback((element: HTMLElement | null) => {
    if (element === null) return;
    const height = element.clientHeight > 0 ? element.clientHeight : stockWindowFallbackViewport;
    setCatalogViewport(current => current === height ? current : height);
  }, []);
  const measureDocScroll = useCallback((element: HTMLElement | null) => {
    if (element === null) return;
    const height = element.clientHeight > 0 ? element.clientHeight : stockWindowFallbackViewport;
    setDocViewport(current => current === height ? current : height);
  }, []);

  function forgetAttempt() { operationKey.current = null; }
  // The supplier is the first decision of the document: choosing another one is a
  // new document, and no line is ever migrated to the new supplier's catalogue.
  function applySupplier(next: SupplierChoice) {
    forgetAttempt();
    offered.current = new Set();
    pendingDraftLines.current = null;
    draftSavingEnabled.current = true;
    restoreApplied.current = true;
    setResumed(false);
    setSupplier(next);
    setSupplierSwitch(null);
    setKindSwitch(null);
    // A supplier that offers a single kind needs no second decision, and a
    // supplier without products needs no picker at all.
    setKind(next.kinds.length === 1 ? next.kinds[0] : null);
    setSearch('');
    setCatalog({ phase: 'loading', items: [], problem: supplierCatalogUnavailable });
    setExpandedGroups(null);
    setLines([]);
    setNote('');
    setStatus('');
    setCatalogScrollTop(0);
    setDocScrollTop(0);
    setFocusedVariantID(null);
    setFocusedLineVariantID(null);
  }
  function chooseSupplier(next: SupplierChoice, trigger: HTMLElement) {
    if (busy || pending.current || supplierSwitch || kindSwitch || next.retired || next.id === supplier?.id) return;
    // With nothing typed the change costs nothing; a draft with a line is
    // discarded only after the deliberate confirmation.
    if (lines.length === 0) { applySupplier(next); return; }
    setSupplierSwitch({ next, trigger });
  }
  function closeSupplierSwitch() {
    const trigger = supplierSwitch?.trigger;
    setSupplierSwitch(null);
    if (trigger?.isConnected) trigger.focus();
  }
  // Focus moves into the confirmation as soon as it exists.
  useEffect(() => {
    if (supplierSwitch) supplierDialog.current?.focus();
  }, [supplierSwitch]);
  // A kind change is a new document: the draft of the other kind is discarded
  // whole, and no line is ever migrated to the new kind.
  function applyKind(next: Kind) {
    forgetAttempt();
    offered.current = new Set();
    pendingDraftLines.current = null;
    draftSavingEnabled.current = true;
    restoreApplied.current = true;
    setResumed(false);
    setKind(next);
    setKindSwitch(null);
    setSearch('');
    setExpandedGroups(null);
    setLines([]);
    setNote('');
    setStatus('');
    setCatalogScrollTop(0);
    setDocScrollTop(0);
    setFocusedVariantID(null);
    setFocusedLineVariantID(null);
  }
  function chooseKind(next: Kind, trigger: HTMLButtonElement) {
    if (busy || pending.current || kindSwitch || next === kind) return;
    // Only the kinds the chosen supplier offers are ever offered here.
    if (supplier === null || !supplier.kinds.includes(next)) return;
    // With nothing loaded the change costs nothing; a document with a line is
    // discarded only after the deliberate confirmation.
    if (lines.length === 0) { applyKind(next); return; }
    setKindSwitch({ next, trigger });
  }
  function closeKindSwitch() {
    const trigger = kindSwitch?.trigger;
    setKindSwitch(null);
    if (trigger?.isConnected) trigger.focus();
  }
  // Discarding is explicit: the stored draft is removed and the desk returns to
  // its empty state, with no supplier, no kind and no document lines.
  function discardDraft() {
    if (busy || pending.current) return;
    clearStockEntryDraft();
    forgetAttempt();
    offered.current = new Set();
    pendingDraftLines.current = null;
    draftSavingEnabled.current = true;
    restoreApplied.current = true;
    setResumed(false);
    setSupplier(null);
    setSupplierSwitch(null);
    setKind(null);
    setKindSwitch(null);
    setSearch('');
    setCatalog({ phase: 'loading', items: [], problem: supplierCatalogUnavailable });
    setExpandedGroups(null);
    setLines([]);
    setNote('');
    setStatus('');
    setPasteText('');
    setPasteOpen(null);
    setConfirmOpen(null);
    setConfirmError('');
    setCatalogScrollTop(0);
    setDocScrollTop(0);
    setFocusedVariantID(null);
    setFocusedLineVariantID(null);
  }
  // Focus moves into the confirmation as soon as it exists.
  useEffect(() => {
    if (kindSwitch) kindDialog.current?.focus();
  }, [kindSwitch]);

  function add(row: SupplierCatalogRow, groupKey: string | null) {
    // Only a row of the chosen supplier's catalogue is a line of this document.
    if (!offered.current.has(row.variant_id)) { setStatus(stockSupplierDraftNotOffered); return; }
    forgetAttempt();
    // Adding never hides the row that was just used: an explicit grouping keeps
    // the group of the new line open.
    setExpandedGroups(current => current === null || current === 'all' || groupKey === null
      || current.includes(groupKey) ? current : [...current, groupKey]);
    const label = lineName(identityOf(row));
    const current = lines.find(line => line.variant_id === row.variant_id);
    if (current) {
      const previous = Number(current.quantity);
      const quantity = validStockQuantity(previous) ? Math.min(previous + 1, stockEntryMaxQuantity) : 1;
      setLines(lines.map(line => line.variant_id === row.variant_id ? { ...line, quantity: String(quantity) } : line));
      setStatus(`${label} ya estaba en el documento: ahora ${quantity} ${quantity === 1 ? 'unidad' : 'unidades'}.`);
      return;
    }
    setLines([...lines, { ...identityOf(row), quantity: '1' }]);
    setStatus(`${label} agregado al documento.`);
  }
  function setQuantity(variant: number, value: string) {
    if (!/^\d{0,7}$/.test(value)) return;
    forgetAttempt(); setStatus('');
    setLines(lines.map(line => line.variant_id === variant ? { ...line, quantity: value } : line));
  }
  function removeLine(variant: number) {
    forgetAttempt(); setStatus('');
    setLines(lines.filter(line => line.variant_id !== variant));
  }
  const openPaste = useCallback((trigger: HTMLElement | null) => {
    if (busy || pending.current || supplierSwitch || kindSwitch || pasteOpen) return;
    setPasteText('');
    setPasteOpen({ trigger: trigger ?? pasteButton.current });
  }, [busy, supplierSwitch, kindSwitch, pasteOpen]);
  function restorePasteFocus(target: HTMLElement | null) {
    const element = target !== null && target.isConnected ? target : pasteButton.current;
    if (element?.isConnected) element.focus();
  }
  function closePaste() {
    const trigger = pasteOpen?.trigger ?? null;
    setPasteOpen(null);
    setPasteText('');
    restorePasteFocus(trigger);
  }
  function openConfirm(trigger: HTMLElement) {
    if (busy || pending.current || supplierSwitch || kindSwitch || pasteOpen || confirmOpen) return;
    if (supplier === null || kind === null) return;
    setConfirmError('');
    setConfirmOpen({ trigger });
  }
  function restoreConfirmFocus(target: HTMLElement | null) {
    if (target === null || !target.isConnected) return;
    if (target instanceof HTMLButtonElement && target.disabled) return;
    target.focus();
  }
  function closeConfirm() {
    if (busy || pending.current) return;
    const trigger = confirmOpen?.trigger ?? null;
    setConfirmOpen(null);
    setConfirmError('');
    restoreConfirmFocus(trigger);
  }
  // Focus moves into the confirmation as soon as it exists.
  useEffect(() => {
    if (confirmOpen) confirmDialog.current?.focus();
  }, [confirmOpen]);
  function applyPaste() {
    if (busy || pending.current || pastePreview.totals.added === 0) return;
    const added: DocumentLine[] = [];
    for (const row of pastePreview.rows) {
      if (row.problem !== null || row.variant_id === null || row.source.quantity === null) continue;
      const source = catalog.items.find(item => item.variant_id === row.variant_id);
      if (source === undefined) continue;
      added.push({ ...identityOf(source), quantity: String(row.source.quantity) });
    }
    if (added.length === 0) return;
    const trigger = pasteOpen?.trigger ?? null;
    const excess = pastePreview.totals.excess;
    forgetAttempt();
    setLines([...lines, ...added]);
    const verb = added.length === 1 ? 'Se agregó' : 'Se agregaron';
    const message = `${verb} ${countLabel(added.length, 'línea', 'líneas')} al documento.`;
    setStatus(excess > 0
      ? `${message} ${countLabel(excess, 'línea', 'líneas')} no se ${excess === 1 ? 'agregó' : 'agregaron'}: `
        + `el documento admite hasta ${stockEntryMaxLines} líneas.`
      : message);
    setPasteOpen(null);
    setPasteText('');
    restorePasteFocus(trigger);
  }
  // The overlay opens with its textarea ready for paste.
  useEffect(() => {
    if (pasteOpen) pasteTextarea.current?.focus();
  }, [pasteOpen]);
  // The desk shortcuts stay inert whenever another dialog owns the screen.
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const editing = target !== null
        && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT'
          || target.isContentEditable);
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !editing) {
        if (supplier === null || kind === null || supplierSwitch || kindSwitch || pasteOpen || confirmOpen) return;
        const field = searchInput.current;
        if (field === null || !field.isConnected) return;
        event.preventDefault();
        field.focus();
        return;
      }
      if (event.key.toLowerCase() === 'p' && event.altKey && !event.ctrlKey && !event.metaKey) {
        if (supplier === null || kind === null || busy || supplierSwitch || kindSwitch || pasteOpen || confirmOpen) return;
        event.preventDefault();
        const active = document.activeElement;
        const focused = active instanceof HTMLElement && active !== document.body ? active : pasteButton.current;
        openPaste(focused);
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [supplier, kind, busy, supplierSwitch, kindSwitch, pasteOpen, confirmOpen, openPaste]);

  const quantitiesValid = lines.every(line => validStockQuantity(Number(line.quantity)));
  const totalUnits = lines.reduce((total, line) => total + (validStockQuantity(Number(line.quantity)) ? Number(line.quantity) : 0), 0);

  async function confirm() {
    if (busy || pending.current) return;
    const fail = (message: string) => { setStatus(message); setConfirmError(message); };
    if (supplier === null) { fail(stockSupplierRequired); return; }
    // A supplier without assigned products cannot receive an ingress at all.
    if (supplier.offers === 0) { fail(stockSupplierNoOffers); return; }
    if (!lines.length) { fail('Agregá al menos una línea antes de confirmar.'); return; }
    if (!quantitiesValid) { fail('Cantidad inválida: ingresá un entero entre 1 y 1.000.000 en cada línea.'); return; }
    // The offer list is a rule of the document, not only of the picker: a line the
    // supplier does not offer is refused whole before anything is sent.
    if (unofferedStockEntryVariantIDs(offered.current, lines.map(line => line.variant_id)).length > 0) {
      fail(stockSupplierDraftNotOffered);
      return;
    }
    if (operationKey.current === null) {
      try { operationKey.current = newStockEntryOperationKey(); }
      catch { fail('No se pudo generar una clave segura para este ingreso. No se envió nada.'); return; }
    }
    const input: StockEntryInput = { operation_key: operationKey.current, supplier_id: supplier.id, note,
      lines: lines.map(line => ({ variant_id: line.variant_id, quantity: Number(line.quantity) })) };
    let prepared: StockEntryInput;
    try { prepared = canonicalStockEntryInput(input); } catch { fail('El documento no es válido. Revisá las líneas y la nota.'); return; }
    pending.current = true; setBusy(true); setStatus('Confirmando ingreso…'); setConfirmError('');
    try {
      const result = await api.create(prepared, csrf, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const units = result.record.total_units;
      clearStockEntryDraft();
      skipNextSave.current = true;
      setResumed(false);
      setLines([]); setNote(''); setDocScrollTop(0); setFocusedLineVariantID(null);
      forgetAttempt(); setRevision(value => value + 1);
      setConfirmOpen(null); setConfirmError('');
      setStatus(`Ingreso confirmado: documento ${result.record.id} · ${units} ${units === 1 ? 'unidad' : 'unidades'}${result.replayed ? ' (reintento sin duplicar)' : ''}.`);
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const code: StockEntryErrorCode = failure instanceof StockEntryAPIError ? failure.code : 'invalid_response';
      // A definite rejection wrote nothing; anything else keeps the key for an idempotent retry.
      if (stockEntryFailureIsDefinite(code)) forgetAttempt();
      const message = stockEntryErrorMessages[code];
      setStatus(message);
      setConfirmError(message);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  // ---- dialogs ------------------------------------------------------------------
  const focusableWithin = (element: HTMLElement | null) => Array.from(element?.querySelectorAll<HTMLElement>(
    'button:not(:disabled), textarea:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]') ?? []);
  // Focus never escapes a dialog: Tab and Shift+Tab cycle its own controls.
  function trapFocus(event: React.KeyboardEvent, element: HTMLElement | null) {
    if (event.key !== 'Tab') return;
    const focusable = focusableWithin(element);
    if (!focusable.length) { event.preventDefault(); return; }
    const first = focusable[0]; const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === element)) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === element)) {
      event.preventDefault(); first.focus();
    }
  }

  const supplierChoices = suppliersState.phase === 'ready' ? suppliersState.choices : [];
  // Only the kinds this supplier actually offers are offered here: choosing it
  // never shows a kind that would open an empty catalogue.
  const offeredKinds = supplier === null ? [] : stockEntryKinds.filter(option => supplier.kinds.includes(option));
  // The picker reads products, so the counters and the rows count products even
  // when the catalogue answered two polarities for one of them.
  const catalogProducts = supplierCatalogProductCount(catalogGroups);
  const draftUnits = new Map(lines.map(line => [line.variant_id,
    validStockQuantity(Number(line.quantity)) ? Number(line.quantity) : 0] as const));
  // The group where the operator is working: the brand of the most recently added
  // line, or the first group while the document is empty.
  const lastLine = lines.length > 0 ? lines[lines.length - 1] : null;
  const activeGroupKey = (lastLine === null ? null : supplierCatalogGroupKeyOf(catalogGroups, lastLine.variant_id))
    ?? (catalogGroups.length > 0 ? catalogGroups[0].key : null);
  const openGroupKeys = expandedGroups === null
    ? (activeGroupKey === null ? [] : [activeGroupKey])
    : expandedGroups === 'all' ? catalogGroups.map(group => group.key) : expandedGroups;
  const groupIsOpen = (key: string) => openGroupKeys.includes(key);
  // A group header opens and closes its own rows in place; with every group open
  // it closes only the one that was clicked.
  function toggleGroup(key: string) {
    setExpandedGroups(groupIsOpen(key)
      ? openGroupKeys.filter(candidate => candidate !== key)
      : [...openGroupKeys, key]);
  }
  const documentSummary = stockEntryDocumentSummary(lines);
  const lineVariantIDs = lines.map(line => line.variant_id);
  const unofferedIDs = new Set(unofferedStockEntryVariantIDs(offered.current, lineVariantIDs));
  const lineCounts = new Map<number, number>();
  for (const variantID of lineVariantIDs) lineCounts.set(variantID, (lineCounts.get(variantID) ?? 0) + 1);
  const blockingReasons: string[] = [];
  if (supplier === null) blockingReasons.push(stockSupplierRequired);
  else if (supplier.offers === 0) blockingReasons.push(stockSupplierNoOffers);
  if (lines.length === 0) blockingReasons.push('Agregá al menos una línea antes de confirmar.');
  if (lines.length > stockEntryMaxLines) blockingReasons.push(`El documento admite hasta ${stockEntryMaxLines} líneas.`);
  if (!quantitiesValid) blockingReasons.push('Cantidad inválida: ingresá un entero entre 1 y 1.000.000 en cada línea.');
  if (unofferedIDs.size > 0) blockingReasons.push(stockSupplierDraftNotOffered);
  if (documentSummary.duplicateLines > 0) {
    blockingReasons.push('El documento tiene líneas duplicadas: un documento no puede repetir la misma variante.');
  }
  const confirmBlocked = blockingReasons.length > 0;
  const reviewLabel = (line: DocumentLine) => {
    if ((lineCounts.get(line.variant_id) ?? 0) > 1) return 'Duplicada';
    if (unofferedIDs.has(line.variant_id)) return 'No ofrecida';
    if (!validStockQuantity(Number(line.quantity))) return 'Cantidad inválida';
    return 'Válida';
  };
  // Every open group is flattened into one list so the window can slice across
  // groups: only the rows in view (plus the row holding focus) stay mounted, and
  // fixed-height spacers measure the rows left off screen.
  const openCatalogRows: CatalogDeskRow[] = [];
  if (kind !== null) {
    for (const group of catalogGroups) {
      if (!groupIsOpen(group.key)) continue;
      for (const product of group.products) {
        const variants = kind === 'other' ? product.variants.slice(0, 1) : product.variants;
        for (const variant of variants) {
          if (kind === 'battery' && variant.battery === null) continue;
          openCatalogRows.push({ groupKey: group.key, product, variant, index: openCatalogRows.length });
        }
      }
    }
  }
  const catalogWindow = stockWindowRange({ total: openCatalogRows.length, scrollTop: catalogScrollTop,
    viewportHeight: catalogViewport });
  const focusedCatalogIndex = focusedVariantID === null ? -1
    : openCatalogRows.findIndex(row => row.variant.variant_id === focusedVariantID);
  const catalogRowIsRendered = (row: CatalogDeskRow) => (row.index >= catalogWindow.start
    && row.index < catalogWindow.end) || row.index === focusedCatalogIndex;
  const documentWindow = stockWindowRange({ total: lines.length, scrollTop: docScrollTop,
    viewportHeight: docViewport });
  const focusedLineIndex = focusedLineVariantID === null ? -1
    : lines.findIndex(line => line.variant_id === focusedLineVariantID);
  function catalogRowElement(row: CatalogDeskRow) {
    const { groupKey, product, variant } = row;
    if (kind === 'other') {
      const productUnits = supplierCatalogProductDraftUnits(product, draftUnits);
      return <tr key={variant.variant_id} data-product-id={product.catalog_entry_id} data-window-index={row.index}>
        <td data-label="Producto"><strong>{product.name}</strong><small>{product.detail}</small></td>
        <td data-label="Agregar"><button type="button" className="stock-add" aria-label={`Agregar ${product.name}`}
          onFocus={() => setFocusedVariantID(variant.variant_id)}
          onClick={() => add(variant, groupKey)}>Agregar</button></td>
        <td data-label="En el documento" className="stock-num"><strong>{`${productUnits} u.`}</strong></td>
      </tr>;
    }
    const battery = variant.battery;
    if (battery === null) return null;
    return <tr key={variant.variant_id} data-variant-id={variant.variant_id}
      data-product-id={product.catalog_entry_id} data-window-index={row.index}>
      <td data-label="Producto"><strong>{variantName(variant)}</strong><small>{lineDetail(variant)}</small></td>
      <td data-label="Stock" className="stock-num stock-cell">{variant.stock}</td>
      <td data-label="Agregar"><button type="button" className="stock-add"
        aria-label={`Agregar ${variantName(variant)} polaridad ${battery.polarity}`}
        data-in={draftUnits.has(variant.variant_id) ? 'true' : 'false'}
        onFocus={() => setFocusedVariantID(variant.variant_id)}
        onClick={() => add(variant, groupKey)}>Agregar</button></td>
    </tr>;
  }
  return <section className="stock-entry" aria-labelledby="stock-entry-title">
    <header className="stock-entry-heading stock-create-heading">
      <div>
        <small>ALMACÉN / INGRESOS</small>
        <h1 id="stock-entry-title">Nuevo ingreso de stock</h1>
        <p>Registrá la mercadería que entra al depósito. El stock se aplica recién al confirmar.</p>
      </div>
      <button type="button" className="stock-back" onClick={() => onBack?.()}>Volver a ingresos</button>
    </header>
    {resumed && <section className="stock-resume" role="status" aria-label="Borrador reanudado">
      <p><strong>Borrador reanudado</strong> — el documento guardado en este navegador se restauró en la mesa.</p>
      <button type="button" className="stock-resume-discard" disabled={busy}
        onClick={discardDraft}>Descartar</button>
    </section>}
    {/* One compact strip: the supplier is the context of the document, and the
        kind is a fact when the supplier offers one and a control only when it
        offers both. No sentence explains a step that does not exist (S4). */}
    <section className="stock-entry-panel stock-context" aria-label="Contexto del documento"
      aria-busy={suppliersState.phase === 'loading'}>
      <label className="stock-context-field stock-context-supplier" htmlFor="stock-supplier">Proveedor
        <select id="stock-supplier" value={supplier?.id ?? ''} disabled={busy || suppliersState.phase !== 'ready'}
          onChange={event => {
            const next = supplierChoices.find(choice => String(choice.id) === event.target.value);
            if (next) chooseSupplier(next, event.currentTarget);
          }}>
          <option value="">Elegí un proveedor</option>
          {supplierChoices.map(choice => <option key={choice.id} value={choice.id} disabled={choice.retired}>
            {choice.name} · {offerCount(choice)}{choice.retired ? ' · Retirado' : ''}
          </option>)}
        </select>
      </label>
      <span className="stock-tag">{supplier === null ? 'Sin elegir' : offerCount(supplier)}</span>
      {kind !== null && offeredKinds.length === 1 && <span className="stock-chip" role="note"
        aria-label="Tipo del documento">{stockEntryKindLabels[kind]}</span>}
      {offeredKinds.length > 1 && <fieldset className="stock-context-kind" aria-label="Tipo de producto del ingreso">
        {offeredKinds.map(option => <button type="button" key={option} className="stock-context-kind-choice"
          aria-pressed={kind === option} disabled={busy}
          onClick={event => chooseKind(option, event.currentTarget)}>{stockEntryKindLabels[option]}</button>)}
      </fieldset>}
      {supplier !== null && supplier.offers === 0 && <span className="stock-tag">Sin productos</span>}
      {suppliersState.phase === 'loading' && <p className="stock-hint" role="status">Consultando proveedores…</p>}
      {suppliersState.phase === 'error' && <p className="stock-message" role="alert">{suppliersState.problem}
        <button type="button" disabled={busy} onClick={() => setSuppliersRevision(value => value + 1)}>Reintentar proveedores</button></p>}
      {suppliersState.phase === 'ready' && supplierChoices.length === 0 &&
        <p className="stock-message">Todavía no hay proveedores cargados. Creá uno en Catálogo → Proveedores y volvé a intentar.</p>}
      {supplier === null && suppliersState.phase === 'ready' && supplierChoices.length > 0 &&
        <p className="stock-hint" role="status">Elegí el proveedor para ver los productos que podés ingresar.</p>}
    </section>
    {/* A supplier without assigned products cannot receive an ingress: it says so
        instead of opening a picker that could never fill a document (S5). */}
    {supplier !== null && supplier.offers === 0 && <section className="stock-entry-panel stock-empty-panel"
      aria-labelledby="stock-empty-title">
      <div className="stock-panel-head">
        <div><h2 id="stock-empty-title">Proveedor sin productos</h2><p className="stock-hint">{supplier.name}</p></div>
        <span className="stock-tag">Sin productos</span>
      </div>
      <p className="stock-message">{stockSupplierNoOffers}</p>
    </section>}
    {supplier !== null && kind !== null && <div className="stock-entry-panels">
      {/* The catalogue is a bounded region: the search above it, the column head
          pinned inside its own scroll and the counters in a footer of its own, so
          a supplier with 40 products never grows the page (F). Its order is the
          brand groups of H: the group of the last added line open. */}
      <section className="stock-entry-panel stock-catalog-panel" aria-labelledby="stock-catalog-title"
        aria-busy={catalog.phase === 'loading'}>
        <div className="stock-panel-head">
          <div><h2 id="stock-catalog-title">Catálogo</h2>
            <p className="stock-hint">{`${supplier.name} · ${stockEntryKindLabels[kind]} · ${countLabel(catalogGroups.length,
              kind === 'battery' ? 'marca' : 'grupo', kind === 'battery' ? 'marcas' : 'grupos')}`}</p></div>
          <div className="stock-panel-actions">
            <span className="stock-tag">{countLabel(catalogProducts, 'producto', 'productos')}</span>
            <button ref={pasteButton} type="button" className="stock-paste-open" aria-haspopup="dialog"
              aria-label="Pegar lote" aria-keyshortcuts="Alt+P" disabled={busy}
              onClick={event => openPaste(event.currentTarget)}>Pegar lote <kbd>Alt+P</kbd></button>
          </div>
        </div>
        <label className="stock-search">{kind === 'other' ? 'Buscar nombre o dato del producto' : 'Buscar marca, modelo o capacidad'}
          <input ref={searchInput} type="search" value={search} aria-describedby="stock-entry-shortcuts"
            aria-keyshortcuts="/"
            placeholder={kind === 'other' ? 'Agua acidulada, 5 L · / para buscar' : 'NS40ZL, TOYO, 45 Ah · / para buscar'}
            onChange={event => { setSearch(event.target.value); setCatalogScrollTop(0); }}
            onKeyDown={event => {
              if (event.key !== 'Enter') return;
              const first = catalog.items.find(item => offered.current.has(item.variant_id));
              if (first === undefined) return;
              event.preventDefault();
              add(first, supplierCatalogGroupKeyOf(catalogGroups, first.variant_id));
              searchInput.current?.focus();
            }} />
        </label>
        <p className="stock-shortcuts" id="stock-entry-shortcuts"><kbd>/</kbd> enfoca la búsqueda · <kbd>Enter</kbd> agrega el primer resultado · <kbd>Alt</kbd>+<kbd>P</kbd> pega lote · <kbd>Esc</kbd> cierra</p>
        {catalog.phase === 'ready' && catalog.items.length > 0 && <>
          <section className="stock-catalog-scroll" aria-label="Productos del catálogo"
            ref={measureCatalogScroll}
            onScroll={event => setCatalogScrollTop(event.currentTarget.scrollTop)}>
            <div className="stock-groups">
              {catalogGroups.map((group, index) => {
                const open = groupIsOpen(group.key);
                const headID = `stock-group-head-${index}`;
                const panelID = `stock-group-panel-${index}`;
                const groupUnits = supplierCatalogGroupDraftUnits(group, draftUnits);
                const groupRows = open ? openCatalogRows.filter(row => row.groupKey === group.key) : [];
                const body: ReactNode[] = [];
                const firstRow = groupRows[0];
                if (open && firstRow) {
                  let expected = 0;
                  for (const row of groupRows) {
                    if (!catalogRowIsRendered(row)) continue;
                    const localIndex = row.index - firstRow.index;
                    if (localIndex > expected) {
                      body.push(<tr key={`stock-window-spacer-${group.key}-${expected}`}
                        className="stock-window-spacer">
                        <td colSpan={3} style={{ height: (localIndex - expected) * stockWindowRowHeight }} />
                      </tr>);
                    }
                    body.push(catalogRowElement(row));
                    expected = localIndex + 1;
                  }
                  if (expected < groupRows.length) {
                    body.push(<tr key={`stock-window-spacer-${group.key}-${expected}`}
                      className="stock-window-spacer">
                      <td colSpan={3} style={{ height: (groupRows.length - expected) * stockWindowRowHeight }} />
                    </tr>);
                  }
                }
                return <div className="stock-group" key={group.key} data-group-key={group.key}>
                  <button type="button" id={headID} className="stock-group-head" aria-expanded={open}
                    aria-controls={panelID} onClick={() => toggleGroup(group.key)}>
                    <span className="stock-group-label">{group.label}</span>
                    <span className="stock-tag">{countLabel(group.products.length, 'producto', 'productos')}</span>
                    {groupUnits > 0 && <span className="stock-tag wine">{groupUnits} u.</span>}
                    <span className="stock-group-mark" aria-hidden="true">▾</span>
                  </button>
                  <div className="stock-group-body" id={panelID}>
                    {open && <table className={kind === 'other' ? 'stock-table stock-catalog-table'
                      : 'stock-table stock-catalog-table stock-catalog-battery'}>
                      <caption className="sr-only">{`Productos ${group.label} que ofrece ${supplier.name}`}</caption>
                      <thead><tr>
                        <th scope="col">Producto</th>
                        {kind === 'other'
                          ? <><th scope="col">Agregar</th><th scope="col" className="stock-num">En el documento</th></>
                          : <><th scope="col" className="stock-num">Stock</th><th scope="col">Agregar</th></>}
                      </tr></thead>
                      <tbody>{body}</tbody>
                    </table>}
                  </div>
                </div>;
              })}
            </div>
            <button type="button" className="stock-group-all" onClick={() => setExpandedGroups('all')}>
              Ver todos los productos ({catalogProducts})
            </button>
          </section>
          <div className="stock-catalog-foot">
            <p><b>{countLabel(catalogProducts, 'producto', 'productos')}</b> · <b>{countLabel(lines.length, 'línea', 'líneas')}</b> en el documento · <b>{totalUnits} u.</b></p>
            <p>{countLabel(catalogGroups.length, kind === 'battery' ? 'marca' : 'grupo', kind === 'battery' ? 'marcas' : 'grupos')} · un producto que no aparezca acá no se puede ingresar: se asigna en Catálogo → Proveedores.</p>
          </div>
        </>}
        {catalog.phase === 'loading' && <p className="stock-message" role="status">Consultando el catálogo del proveedor…</p>}
        {catalog.phase === 'error' && <p className="stock-message" role="alert">{catalog.problem}
          <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>Reintentar catálogo</button></p>}
        {catalog.phase === 'ready' && catalog.items.length === 0 && <p className="stock-message">Sin coincidencias en el catálogo.</p>}
      </section>
      {/* The document gets the same bounded treatment: the context and the note
          pinned above, the lines in their own scroll with a sticky column head,
          and the totals with the confirmation pinned below (F). */}
      <section className="stock-entry-panel stock-document-panel" aria-labelledby="stock-document-title">
        <div className="stock-doc-head">
          <div className="stock-doc-title">
            <h2 id="stock-document-title">Documento</h2>
            <p className="stock-doc-context">
              <span className="stock-chip" role="note" aria-label="Proveedor del documento">{supplier.name}</span>
              <span className="stock-chip" role="note" aria-label="Tipo del documento">{stockEntryKindLabels[kind]}</span>
              <span className="stock-chip">Sin aplicar</span>
            </p>
          </div>
          <label className="stock-note">Nota (opcional)
            <input value={note} maxLength={stockEntryMaxNote} placeholder="Remito 0002-00045871"
              onChange={event => { forgetAttempt(); setNote(event.target.value); }} />
          </label>
        </div>
        <section className="stock-doc-scroll" aria-label="Líneas del documento"
          ref={measureDocScroll}
          onScroll={event => setDocScrollTop(event.currentTarget.scrollTop)}>
          {lines.length > 0
            ? (() => {
              const body: ReactNode[] = [];
              let expected = 0;
              lines.forEach((line, index) => {
                if (!((index >= documentWindow.start && index < documentWindow.end) || index === focusedLineIndex)) return;
                if (index > expected) {
                  body.push(<tr key={`stock-doc-spacer-${expected}`} className="stock-window-spacer">
                    <td colSpan={4} style={{ height: (index - expected) * stockWindowRowHeight }} />
                  </tr>);
                }
                body.push(<tr key={line.variant_id} data-variant-id={line.variant_id} data-window-index={index}>
                  <td data-label="Producto"><strong>{line.name}</strong><small>{lineDetail(line)}</small></td>
                  <td data-label="Cantidad" className="stock-num"><input className="stock-quantity" type="number"
                    inputMode="numeric" min={1} max={stockEntryMaxQuantity} step={1}
                    aria-label={`Cantidad de ${lineName(line)}`} value={line.quantity}
                    onFocus={() => setFocusedLineVariantID(line.variant_id)}
                    onChange={event => setQuantity(line.variant_id, event.target.value)} /></td>
                  <td data-label="Unidad" className="stock-unit">u.</td>
                  <td data-label="Quitar"><button type="button" className="stock-remove"
                    aria-label={`Quitar ${lineName(line)}`}
                    onFocus={() => setFocusedLineVariantID(line.variant_id)}
                    onClick={() => removeLine(line.variant_id)}>×</button></td>
                </tr>);
                expected = index + 1;
              });
              if (expected < lines.length) {
                body.push(<tr key={`stock-doc-spacer-${expected}`} className="stock-window-spacer">
                  <td colSpan={4} style={{ height: (lines.length - expected) * stockWindowRowHeight }} />
                </tr>);
              }
              return <table className="stock-table stock-lines">
                <caption className="sr-only">Líneas del documento: producto, cantidad en unidades, unidad y quitar</caption>
                <thead><tr><th scope="col">Producto</th><th scope="col" className="stock-num">Cantidad</th>
                  <th scope="col" className="stock-unit-head">Unidad</th>
                  <th scope="col"><span className="sr-only">Quitar</span></th></tr></thead>
                <tbody>{body}</tbody>
              </table>;
            })()
            : <p className="stock-message">Todavía no agregaste líneas.</p>}
        </section>
        <div className="stock-doc-foot">
          <dl className="stock-totals">
            <div><dt>Líneas</dt><dd>{documentSummary.lines}</dd></div>
            <div className="stock-units-total"><dt>Unidades</dt><dd>{documentSummary.units}</dd></div>
          </dl>
          <div className="stock-progress-wrap">
            <div className="stock-progress-label">
              <span>Progreso del documento</span>
              <b>{`${documentSummary.lines} de ${documentSummary.maxLines} líneas`}</b>
            </div>
            <div className="stock-progress" role="progressbar" aria-valuemin={0}
              aria-valuemax={documentSummary.maxLines} aria-valuenow={documentSummary.lines}
              aria-label={`${documentSummary.lines} de ${documentSummary.maxLines} líneas cargadas`}>
              <span style={{ width: `${Math.round(documentSummary.progress * 100)}%` }} />
            </div>
          </div>
          <p className="stock-validation">
            {documentSummary.duplicateLines > 0
              ? <span className="stock-pill warn">{countLabel(documentSummary.duplicateLines, 'línea duplicada', 'líneas duplicadas')}</span>
              : documentSummary.invalidLines > 0
                ? <span className="stock-pill warn">{countLabel(documentSummary.invalidLines, 'cantidad inválida', 'cantidades inválidas')}</span>
                : <span className="stock-pill ok">Sin duplicados</span>}
            {documentSummary.duplicateLines > 0 && documentSummary.invalidLines > 0 &&
              <span className="stock-pill warn">{countLabel(documentSummary.invalidLines, 'cantidad inválida', 'cantidades inválidas')}</span>}
            <span>{`${documentSummary.validLines} ${documentSummary.validLines === 1 ? 'línea válida' : 'líneas válidas'} · ${documentSummary.units} ${documentSummary.units === 1 ? 'unidad' : 'unidades'}`}</span>
          </p>
          <button type="button" className="primary stock-confirm" disabled={busy || lines.length === 0}
            aria-describedby="stock-confirm-reason"
            onClick={event => openConfirm(event.currentTarget)}>Confirmar ingreso</button>
          <p className="stock-note" id="stock-confirm-reason">{lines.length === 0
            ? 'Agregá al menos una línea para confirmar. El stock no se toca hasta que confirmes.'
            : 'Se aplica todo junto; al confirmar el documento queda fijo y se corrige con un contra-asiento.'}</p>
          <p role="status" className="stock-status">{status}</p>
        </div>
      </section>
    </div>}
    {supplier !== null && kind !== null && <aside className="stock-mobile-summary"
      aria-label="Resumen del documento">
      <div className="stock-mobile-summary-figures">
        <span><b>{documentSummary.lines}</b> {documentSummary.lines === 1 ? 'línea' : 'líneas'}</span>
        <span><b>{documentSummary.units}</b> {documentSummary.units === 1 ? 'unidad' : 'unidades'}</span>
        <span>{`${documentSummary.lines} de ${documentSummary.maxLines} líneas`}</span>
        {documentSummary.duplicateLines > 0 || documentSummary.invalidLines > 0
          ? <span className="stock-pill warn">{documentSummary.duplicateLines > 0
            ? countLabel(documentSummary.duplicateLines, 'línea duplicada', 'líneas duplicadas')
            : countLabel(documentSummary.invalidLines, 'cantidad inválida', 'cantidades inválidas')}</span>
          : <span className="stock-pill ok">Sin duplicados</span>}
      </div>
      <button type="button" className="primary" disabled={busy || lines.length === 0}
        aria-describedby="stock-mobile-confirm-reason"
        onClick={event => openConfirm(event.currentTarget)}>Confirmar ingreso</button>
      <p className="sr-only" id="stock-mobile-confirm-reason">{lines.length === 0
        ? 'Agregá al menos una línea para confirmar. El stock no se toca hasta que confirmes.'
        : 'Se aplica todo junto; al confirmar el documento queda fijo y se corrige con un contra-asiento.'}</p>
    </aside>}
    {supplierSwitch && <div className="transfer-decision-backdrop"
      onClick={event => { if (event.target === event.currentTarget) closeSupplierSwitch(); }}><section ref={supplierDialog} tabIndex={-1}
      className="transfer-decision-modal stock-supplier-modal" role="dialog" aria-modal="true"
      aria-labelledby="stock-supplier-title" aria-describedby="stock-supplier-notice"
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); closeSupplierSwitch(); return; }
        trapFocus(event, supplierDialog.current);
      }}>
      <header><div><h2 id="stock-supplier-title">Cambiar de proveedor</h2>
        <p>Documento de {supplierName(supplier)} · {lines.length} {lines.length === 1 ? 'línea' : 'líneas'}</p></div>
        <button type="button" aria-label="Cerrar cambio de proveedor" disabled={busy} onClick={closeSupplierSwitch}>×</button></header>
      <div className="stock-detail-body">
        <p id="stock-supplier-notice" className="stock-hint">El ingreso es de un solo proveedor. Si cambiás a
          {' '}<strong>{supplierSwitch.next.name}</strong>, se descarta el borrador completo: las líneas cargadas no
          se convierten ni se migran al catálogo del otro proveedor.</p>
      </div>
      <footer><button type="button" disabled={busy} onClick={closeSupplierSwitch}>Cancelar</button>
        <button type="button" className="primary" disabled={busy}
          onClick={() => applySupplier(supplierSwitch.next)}>Descartar borrador y cambiar proveedor</button></footer>
    </section></div>}
    {kindSwitch && <div className="transfer-decision-backdrop"
      onClick={event => { if (event.target === event.currentTarget) closeKindSwitch(); }}><section ref={kindDialog} tabIndex={-1}
      className="transfer-decision-modal stock-kind-modal" role="dialog" aria-modal="true"
      aria-labelledby="stock-kind-title" aria-describedby="stock-kind-notice"
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); closeKindSwitch(); return; }
        trapFocus(event, kindDialog.current);
      }}>
      <header><div><h2 id="stock-kind-title">Cambiar el tipo del ingreso</h2>
        <p>Documento de {kind === null ? '' : stockEntryKindLabels[kind]} · {lines.length} {lines.length === 1 ? 'línea' : 'líneas'}</p></div>
        <button type="button" aria-label="Cerrar cambio de tipo" disabled={busy} onClick={closeKindSwitch}>×</button></header>
      <div className="stock-detail-body">
        <p id="stock-kind-notice" className="stock-hint">Un documento nunca mezcla los dos tipos. Si cambiás a
          {' '}<strong>{stockEntryKindLabels[kindSwitch.next]}</strong>, se descarta el borrador completo: las líneas
          cargadas no se convierten ni se migran.</p>
      </div>
      <footer><button type="button" disabled={busy} onClick={closeKindSwitch}>Cancelar</button>
        <button type="button" className="primary" disabled={busy}
          onClick={() => applyKind(kindSwitch.next)}>Descartar borrador y cambiar tipo</button></footer>
    </section></div>}
    {pasteOpen && <div className="transfer-decision-backdrop"
      onClick={event => { if (event.target === event.currentTarget) closePaste(); }}><section ref={pasteDialog} tabIndex={-1}
      className="transfer-decision-modal stock-paste-modal" role="dialog" aria-modal="true"
      aria-labelledby="stock-paste-title" aria-describedby="stock-paste-help"
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); closePaste(); return; }
        trapFocus(event, pasteDialog.current);
      }}>
      <header><div><h2 id="stock-paste-title">Pegar lote</h2>
        <p id="stock-paste-help">Una línea por producto: SKU o modelo y cantidad opcional (1 si se omite), separados por espacio o tabulación.</p></div>
        <button type="button" aria-label="Cerrar pegar lote" disabled={busy} onClick={closePaste}>×</button></header>
      <div className="stock-detail-body stock-paste-body">
        <label className="stock-paste-field">Líneas para pegar
          <textarea ref={pasteTextarea} rows={5} spellCheck={false} value={pasteText}
            aria-describedby="stock-paste-help" placeholder={'NS60L 2\n55D23L 3'}
            onChange={event => setPasteText(event.target.value)} />
        </label>
        <div className="stock-paste-preview" role="status" aria-live="polite" aria-label="Vista previa del lote">
          {pastePreview.rows.length === 0
            ? <p className="stock-hint">Pegá una o más líneas para ver la vista previa.</p>
            : <>
              <p className="stock-paste-summary">
                <span><b>{pastePreview.totals.rows}</b> {pastePreview.totals.rows === 1 ? 'línea detectada' : 'líneas detectadas'}</span>
                <span><b>{pastePreview.totals.added}</b> para agregar</span>
                {pastePreview.totals.rejected > 0 && <span><b>{pastePreview.totals.rejected}</b> {pastePreview.totals.rejected === 1 ? 'rechazada' : 'rechazadas'}</span>}
                {pastePreview.totals.excess > 0 && <span><b>{pastePreview.totals.excess}</b> por encima de {pastePreview.totals.maxLines} líneas</span>}
              </p>
              <ul className="stock-paste-rows" aria-label="Detalle de líneas pegadas">
                {pastePreview.rows.map(row => {
                  const source = row.variant_id === null ? null
                    : catalog.items.find(item => item.variant_id === row.variant_id) ?? null;
                  return <li key={row.source.line} data-problem={row.problem ?? 'ok'}>
                    <span className="stock-paste-line">{`Línea ${row.source.line}:`} <strong>{row.source.text}</strong></span>
                    {source !== null && <span className="stock-paste-match">{`${lineName(source)}${row.source.quantity === null ? '' : ` · ${row.source.quantity} u.`}`}</span>}
                    <span className={row.problem === null ? 'stock-pill ok' : 'stock-pill warn'}>
                      {pasteProblemLabel(row.problem)}
                    </span>
                  </li>;
                })}
              </ul>
              {pastePreview.totals.excess > 0 && <p className="stock-paste-excess">
                {`El documento admite hasta ${stockEntryMaxLines} líneas: ${pastePreview.totals.excess === 1
                  ? 'la línea excedente no se agrega.' : 'las líneas excedentes no se agregan.'}`}
              </p>}
            </>}
        </div>
      </div>
      <footer><button type="button" onClick={closePaste} disabled={busy}>Cancelar</button>
        <button type="button" className="primary" disabled={busy || pastePreview.totals.added === 0}
          onClick={applyPaste}>Agregar al documento</button></footer>
    </section></div>}
    {confirmOpen && supplier !== null && kind !== null && <div className="transfer-decision-backdrop"
      onClick={event => { if (event.target === event.currentTarget) closeConfirm(); }}>
      <section ref={confirmDialog} tabIndex={-1}
        className="transfer-decision-modal stock-confirm-modal" role="dialog" aria-modal="true"
        aria-labelledby="stock-confirm-title" aria-describedby="stock-confirm-desc" aria-busy={busy}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); closeConfirm(); return; }
          trapFocus(event, confirmDialog.current);
        }}>
        <header><div>
          <h2 id="stock-confirm-title">Confirmar ingreso</h2>
          <p id="stock-confirm-desc">Revisá el documento antes de enviarlo. <strong>El stock se aplica completo</strong>
            {' '}y el documento queda fijo: se corrige solo con un contra-asiento.</p>
        </div>
          <button type="button" className="stock-confirm-close" aria-label="Cerrar confirmación de ingreso"
            disabled={busy} onClick={closeConfirm}>×</button></header>
        <div className="stock-confirm-body">
          <dl className="stock-confirm-facts">
            <div><dt>Proveedor</dt><dd>{supplier.name}
              <small>{`${offerCount(supplier)} · ${stockEntryKindLabels[kind]}`}</small></dd></div>
            <div><dt>Nota</dt><dd>{note || 'Sin nota'}
              <small>{note ? 'Nota del documento' : 'Opcional'}</small></dd></div>
            <div><dt>Líneas</dt><dd>{documentSummary.lines}
              <small>{`máximo ${stockEntryMaxLines}`}</small></dd></div>
            <div><dt>Unidades</dt><dd>{documentSummary.units}
              <small>{`${documentSummary.lines} ${documentSummary.lines === 1 ? 'línea cargada' : 'líneas cargadas'}`}</small></dd></div>
          </dl>
          <div className="stock-progress-wrap">
            <div className="stock-progress-label">
              <span>Progreso del documento</span>
              <b>{`${documentSummary.lines} de ${documentSummary.maxLines} líneas`}</b>
            </div>
            <div className="stock-progress" role="progressbar" aria-valuemin={0}
              aria-valuemax={documentSummary.maxLines} aria-valuenow={documentSummary.lines}
              aria-label={`${documentSummary.lines} de ${documentSummary.maxLines} líneas cargadas`}>
              <span style={{ width: `${Math.round(documentSummary.progress * 100)}%` }} />
            </div>
          </div>
          {confirmBlocked && <div className="stock-confirm-alert" role="alert" aria-labelledby="stock-confirm-alert-title">
            <h3 id="stock-confirm-alert-title">{`No se puede confirmar: el documento tiene ${blockingReasons.length} ${blockingReasons.length === 1 ? 'problema' : 'problemas'}`}</h3>
            <ul>{blockingReasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
          </div>}
          <div className="stock-confirm-table-wrap">
            <table className="stock-table stock-confirm-table">
              <caption>{`Líneas del documento: vista previa de ${countLabel(documentSummary.lines, 'línea', 'líneas')}. Las líneas marcadas se corrigen en el documento antes de confirmar.`}</caption>
              <colgroup><col style={{ width: '42%' }} /><col style={{ width: '14%' }} />
                <col style={{ width: '12%' }} /><col style={{ width: '32%' }} /></colgroup>
              <thead><tr>
                <th scope="col">Producto</th>
                <th scope="col" className="stock-num">Cantidad</th>
                <th scope="col">Unidad</th>
                <th scope="col">Revisión</th>
              </tr></thead>
              <tbody>{lines.map(line => {
                const label = reviewLabel(line);
                const invalid = label !== 'Válida';
                return <tr key={`${line.variant_id}-${line.quantity}-${line.name}-${line.detail}`} data-variant-id={line.variant_id}
                  className={invalid ? 'stock-confirm-row-error' : undefined}>
                  <td data-label="Producto"><strong>{line.name}</strong><small>{lineDetail(line)}</small></td>
                  <td data-label="Cantidad" className="stock-num">{line.quantity}</td>
                  <td data-label="Unidad">u.</td>
                  <td data-label="Revisión"><span className={invalid ? 'stock-pill warn' : 'stock-pill ok'}>{label}</span></td>
                </tr>;
              })}</tbody>
            </table>
          </div>
          <p className="stock-hint stock-confirm-note">El documento no se envió: no se aplicó ningún cambio en el stock.
            Podés corregir las líneas y volver a abrir esta confirmación.</p>
          {busy && <p role="status" className="stock-status">Confirmando ingreso…</p>}
          {confirmError && !busy && <p role="alert" className="stock-confirm-error">{confirmError}</p>}
        </div>
        <footer className="stock-confirm-footer">
          {confirmBlocked
            ? <p className="stock-confirm-block" id="stock-confirm-blocked">{blockingReasons.join(' ')}</p>
            : <p className="stock-confirm-block stock-hint" id="stock-confirm-blocked">Se aplica todo junto; al confirmar el documento queda fijo y se corrige con un contra-asiento.</p>}
          <div className="stock-confirm-actions">
            <button type="button" disabled={busy} onClick={closeConfirm}>Volver al documento</button>
            <button type="button" className="primary" disabled={busy || confirmBlocked}
              aria-describedby="stock-confirm-blocked" aria-busy={busy}
              onClick={() => void confirm()}>Confirmar ingreso</button>
          </div>
        </footer>
      </section></div>}
  </section>;
}
