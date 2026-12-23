import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { validSearch, type Location } from '../../domains/model';
import {
  canonicalCorrection, canonicalCountPayload, canonicalDrawerPayload, closingAccountLabel,
  closingAcceptedCorrections, closingAddLine,
  closingBlockReason, closingBlockers,
  closingBoardLastActionText, closingBoardPageSizes, closingBoardStatusGroups,
  closingCatalogueEmpty, closingCatalogueHelp, closingCatalogueHeldTag, closingCatalogueListedTag,
  closingCatalogueOptions, closingCataloguePageCount, closingCataloguePageSizes,
  closingCatalogueUnavailable,
  closingCorrectedAmounts, closingCorrectedCounts, closingCorrectedMaterials,
  closingCorrectionDeltaText,
  closingCorrectionDraftPreview,
  closingCorrectionPreview, closingCorrectionQuantityDeltaText,
  closingCorrectionReasonMessage, closingCorrectionStatusLabels, closingCorrectionValueMessage,
  closingCountChanges, closingDifferenceName, closingEnvelopeApartHelp, closingEnvelopeNewHelp,
  closingIsBatteryLine, closingIsEditable, closingIsLive, closingLineDifference,
  closingLineIsOutsideSystem, closingLineLabel,
  closingCountBatches, closingMaterialClearedMessage, closingMaterialDeliveryHelp,
  closingMaterialDifferenceText, closingMaterialEmptySheet, closingMaterialKey,
  closingMaterialLabel, closingMaterialLines, closingMaterialQuantityLabel,
  closingMaterialReading, closingMaterialSeed,
  closingMaterialShelfHelp, closingMaterialSignedText, closingMaterialWireText,
  closingMoneyText, closingMomentText, closingObservationMessage,
  closingDifferenceBatteryCount, closingDifferenceCountText, closingDifferenceFirstLines,
  closingPendingCorrection, closingPendingCorrectionMarker, closingPeriod,
  closingPeriodLabel,
  closingQuantityMessage, closingQuantityText, closingRateText, closingRail,
  closingRemoveLine, closingSearchMessage, closingSheetRows, closingSheetVariantIDs,
  closingSignedText, closingStatuses, closingStatusLabels, closingOutsideSystemHelp, closingOutsideSystemTag,
  closingChangedTag, closingCountDifferenceText, closingCountMatchTag, closingCountReading,
  closingEvidencePath, closingEvidenceText,
  closingExpenseEffect, closingExpenseMotive, closingExpenseNote,
  closingMovementTotalLabel,
  closingSeedQuantity, closingTabsLabel,
  correctionDraftFrom, drawerDraftFrom,
  drawerView,
  emptyDrawerDraft, emptyMaterialDraft, emptyPurchaseFundDraft, filterClosingBoardRows,
  filterCountLines, filterMaterialRows,
  materialDraftFrom, purchaseFundDraftFrom, purchaseFundView,
  type Closing, type ClosingBoardPage, type ClosingBoardRow, type ClosingBoardStatusFilter,
  type ClosingCataloguePage, type ClosingCatalogueVariant, type ClosingCountLine,
  type ClosingMaterialRow,
  type ClosingMaterialUnit, type ClosingRail, type ClosingStatus,
  type CorrectionDraft, type CorrectionBody,
  type ClosingCorrectionAmountStep, type ClosingCorrectionCountStep,
  type ClosingCorrectionMaterialStep,
  type CountPayloadLine, type DrawerDraft, type DrawerPayload, type MaterialDraft, type PurchaseFundDraft,
} from './model';
import {
  ClosingAPIError, closingDocumentUnavailable, closingErrorMessages, closingRefusalMessage,
  createClosingAPI, type ClosingRefusal,
} from './api';
import Pager from '../../shared/ui/Pager';
import Drawer from '../../shared/ui/Drawer';
import ConfirmModal from '../../shared/ui/ConfirmModal';
import { subscribeClosingInvalidation } from '../../useInventory';
import './closings.css';

export interface ClosingWorkspaceProps {
  // The parent remounts this section per warehouse session fence, so a rotated session or a
  // CSRF token can never publish an operation into a newer session.
  csrf: string;
  /** The branches this account may settle: the warehouse itself is never one of them. */
  branches: readonly Location[];
  fetcher?: typeof globalThis.fetch;
}

/** The fields the admin is typing; every row starts from the quantity the settlement publishes. */
function countDraftFrom(closing: Closing): Record<number, string> {
  const draft: Record<number, string> = {};
  for (const line of closing.count_lines) draft[line.variant_id] = closingSeedQuantity(line);
  return draft;
}

/** The paged catalogue search of the drawer: what it read, what it is doing and why it failed (T9). */
interface CatalogueState {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error';
  readonly page: ClosingCataloguePage | null;
  readonly problem: string;
}

const emptyCatalogue: CatalogueState = Object.freeze({ phase: 'idle', page: null, problem: '' });

/** The catalogue drawer's page size (S10): the two pages the paged read accepts. */
const catalogueDefaultPageSize = 50;

/** The row label of one branch catalogue variant, using the existing line helpers. */
function catalogueOptionLabel(variant: ClosingCatalogueVariant): string {
  return closingLineLabel(closingIsBatteryLine(variant)
    ? { variant_id: variant.variant_id, catalog_entry_id: variant.catalog_entry_id,
      brand: variant.brand, model: variant.model, capacity_ah: variant.capacity_ah,
      polarity: variant.polarity, expected_quantity: 0, counted_quantity: null,
      held_in_case_quantity: 0 }
    : { variant_id: variant.variant_id, catalog_entry_id: variant.catalog_entry_id,
      name: variant.name, detail: variant.detail, expected_quantity: 0,
      counted_quantity: null, held_in_case_quantity: 0 });
}

/** The bandeja's state: the loaded page, the four state totals and its own read failure (S5). */
interface BoardState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly page: ClosingBoardPage | null;
  readonly counts: Readonly<Record<ClosingStatus, number>>;
  readonly problem: string;
}

const emptyBoardCounts: Readonly<Record<ClosingStatus, number>> =
  Object.freeze({ open: 0, proposed: 0, rejected: 0, closed: 0 });
const closingBoardUnavailable = 'No se pudo consultar la bandeja de rendiciones. Revisá la conexión e intentá de nuevo.';

/** The pages of the count sheet, client-side over the filtered rows (S7). */
const countPageSizes: readonly number[] = Object.freeze([25, 50, 100]);
/** The page sizes of each material table, the same three the count sheet offers (S9). */
const materialPageSizes: readonly number[] = Object.freeze([25, 50, 100]);

/** The material sheet in display order (S9): uncounted lines first, stable within each group. */
function materialPendingFirst(rows: readonly ClosingMaterialRow[]): readonly ClosingMaterialRow[] {
  return Object.freeze([
    ...rows.filter(row => row.line.counted_quantity === null),
    ...rows.filter(row => row.line.counted_quantity !== null),
  ]);
}

/** The totals of one material table over the rows it currently shows (S9). */
function materialTotals(rows: readonly ClosingMaterialRow[]): {
  readonly expected_milli: bigint; readonly counted_milli: bigint | null;
  readonly difference_milli: bigint; readonly complete: boolean;
} {
  let expected_milli = 0n;
  let counted_milli = 0n;
  let difference_milli = 0n;
  let complete = rows.length > 0;
  for (const row of rows) {
    expected_milli += row.expected_milli;
    if (row.counted_milli === null) { complete = false; continue; }
    counted_milli += row.counted_milli;
    difference_milli += row.difference_milli ?? 0n;
  }
  return { expected_milli, counted_milli: complete ? counted_milli : null,
    difference_milli, complete };
}

/** The pill tone of one settlement state in the bandeja (S5, S13). */
function boardStatusTone(status: ClosingStatus): string {
  switch (status) {
    case 'open': return 'live';
    case 'proposed': return 'warn';
    case 'rejected': return 'short';
    case 'closed': return 'ok';
  }
}

/** The sign class of one cash difference; an uncounted drawer is neutral. */
function boardDifferenceTone(cents: bigint | null): string {
  if (cents === null || cents === 0n) return 'zero';
  return cents < 0n ? 'neg' : 'pos';
}

/** The four panels of the selected settlement (T4, S6): count, cash-and-fund, materials, corrections. */
type WorkspaceTab = 'conteo' | 'caja' | 'materiales' | 'correcciones';
const workspaceTabOrder: readonly WorkspaceTab[] = Object.freeze([
  'conteo', 'caja', 'materiales', 'correcciones']);
const workspaceTabLabels: Readonly<Record<WorkspaceTab, string>> = Object.freeze({
  conteo: 'Conteo de baterías', caja: 'Caja y fondo', materiales: 'Materiales',
  correcciones: 'Correcciones',
});

/** The workspace offers Correcciones only for a closed settlement, as it always did. */
function workspaceOfferedTabs(closed: boolean): readonly WorkspaceTab[] {
  return closed ? workspaceTabOrder : workspaceTabOrder.filter(key => key !== 'correcciones');
}

/** Arrow keys wrap around the offered panels; Home and End jump to the first and last. */
function workspaceTabAfter(tab: WorkspaceTab, key: string,
  offered: readonly WorkspaceTab[]): WorkspaceTab | null {
  if (offered.length === 0) return null;
  if (key === 'Home') return offered[0];
  if (key === 'End') return offered[offered.length - 1];
  if (key !== 'ArrowRight' && key !== 'ArrowLeft') return null;
  const index = offered.indexOf(tab);
  if (index < 0) return null;
  return offered[(index + (key === 'ArrowRight' ? 1 : offered.length - 1)) % offered.length];
}

function sameDrawer(left: DrawerDraft, right: DrawerDraft, leftEnvelope: PurchaseFundDraft,
  rightEnvelope: PurchaseFundDraft): boolean {
  return left.counted === right.counted && left.contribution === right.contribution
    && left.fund === right.fund && left.observation === right.observation
    && leftEnvelope.counted === rightEnvelope.counted
    && leftEnvelope.cash === rightEnvelope.cash;
}

/** Whether the correction draft still matches what the closed settlement publishes (T10, S10). */
function sameCorrectionDraft(left: CorrectionDraft, right: CorrectionDraft): boolean {
  if (left.reason !== right.reason || left.counted_cash !== right.counted_cash
    || left.commission !== right.commission || left.fund !== right.fund) return false;
  const countedKeys = new Set([...Object.keys(left.counted), ...Object.keys(right.counted)]);
  for (const key of countedKeys) {
    if ((left.counted[Number(key)] ?? '') !== (right.counted[Number(key)] ?? '')) return false;
  }
  const materialKeys = new Set([...Object.keys(left.materials), ...Object.keys(right.materials)]);
  for (const key of materialKeys) {
    if ((left.materials[key] ?? '') !== (right.materials[key] ?? '')) return false;
  }
  return true;
}

/** The navigation a dirty settlement is waiting to continue to (T10, S10). */
type PendingSwitch =
  | { readonly kind: 'row'; readonly row: ClosingBoardRow }
  | { readonly kind: 'open'; readonly branch: number }
  | { readonly kind: 'closed'; readonly branch: number };

/**
 * The characters one material cell admits: whole units or kilograms with up to three decimals, with
 * the comma of the screen. The sheet of the closure and the correction of the closed settlement read
 * their cells with this same rule, so a quantity is never rounded into either one (S2, S8).
 */
function typedMaterialCell(unit: ClosingMaterialUnit, value: string): boolean {
  return (unit === 'kg' ? /^\d{0,9}(,\d{0,3})?$/ : /^\d{0,9}$/).test(value);
}

/** One quantity of the material sheet in a table cell: `12` units and `80,200 kg` (S8, S3). */
function materialQuantityText(unit: ClosingMaterialUnit, milli: bigint): string {
  return closingMaterialQuantityLabel(unit, closingMaterialWireText(unit, milli));
}

/** The difference of a row over what is typed, so the running difference is never a step behind. */
function draftDifference(line: ClosingCountLine, typed: string | undefined): number | null {
  const text = (typed ?? '').trim();
  if (text === '') return closingLineDifference(line);
  if (!/^\d{1,7}$/.test(text) || Number(text) > 1_000_000) return null;
  return Number(text) - line.expected_quantity;
}

/** The review rows shared by the pending correction and the correction form's live preview (T8). */
function CorrectionPreviewRows({ amounts, counts, materials }: {
  readonly amounts: readonly ClosingCorrectionAmountStep[];
  readonly counts: readonly ClosingCorrectionCountStep[];
  readonly materials: readonly ClosingCorrectionMaterialStep[];
}) {
  return <>
    {amounts.map(step => <tr key={step.kind} data-kind={step.kind}>
      <td>{step.label}</td>
      <td className="num">{closingMoneyText(step.current_cents)}</td>
      <td className="num">{closingMoneyText(step.proposed_cents)}</td>
      <td className={`num ${step.delta_cents < 0n ? 'neg' : 'pos'}`}>
        {closingCorrectionDeltaText(step.delta_cents)}</td>
    </tr>)}
    {counts.map(step => <tr key={`variant-${step.variant_id}`} data-variant-id={step.variant_id}>
      <td>{step.label}</td>
      <td className="num">{step.current_quantity}</td>
      <td className="num">{step.proposed_quantity}</td>
      <td className={`num ${step.delta < 0 ? 'neg' : 'pos'}`}>
        {closingCorrectionQuantityDeltaText(step.delta)}</td>
    </tr>)}
    {materials.map(step => <tr key={`material-${step.key}`}
      data-material-key={step.key}>
      <td><span>{step.label}</span>{' '}
        <small className="closing-muted">{step.line}</small></td>
      <td className="num">{materialQuantityText(step.unit, step.current_milli)}</td>
      <td className="num">{materialQuantityText(step.unit, step.proposed_milli)}</td>
      <td className={`num ${step.delta_milli < 0n ? 'neg' : 'pos'}`}>
        {closingMaterialDifferenceText(step.unit, step.delta_milli)}</td>
    </tr>)}
  </>;
}

function failureOf(error: unknown): ClosingAPIError {
  return error instanceof ClosingAPIError
    ? error : new ClosingAPIError('invalid_response', null);
}

function refusalMessage(error: ClosingAPIError): string {
  const refusal: ClosingRefusal | null = error.refusal;
  return refusal === null ? closingErrorMessages[error.code] : closingRefusalMessage(refusal);
}

/**
 * The warehouse writes the count sheet and the drawer of one settlement: the expected quantity is
 * the database's snapshot at the cut, the commission is reported beside the drawer and is inside
 * no cash identity, and the offer only leaves once the server's own contract admits it.
 */
export default function ClosingWorkspace({ csrf, branches, fetcher = globalThis.fetch }: ClosingWorkspaceProps) {
  const api = useMemo(() => createClosingAPI(fetcher), [fetcher]);
  const [newBranch, setNewBranch] = useState(0);
  const [revision, setRevision] = useState(0);
  const [boardRefresh, setBoardRefresh] = useState(0);
  const [boardPage, setBoardPage] = useState(1);
  const [boardPageSize, setBoardPageSize] = useState(25);
  const [boardStatus, setBoardStatus] = useState<ClosingBoardStatusFilter>('all');
  const [boardSearch, setBoardSearch] = useState('');
  const [board, setBoard] = useState<BoardState>({ phase: 'loading', page: null,
    counts: emptyBoardCounts, problem: '' });
  const [selection, setSelection] = useState<{ id: number; branch: number } | null>(null);
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [resumed, setResumed] = useState<number | null>(null);
  const [closedView, setClosedView] = useState<number | null>(null);
  const [closing, setClosing] = useState<Closing | null>(null);
  const [tab, setTab] = useState<WorkspaceTab>('conteo');
  // Whether the branch has a commission the warehouse fixed: read beside the document because
  // the document carries the rate it froze, not the one configured for the next proposal (S5).
  const [commissionMissing, setCommissionMissing] = useState(false);
  const [counted, setCounted] = useState<Record<number, string>>({});
  const [draft, setDraft] = useState<DrawerDraft>(emptyDrawerDraft);
  // The second envelope: its own draft, saved through the same cash draft as the drawer (S1, S5).
  const [envelope, setEnvelope] = useState<PurchaseFundDraft>(emptyPurchaseFundDraft);
  // The third account: the counts of the material sheet, saved beside the drawer (S8).
  const [materials, setMaterials] = useState<MaterialDraft>(emptyMaterialDraft);
  const [correction, setCorrection] = useState<CorrectionDraft | null>(null);
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [search, setSearch] = useState('');
  // The count sheet filters and pager (S7): brand, differences-only and its own client-side page.
  const [countBrand, setCountBrand] = useState('');
  const [countDifferencesOnly, setCountDifferencesOnly] = useState(false);
  const [countPage, setCountPage] = useState(1);
  const [countPageSize, setCountPageSize] = useState(25);
  const countInputs = useRef(new Map<number, HTMLInputElement>());
  const focusDifference = useRef(false);
  const [countJump, setCountJump] = useState(0);
  // The search of the material sheet: its own field, because it narrows its own sheet and the two
  // sheets never filter each other (S9).
  const [materialSearch, setMaterialSearch] = useState('');
  const [materialUsedPage, setMaterialUsedPage] = useState(1);
  const [materialUsedPageSize, setMaterialUsedPageSize] = useState(25);
  const [materialScrapPage, setMaterialScrapPage] = useState(1);
  const [materialScrapPageSize, setMaterialScrapPageSize] = useState(25);
  // The battery the admin counted and the cut did not know: a row the closure honours upward (S5).
  const [added, setAdded] = useState<readonly ClosingCatalogueVariant[]>([]);
  const [catalogueOpen, setCatalogueOpen] = useState(false);
  const [catalogueSearch, setCatalogueSearch] = useState('');
  const [cataloguePage, setCataloguePage] = useState(1);
  const [cataloguePageSize, setCataloguePageSize] = useState(catalogueDefaultPageSize);
  const [catalogueRefresh, setCatalogueRefresh] = useState(0);
  const [catalogueStatus, setCatalogueStatus] = useState('');
  const [catalogue, setCatalogue] = useState<CatalogueState>(emptyCatalogue);
  const [busy, setBusy] = useState(false);
  const [proposeOpen, setProposeOpen] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | null>(null);
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState('');
  const mounted = useRef(true);
  const lifetime = useRef(new AbortController());
  const pending = useRef(false);
  // Whether this screen is working on the document right now: an operation in flight, or work typed
  // and not saved yet. A live hint must never read the document again over either of them, because
  // reading it again is what discards the draft; the hint is remembered instead and applied once the
  // screen is idle.
  const working = useRef(false);
  // The frame that arrived while this screen was working: it waits here instead of being lost.
  const waiting = useRef(false);
  // The selection and the revision it was read under, for the handlers that call the API outside
  // the effects: choosing a row is one operation over this screen's own state (S5).
  const selectionRef = useRef<{ id: number; branch: number } | null>(null);
  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  // A settlement the server already returned (opening a new one) is on screen already, so the
  // detail read below skips exactly that one key and never fetches it twice.
  const skipDetail = useRef<string | null>(null);
  // The roving tab index of the tabs: the tabs are navigation, never two life cycles (S10).
  const tabButtons = useRef<Record<WorkspaceTab, HTMLButtonElement | null>>(
    { conteo: null, caja: null, materiales: null, correcciones: null });
  const catalogueBranch = closing === null ? 0 : closing.branch_location_id;

  useEffect(() => {
    const flight = lifetime.current;
    mounted.current = true;
    return () => { mounted.current = false; flight.abort(); };
  }, []);

  const chooseSelection = useCallback((next: { id: number; branch: number } | null) => {
    selectionRef.current = next;
    setSelection(next);
    // A settlement of its own starts with its count sheet unfolded: no filter, search or page of
    // the previous branch carries over (S7).
    setSearch(''); setCountBrand(''); setCountDifferencesOnly(false); setCountPage(1);
    setMaterialSearch(''); setMaterialUsedPage(1); setMaterialScrapPage(1);
    setCorrectionOpen(false);
    // The catalogue drawer belongs to one settlement too: a new selection opens it fresh (T9).
    setCatalogueOpen(false); setCatalogueStatus(''); setCatalogueSearch(''); setCataloguePage(1);
    setCataloguePageSize(catalogueDefaultPageSize);
    setProposeOpen(false);
  }, []);

  // Filling the sheet from the document the server answered is one operation over this screen's own state
  // setters, which never change: it is held once so the reads below can name it without restarting, and so
  // every handler that settles a document fills the sheet the same way.
  const apply = useCallback((document: Closing) => {
    setClosing(document);
    setCounted(countDraftFrom(document));
    setDraft(drawerDraftFrom(document));
    setEnvelope(purchaseFundDraftFrom(document));
    setMaterials(materialDraftFrom(document));
    setCorrection(document.status === 'closed' ? correctionDraftFrom(document) : null);
    // A row the server now holds is a line of the sheet, so it is no longer a local addition.
    setAdded(current => current.filter(line =>
      !document.count_lines.some(row => row.variant_id === line.variant_id)));
    setPhase('ready');
  }, []);

  // The bandeja across branches (S5): server-side pagination and state filter, plus the four state
  // totals the segmented filter prints with its counts. The first row follows the existing resume
  // rule — the live settlement when there is one, the newest otherwise — and never overrides a row
  // the admin already chose.
  useEffect(() => {
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setBoard(current => ({ ...current, phase: 'loading', problem: '' }));
    void (async () => {
      try {
        const statusFilter = boardStatus === 'all' ? undefined : boardStatus;
        const page = await api.board(boardPage, boardPageSize, statusFilter, controller.signal);
        if (!alive()) return;
        const counts: Record<ClosingStatus, number> = { open: 0, proposed: 0, rejected: 0, closed: 0 };
        await Promise.all(closingStatuses.map(async state => {
          if (statusFilter === state) { counts[state] = page.total_closings; return; }
          const answer = await api.board(1, 10, state, controller.signal);
          if (!alive()) return;
          counts[state] = answer.total_closings;
        }));
        if (!alive()) return;
        setBoard({ phase: 'ready', page, counts: Object.freeze(counts), problem: '' });
        if (selectionRef.current === null) {
          const live = page.closings.find(row => closingIsLive(row.status));
          const target = live ?? page.closings[0];
          if (target !== undefined) {
            setResumed(live ? target.id : null);
            setClosedView(live ? null : target.id);
            chooseSelection({ id: target.id, branch: target.branch_location_id });
          }
        }
      } catch (failure) {
        if (!alive()) return;
        const error = failureOf(failure);
        setBoard({ phase: 'error', page: null, counts: emptyBoardCounts,
          problem: error.code === 'invalid_response'
            ? closingBoardUnavailable : refusalMessage(error) });
      }
    })();
    return () => controller.abort();
  }, [api, boardPage, boardPageSize, boardStatus, revision, boardRefresh, chooseSelection]);

  const selectedBranch = selection === null ? 0 : selection.branch;
  // The configured rate of the selected branch, read beside the document and re-read when the
  // stream announces a change: a branch without one cannot propose and the bar names the fix (S5).
  useEffect(() => {
    if (selectedBranch === 0) return;
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    void (async () => {
      const commission = await api.commission(selectedBranch, controller.signal)
        .catch(() => 'unknown' as const);
      if (!alive()) return;
      setCommissionMissing(commission === null);
    })();
    return () => controller.abort();
  }, [api, selectedBranch, revision]);

  // One selected settlement is one detail read (S5): choosing a row or a stream hint reads it once,
  // filling the workspace region below the bandeja. A settlement the server already returned when it
  // opened is on screen already, so that key is skipped exactly once.
  useEffect(() => {
    if (selection === null) return;
    const key = `${selection.id}:${selection.branch}:${revision}`;
    if (skipDetail.current === key) { skipDetail.current = null; return; }
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setPhase('loading');
    setStatus('');
    setClosing(null);
    setCorrection(null);
    // The rows added for another settlement are not rows of this one, and the catalogue is not shared.
    setAdded([]); setCatalogue(emptyCatalogue); setCatalogueSearch('');
    setCatalogueOpen(false); setCatalogueStatus(''); setCataloguePage(1); setProposeOpen(false);
    void (async () => {
      try {
        const document = await api.detail(selection.id, controller.signal);
        if (!alive()) return;
        setProblem('');
        apply(document);
      } catch (failure) {
        if (!alive()) return;
        const error = failureOf(failure);
        setPhase('error');
        setProblem(error.code === 'invalid_response'
          ? closingDocumentUnavailable : refusalMessage(error));
      }
    })();
    return () => controller.abort();
  }, [api, apply, selection, revision]);

  // The catalogue drawer (T9, S10): every search, page and page size reads the branch catalogue from
  // the server, so 100+ variants are paged instead of truncated, and the total always stays visible.
  // A stale answer is never admitted: its controller is aborted when the request changes.
  useEffect(() => {
    // Reading the retry counter keeps it in the dependency list: pressing Reintentar reads again.
    void catalogueRefresh;
    if (!catalogueOpen || catalogueBranch === 0) return;
    if (!validSearch(catalogueSearch)) {
      setCatalogue({ phase: 'error', page: null, problem: closingSearchMessage });
      return;
    }
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setCatalogue({ phase: 'loading', page: null, problem: '' });
    void (async () => {
      try {
        const page = await api.catalogue(catalogueBranch, catalogueSearch.trim(), cataloguePage,
          cataloguePageSize, controller.signal);
        if (!alive()) return;
        setCatalogue({ phase: 'ready', page, problem: '' });
      } catch (failure) {
        if (!alive()) return;
        // The refusal of this read is about the catalogue, never about the settlement: a failure
        // of the settlement's own vocabulary would name the wrong document.
        const error = failureOf(failure);
        setCatalogue({ phase: 'error', page: null,
          problem: error.code === 'unauthenticated'
            ? closingErrorMessages.unauthenticated : closingCatalogueUnavailable });
      }
    })();
    return () => controller.abort();
  }, [api, catalogueOpen, catalogueBranch, catalogueSearch, cataloguePage, cataloguePageSize,
    catalogueRefresh]);

  async function createSettlement(targetBranch: number): Promise<void> {
    const document = await api.open(targetBranch, csrf, lifetime.current.signal);
    if (!mounted.current || lifetime.current.signal.aborted) return;
    const next = { id: document.id, branch: document.branch_location_id };
    skipDetail.current = `${next.id}:${next.branch}:${revisionRef.current}`;
    chooseSelection(next);
    setResumed(null);
    setClosedView(null);
    setAdded([]); setCatalogue(emptyCatalogue); setCatalogueOpen(false); setCatalogueStatus('');
    apply(document);
    setStatus(`Rendición #${document.id} abierta: la sucursal queda congelada hasta que la acepte.`);
    setBoardRefresh(value => value + 1);
  }

  async function runOpen(task: () => Promise<void>) {
    if (busy || pending.current) return;
    pending.current = true; setBusy(true); setProblem(''); setStatus('Abriendo la rendición…');
    setAdded([]); setCatalogue(emptyCatalogue); setCatalogueOpen(false); setCatalogueStatus('');
    try {
      await task();
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const error = failureOf(failure);
      setStatus('');
      setProblem(refusalMessage(error));
      // A branch that already holds a settlement is not an error to correct: it is the document
      // the admin has to work on, and the server named it.
      if (error.code === 'settlement_live') setRevision(value => value + 1);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  // The opening flow the control preserves (S5): resume the live settlement of the branch when it
  // has one, show its last closure otherwise, and open a new one when the branch has no history.
  async function performOpenBranch(wanted: number) {
    await runOpen(async () => {
      const page = await api.history(wanted, 1, 25, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const live = page.closings.find(row => closingIsLive(row.status));
      const target = live ?? page.closings[0];
      if (target === undefined) {
        await createSettlement(wanted);
        return;
      }
      setResumed(live ? target.id : null);
      setClosedView(live ? null : target.id);
      chooseSelection({ id: target.id, branch: wanted });
      setStatus('');
    });
  }

  async function openBranch() {
    const wanted = newBranch;
    if (wanted === 0) return;
    if (hasUnsavedChanges) { setPendingSwitch({ kind: 'open', branch: wanted }); return; }
    await performOpenBranch(wanted);
  }

  async function performOpenSettlementFromClosed(targetBranch: number) {
    await runOpen(() => createSettlement(targetBranch));
  }

  function openSettlementFromClosed(targetBranch: number) {
    if (hasUnsavedChanges) { setPendingSwitch({ kind: 'closed', branch: targetBranch }); return; }
    void performOpenSettlementFromClosed(targetBranch);
  }

  function performSelectRow(row: ClosingBoardRow) {
    const next = { id: row.id, branch: row.branch_location_id };
    setProblem(''); setStatus('');
    setResumed(null);
    setClosedView(row.status === 'closed' ? row.id : null);
    chooseSelection(next);
  }

  function selectRow(row: ClosingBoardRow) {
    const next = { id: row.id, branch: row.branch_location_id };
    if (selectionRef.current?.id === next.id && selectionRef.current?.branch === next.branch) return;
    if (hasUnsavedChanges) { setPendingSwitch({ kind: 'row', row }); return; }
    performSelectRow(row);
  }

  /** Clears every draft that was not saved so the discarded work never survives a switch (T10). */
  function discardDraftEdits() {
    if (closing !== null) {
      setCounted(countDraftFrom(closing));
      setDraft(drawerDraftFrom(closing));
      setEnvelope(purchaseFundDraftFrom(closing));
      setMaterials(materialDraftFrom(closing));
      setCorrection(closing.status === 'closed' ? correctionDraftFrom(closing) : null);
    }
    setAdded([]);
    setProblem('');
    setStatus('');
    setCatalogueOpen(false);
    setCatalogueStatus('');
  }

  function keepEditing() {
    if (busy) return;
    setPendingSwitch(null);
  }

  function confirmDiscard() {
    if (busy || pendingSwitch === null) return;
    const target = pendingSwitch;
    setPendingSwitch(null);
    discardDraftEdits();
    if (target.kind === 'row') performSelectRow(target.row);
    else if (target.kind === 'open') void performOpenBranch(target.branch);
    else void performOpenSettlementFromClosed(target.branch);
  }

  function clearBoardFilters() {
    setBoardStatus('all'); setBoardSearch(''); setBoardPage(1);
  }

  /** Clears the count filters and returns to the first page, keeping the chosen page size (S7). */
  function clearCountFilters() {
    setSearch(''); setCountBrand(''); setCountDifferencesOnly(false); setCountPage(1);
  }

  /**
   * The explicit jump to the first difference: turns the differences filter on, returns to the
   * first page because differing rows sort first, and focuses the first differing counted cell.
   */
  function goToFirstDifference() {
    setCountDifferencesOnly(true);
    setCountPage(1);
    focusDifference.current = true;
    setCountJump(value => value + 1);
  }

  async function save() {
    const current = closing;
    if (!current || busy || pending.current) return;
    if (!closingIsEditable(current.status)) {
      setStatus(''); setProblem('La rendición no admite cambios en este estado.');
      return;
    }
    // A save sends only what was counted: the rows whose count changed, added rows included.
    const changed = closingCountChanges(rows, counted);
    let lines: readonly CountPayloadLine[];
    try { lines = changed.length === 0 ? [] : canonicalCountPayload(changed); }
    catch (failure) {
      setStatus('');
      setProblem(failure instanceof Error && failure.message ? failure.message : closingQuantityMessage);
      return;
    }
    let drawer: DrawerPayload;
    try { drawer = canonicalDrawerPayload(draft, envelope); }
    catch (failure) {
      setStatus('');
      setProblem(failure instanceof Error && failure.message ? failure.message : closingObservationMessage);
      return;
    }
    // A count of the material sheet that cannot be read is named instead of being saved: the two
    // sheets travel together, so the drawer is never written without the counts beside it (S8).
    if (materialReading.problem !== '') {
      setStatus(''); setProblem(materialReading.problem);
      return;
    }
    pending.current = true; setBusy(true); setStatus('Guardando el borrador…'); setProblem('');
    let saved: Closing | null = null;
    try {
      // A sheet longer than one request is saved in order, so no counted line is ever left out.
      for (const batch of closingCountBatches(lines)) {
        saved = await api.count(current.id, batch, csrf, lifetime.current.signal);
        if (!mounted.current || lifetime.current.signal.aborted) return;
      }
      // The counts of the materials go in the same draft as the drawer, in their own route: only
      // the lines the warehouse typed, in the shape each kind takes (S8, S10).
      if (materialReading.changes.length > 0) {
        saved = await api.materials(current.id, materialReading.changes, csrf, lifetime.current.signal);
        if (!mounted.current || lifetime.current.signal.aborted) return;
      }
      const document = await api.cash(current.id, drawer, csrf, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      apply(document);
      setStatus('Borrador guardado: el conteo y la caja quedan registrados y sobreviven a una recarga.');
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      // What the server already wrote is kept: a refused drawer never discards a saved count.
      if (saved !== null) apply(saved);
      setStatus('');
      setProblem(refusalMessage(failureOf(failure)));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function openPropose() {
    if (closing === null || busy || blocked || !editable) return;
    setProblem('');
    setProposeOpen(true);
  }

  function closePropose() {
    if (busy) return;
    setProblem('');
    setProposeOpen(false);
  }

  async function propose() {
    const current = closing;
    if (!current || busy || pending.current) return;
    pending.current = true; setBusy(true); setStatus('Proponiendo la rendición a la sucursal…'); setProblem('');
    try {
      const document = await api.propose(current.id, csrf, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      apply(document);
      setProposeOpen(false);
      setStatus('Rendición propuesta a la sucursal: ahora espera su aceptación o su rechazo con motivo.');
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const error = failureOf(failure);
      setStatus('');
      // The refusal is the server's, named with the fact it is about: the sheet on screen may be
      // older than the settlement the server holds, and only the server knows which one counts.
      // The confirmation stays open so the refusal is read next to the action that caused it.
      setProblem(refusalMessage(error));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  /**
   * Proposes one correction of the closed settlement: the reason and the values that changed, and
   * nothing else. The screen reads the settlement again after it, so what it publishes is the
   * correction the server holds and not a copy the warehouse typed (S16).
   */
  async function proposeCorrection() {
    const current = closing;
    const typed = correction;
    if (!current || typed === null || busy || pending.current) return;
    let body: CorrectionBody;
    try { body = canonicalCorrection(current, typed); }
    catch (failure) {
      setStatus(''); setProblem(failure instanceof Error && failure.message
        ? failure.message : closingCorrectionValueMessage);
      return;
    }
    pending.current = true; setBusy(true); setStatus('Proponiendo la corrección a la sucursal…'); setProblem('');
    try {
      await api.correction(current.id, body, csrf, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const document = await api.detail(current.id, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      apply(document);
      setCorrectionOpen(false);
      setProblem('');
      setStatus('Corrección propuesta a la sucursal: espera su aceptación o su rechazo con motivo.');
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      setStatus('');
      setProblem(refusalMessage(failureOf(failure)));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function setCountedValue(line: ClosingCountLine, value: string) {
    if (!/^\d{0,7}$/.test(value)) return;
    // A row the document already states is never blanked: an empty cell is exactly the "still to
    // count" marker this contract does not have, and the closure always reads a quantity (S1, S2).
    if (value === '' && closingSeedQuantity(line) !== '') {
      setProblem('La cantidad de una variante no se borra, se corrige: la planilla arranca coincidiendo con el sistema.');
      return;
    }
    setProblem('');
    setCounted(current => ({ ...current, [line.variant_id]: value }));
  }

  /**
   * Moves the focus between the counted cells of one sheet with the arrows and `Enter`: the rows are
   * read in the order the sheet shows them, and the first and the last one do not wrap around.
   */
  function moveFocus(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Enter' && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const inputs = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement>('input'));
    const index = inputs.indexOf(document.activeElement as HTMLInputElement);
    if (index < 0) return;
    const next = event.key === 'ArrowUp' ? index - 1 : index + 1;
    if (next < 0 || next >= inputs.length) return;
    event.preventDefault();
    inputs[next].focus();
  }

  /**
   * Moves the selection between the tabs this settlement offers with the arrows, the one interaction
   * model the screens share with the purchases tabs: the focus follows the tab the arrow selects.
   */
  function moveTab(event: KeyboardEvent<HTMLDivElement>) {
    const next = workspaceTabAfter(activeTab, event.key, offeredTabs);
    if (next === null) return;
    event.preventDefault();
    setTab(next);
    tabButtons.current[next]?.focus();
  }

  /**
   * Types one counted quantity of the material sheet. A count the document already holds is never
   * blanked — the delivery is exactly what was counted — and a cell that cannot be read is left as
   * it is, so the difference on screen never disagrees with what would be saved (S8, S9).
   */
  function setMaterialValue(row: ClosingMaterialRow, value: string) {
    if (!typedMaterialCell(row.unit, value)) return;
    if (value.trim() === '' && closingMaterialSeed(row.line) !== '') {
      setProblem(closingMaterialClearedMessage);
      return;
    }
    setProblem('');
    setMaterials(current => ({ ...current, [row.key]: value }));
  }

  const rail: ClosingRail | null = closing === null ? null : closingRail(closing);
  const view = rail === null ? null : drawerView(rail, draft);
  // The second envelope, over the facts the document publishes and the draft it typed (S1, S5).
  const fund = closing === null ? null : closing.purchase_fund;
  const fundView = fund === null ? null : purchaseFundView(fund, envelope);
  const editable = closing !== null && closingIsEditable(closing.status);
  // The sheet the admin works on: the snapshot of the cut plus the rows added by hand (S5).
  const rows = closing === null ? [] : closingSheetRows(closing, added);
  const takenIds = closing === null ? new Set<number>() : closingSheetVariantIDs(closing, added);
  const catalogueVariants = catalogue.page === null ? [] : catalogue.page.variants;
  const options = closingCatalogueOptions(catalogueVariants, takenIds);
  const addableCount = options.filter(option => option.state === 'addable').length;
  const catalogueTotal = catalogue.page === null ? 0 : catalogue.page.total_variants;
  const cataloguePages = closingCataloguePageCount(catalogueTotal, cataloguePageSize);
  const safeCataloguePage = Math.min(Math.max(1, cataloguePage), cataloguePages);
  const catalogueFirstRow = catalogueTotal === 0 ? 0
    : (safeCataloguePage - 1) * cataloguePageSize + 1;
  const catalogueLastRow = catalogueTotal === 0 ? 0
    : Math.min(safeCataloguePage * cataloguePageSize, catalogueTotal);

  /** Adds one variant of the branch catalogue as a row with no expected quantity at all. */
  function addLine(variant: ClosingCatalogueVariant): boolean {
    if (takenIds.has(variant.variant_id)) return false;
    try {
      setAdded(current => closingAddLine(current, variant, takenIds));
      setProblem('');
      return true;
    } catch (failure) {
      setStatus('');
      setProblem(failure instanceof Error && failure.message ? failure.message
        : closingCatalogueEmpty);
      return false;
    }
  }

  function addFromCatalogue(variant: ClosingCatalogueVariant) {
    const label = catalogueOptionLabel(variant);
    if (addLine(variant)) setCatalogueStatus(`Agregada: ${label}`);
  }

  function openCatalogue() {
    setProblem('');
    setCatalogueSearch('');
    setCataloguePage(1);
    setCataloguePageSize(catalogueDefaultPageSize);
    setCatalogueStatus('');
    setCatalogueOpen(true);
  }

  function closeCatalogue() {
    if (busy) return;
    setProblem('');
    setCatalogueStatus('');
    setCatalogueOpen(false);
  }

  const changed = closing === null ? [] : closingCountChanges(rows, counted);
  // The third account over the draft: its rows, its totals, the head the strip names and the lines
  // that are about to travel with the drawer (S7, S8, S9).
  const materialReading = closingMaterialReading(closing === null ? [] : closingMaterialLines(closing),
    materials);
  const unsaved = closing !== null
    && (changed.length > 0 || added.length > 0 || materialReading.unsaved
      || !sameDrawer(draft, drawerDraftFrom(closing), envelope, purchaseFundDraftFrom(closing)));
  // The correction draft of a closed settlement is unsaved work too, so leaving the row asks first
  // (T10), while the offer's own blockers keep the exact facts they always read (unsaved).
  const correctionDirty = closing !== null && closing.status === 'closed' && correction !== null
    && !sameCorrectionDraft(correction, correctionDraftFrom(closing));
  const hasUnsavedChanges = unsaved || correctionDirty;
  // Whether this screen is working on the document right now, as one scalar of this render: the effect that
  // applies a remembered hint re-runs when this term changes and on nothing else, while the subscription
  // above reads the same value through the ref at call time.
  const workingNow = busy || unsaved;
  working.current = workingNow;

  // The settlement of the branch arrives on the branch's own stream (058): the screen reads its
  // history and its document again instead of waiting for a reload, so a settlement another window
  // opened and a decision the branch made appear here in place (S10).
  useEffect(() => subscribeClosingInvalidation(() => {
    if (!mounted.current || lifetime.current.signal.aborted) return;
    if (working.current) { waiting.current = true; return; }
    setRevision(value => value + 1);
  }), []);

  // A hint that arrived while the sheet was being typed or saved is applied as soon as the screen is
  // idle -- the draft submitted, dismissed or back to the document -- exactly once, so the settlement
  // that changed meanwhile still lands without a reload and without discarding the draft (S10).
  useEffect(() => {
    if (!waiting.current || !mounted.current || lifetime.current.signal.aborted || workingNow) return;
    waiting.current = false;
    setRevision(value => value + 1);
  }, [workingNow]);
  const blockers = closing === null || view === null ? [] : closingBlockers(closing, view, unsaved, commissionMissing);
  const blocked = blockers.length > 0;
  // The count sheet in display order (S7): the differing rows first, stable otherwise, then the
  // search, the brand and the differences check narrow it without leaving the client.
  const countOrdered = closingDifferenceFirstLines(rows);
  const searchValid = validSearch(search);
  const countSearched = searchValid ? filterCountLines(countOrdered, search) : countOrdered;
  const countBranded = countBrand === ''
    ? countSearched
    : countSearched.filter(line => closingIsBatteryLine(line) && line.brand === countBrand);
  const countFiltered = countDifferencesOnly
    ? countBranded.filter(line => closingLineDifference(line) !== 0) : countBranded;
  const countBrands = closing === null ? [] : Array.from(new Set(closing.count_lines.flatMap(
    line => closingIsBatteryLine(line) ? [line.brand] : [])))
    .sort((left, right) => left.localeCompare(right, 'es'));
  const countTotal = countFiltered.length;
  const countPages = Math.max(1, Math.ceil(countTotal / countPageSize));
  const safeCountPage = Math.min(Math.max(1, countPage), countPages);
  const countFirstRow = countTotal === 0 ? 0 : (safeCountPage - 1) * countPageSize + 1;
  const countLastRow = countTotal === 0 ? 0 : Math.min(safeCountPage * countPageSize, countTotal);
  const countPageRows = countFiltered.slice((safeCountPage - 1) * countPageSize,
    safeCountPage * countPageSize);
  const firstDifferenceID = countFiltered.find(line => closingLineDifference(line) !== 0)?.variant_id ?? null;
  const countHasDifference = closingDifferenceBatteryCount(countOrdered) > 0;
  const countNarrowed = search.trim() !== '' || countBrand !== '' || countDifferencesOnly;
  // The explicit "Ir a la primera diferencia" is the only thing that moves the focus into the
  // sheet: it activates the differences filter and lands on the first differing cell on screen.
  useEffect(() => {
    if (!focusDifference.current || countJump === 0) return;
    focusDifference.current = false;
    if (firstDifferenceID === null) return;
    countInputs.current.get(firstDifferenceID)?.focus();
  }, [countJump, firstDifferenceID]);
  const materialSearchValid = validSearch(materialSearch);
  // The count of the draft against the system: purely local, it is neither sent nor stored (S2).
  const countReading = closingCountReading(rows, counted);
  const changedIDs = new Set(countReading.differences.map(entry => entry.variant_id));
  const countTag = countReading.differing === 0
    ? closingCountMatchTag : closingCountDifferenceText(countReading.differing);
  const reasonID = 'closing-block-reason';
  const period = closing === null ? null : closingPeriod(closing.period_start, closing.cut_at);
  // The rail answers to what is typed, over the facts the settlement holds: the difference and
  // what the warehouse takes move with the draft before anything is saved.
  const liveDifference = view === null ? null : view.difference_cents;
  const liveTaken = view === null ? null : view.taken_cents;
  const liveBound = view === null ? null : view.bound_cents;
  const liveBoundText = liveBound === null ? 'Hasta Bs —'
    : view !== null && view.contribution_cents !== null && view.contribution_cents > 0n
      ? `Hasta ${closingMoneyText(liveBound)} (lo contaste en la caja + aporte del Almacén)`
      : `Hasta ${closingMoneyText(liveBound)} (lo contaste en la caja)`;
  const exceedBlocker = blockers.find(blocker => blocker.code === 'fund_exceeds_drawer') ?? null;
  // The corrections of a closed settlement: what the accepted ones already changed and, when there
  // is one, the correction that still waits for the branch. A live settlement has neither, and no
  // correction figure is ever shown for one (S16).
  const acceptedCorrections = closing === null ? [] : closingAcceptedCorrections(closing);
  const pendingCorrection = closing === null ? null : closingPendingCorrection(closing);
  // The corrections are a fact of a settlement that is `closed`, so a live one does not offer that
  // tab at all and the sheets keep the room the panel used to take below them (S16).
  const offeredTabs = workspaceOfferedTabs(closing !== null && closing.status === 'closed');
  // A selection left on a tab this settlement does not offer falls back to the count sheet, so one
  // panel is always the one the operator is reading.
  const activeTab: WorkspaceTab = offeredTabs.includes(tab) ? tab : 'conteo';
  const differenceCount = closing === null ? 0 : closingDifferenceBatteryCount(closing.count_lines);
  const differenceTag = differenceCount > 0 ? `${differenceCount} con diferencia` : 'Sin diferencias';
  const differenceBadge = closingDifferenceCountText(differenceCount);
  const cashDifferenceText = liveDifference === null ? 'Sin contar'
    : liveDifference === 0n ? closingDifferenceName(liveDifference) : closingSignedText(liveDifference);
  const cashDifferenceNameText = liveDifference === null ? 'Sin contar'
    : closingDifferenceName(liveDifference);
  const cashDifferenceTone = liveDifference === null || liveDifference === 0n ? 'zero'
    : liveDifference < 0n ? 'neg' : 'pos';
  const cashBadgeTone = liveDifference === null || liveDifference === 0n ? ''
    : liveDifference < 0n ? 'short' : 'ok';
  const materialsBadgeTone = materialReading.difference
    ? materialReading.tone === 'neg' ? 'short' : materialReading.tone === 'pos' ? 'ok' : 'warn'
    : '';
  const fundNewText = fundView === null ? 'Sin sobre'
    : fundView.new_cents === null ? 'Sin declarar' : closingMoneyText(fundView.new_cents);
  const fundExpectedText = fundView === null ? 'Sin sobre' : closingMoneyText(fundView.expected_cents);
  const fundDifference = fundView === null ? null : fundView.difference_cents;
  const fundDifferenceSummary = fundDifference === null ? 'Sin contar'
    : fundDifference === 0n ? closingDifferenceName(fundDifference)
    : `${closingDifferenceName(fundDifference)} · ${closingSignedText(fundDifference)}`;
  const correctedAmounts = closing === null ? [] : closingCorrectedAmounts(closing);
  const correctedCounts = closing === null ? [] : closingCorrectedCounts(closing);
  const correctedMaterials = closing === null ? [] : closingCorrectedMaterials(closing);
  const preview = closing === null ? null : closingCorrectionPreview(closing);
  const draftPreview = closing === null || correction === null
    ? null : closingCorrectionDraftPreview(closing, correction);
  const correctionIssue: { body: CorrectionBody | null; problem: string } = (() => {
    if (closing === null || correction === null) {
      return { body: null, problem: closingCorrectionValueMessage };
    }
    try { return { body: canonicalCorrection(closing, correction), problem: '' }; }
    catch (failure) {
      return { body: null, problem: failure instanceof Error && failure.message
        ? failure.message : closingCorrectionReasonMessage };
    }
  })();

  const statusGroups = closingBoardStatusGroups(board.counts);
  const boardSearchValid = validSearch(boardSearch);
  const pageRows = board.page === null ? [] : board.page.closings;
  const visibleBoardRows = boardSearchValid ? filterClosingBoardRows(pageRows, boardSearch) : pageRows;
  const boardTotal = board.page === null ? 0 : board.page.total_closings;
  const boardPages = Math.max(1, Math.ceil(boardTotal / boardPageSize));
  const boardFirstRow = boardTotal === 0 ? 0 : (boardPage - 1) * boardPageSize + 1;
  const boardLastRow = boardTotal === 0 ? 0 : Math.min(boardPage * boardPageSize, boardTotal);
  const boardNarrowed = boardSearchValid && boardSearch.trim() !== '';
  const boardFiltered = boardStatus !== 'all' || boardSearch.trim() !== '';

  return <section className="closing-workspace closing-workspace-compact" aria-labelledby="closing-title">
    {/* The skip link of the artboard: it moves the keyboard past the bandeja to the selected
        rendition, and never changes the hash the router reads (S11, T12). The router owns every
        hash, so the anchor prevents the default jump and moves the focus itself. */}
    {/* biome-ignore lint/a11y/useValidAnchor: the hash router owns the location, so the skip link focuses the target instead of navigating */}
    <a className="closing-skip" href="#closing-selected-title"
      onClick={event => {
        event.preventDefault();
        document.getElementById('closing-selected-title')?.focus();
      }}>Ir al contenido</a>
    <header className="closing-heading closing-bandeja-heading">
      <div>
        <small>ALMACÉN / RENDICIONES</small>
        <h1 id="closing-title">Bandeja de rendiciones</h1>
        <p>Todas las sucursales a la vista: estado, período, diferencias de conteo y diferencia de caja. Elegí una fila y la rendición se abre en la región de abajo.</p>
      </div>
      <div className="closing-headctl" role="group" aria-label="Apertura de rendición">
        <label htmlFor="closing-branch">Nueva rendición por sucursal
          <select id="closing-branch" value={newBranch === 0 ? '' : String(newBranch)} disabled={busy}
            onChange={event => setNewBranch(Number(event.target.value) || 0)}>
            <option value="">Elegí la sucursal que vas a rendir</option>
            {branches.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
          </select>
        </label>
        <button type="button" className="primary" disabled={busy || newBranch === 0}
          onClick={() => void openBranch()}>Abrir rendición</button>
      </div>
    </header>

    <p role="status" className="closing-status">{status}</p>

    <section className="closing-panel closing-bandeja" aria-labelledby="bandeja-title">
      <header className="closing-panel-head closing-bandeja-head">
        <div>
          <h2 id="bandeja-title">Rendiciones por sucursal</h2>
          <p>Una fila por rendición. Las rendiciones se eligen por sucursal, no por historial: el índice ordena la más reciente primero y filtra por estado.</p>
        </div>
        <span className="closing-tag closing-bandeja-total">{board.page === null ? '…'
          : `${board.page.total_closings} ${board.page.total_closings === 1 ? 'rendición' : 'rendiciones'}`}</span>
      </header>
      <div className="closing-bandeja-filters">
        <div className="closing-seg" role="group" aria-label="Filtrar por estado">
          {statusGroups.map(group => <button key={group.filter} type="button"
            aria-pressed={boardStatus === group.filter}
            onClick={() => { setBoardStatus(group.filter); setBoardPage(1); }}>
            {group.label} <b>{group.count}</b>
          </button>)}
        </div>
        <div className="closing-bandeja-search">
          <label htmlFor="closing-board-search">Buscar sucursal</label>
          <input id="closing-board-search" type="search" autoComplete="off"
            placeholder="Sopocachi, Miraflores" value={boardSearch}
            onChange={event => setBoardSearch(event.target.value)} />
        </div>
      </div>
      {board.phase === 'loading' && <p role="status" className="closing-muted closing-bandeja-state">
        Consultando la bandeja de rendiciones…
      </p>}
      {board.phase === 'error' && <div role="alert" className="closing-problem closing-bandeja-state">
        {board.problem}
        <button type="button" onClick={() => setBoardRefresh(value => value + 1)}>Reintentar</button>
      </div>}
      {board.phase === 'ready' && board.page !== null && <>
        {!boardSearchValid && <p role="alert" className="closing-problem closing-bandeja-state">
          {closingSearchMessage}
        </p>}
        {boardNarrowed && pageRows.length > 0 && <p role="status"
          className="closing-muted closing-bandeja-info">
          La búsqueda de sucursal filtra solo las filas de esta página: mostrando {visibleBoardRows.length} de {pageRows.length} rendiciones.
        </p>}
        {pageRows.length === 0 && (boardFiltered
          ? <div className="closing-bandeja-state closing-bandeja-empty">
            <p className="closing-muted">Ninguna rendición coincide con el filtro.</p>
            <button type="button" onClick={clearBoardFilters}>Limpiar filtros</button>
          </div>
          : <p className="closing-bandeja-state closing-muted closing-bandeja-empty">
            No hay rendiciones registradas todavía.
          </p>)}
        {pageRows.length > 0 && visibleBoardRows.length === 0 &&
          <div className="closing-bandeja-state closing-bandeja-empty">
            <p className="closing-muted">
              Ninguna rendición de esta página coincide con «{boardSearch.trim()}».
            </p>
            <button type="button" onClick={() => setBoardSearch('')}>Limpiar búsqueda</button>
          </div>}
        {visibleBoardRows.length > 0 &&
          <div className="closing-table-wrap closing-bandeja-table-wrap">
            <table className="closing-table closing-bandeja-table">
              <caption>
                {`Rendiciones de todas las sucursales · página ${board.page.page} de ${boardPages} sobre ${boardTotal}; la búsqueda de sucursal filtra solo las filas de esta página.`}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Sucursal</th>
                  <th scope="col">Estado</th>
                  <th scope="col">Período</th>
                  <th scope="col" className="num">Diferencias de conteo</th>
                  <th scope="col" className="num">Diferencia de caja</th>
                  <th scope="col">Última acción</th>
                </tr>
              </thead>
              <tbody>
                {visibleBoardRows.map(row => {
                  const chosen = selection?.id === row.id
                    && selection?.branch === row.branch_location_id;
                  return <tr key={row.id} data-closing-id={row.id}
                    className={chosen ? 'selected' : undefined}>
                    <td>
                      <button type="button" className="branch-link" aria-pressed={chosen}
                        aria-label={`Abrir rendición de ${row.branch_name}`}
                        onClick={() => selectRow(row)}>{row.branch_name}</button>
                    </td>
                    <td><span className={`closing-tag closing-status-pill ${boardStatusTone(row.status)}`}>
                      {closingStatusLabels[row.status]}
                    </span></td>
                    <td className="nowrap">
                      {closingPeriodLabel(closingPeriod(row.period_start, row.cut_at))}
                    </td>
                    <td className="num">{row.count_differences}</td>
                    <td className={`num diff ${boardDifferenceTone(row.cash_difference_cents)}`}>
                      {row.cash_difference_cents === null
                        ? 'Sin contar' : closingSignedText(row.cash_difference_cents)}
                    </td>
                    <td className="muted small">{closingBoardLastActionText(row)}</td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>}
        <Pager ariaLabel="Paginación de la bandeja" rowsLabel="Rendiciones por página"
          id="closing-board-size" unit={{ one: 'rendición', many: 'rendiciones' }}
          ready={board.phase === 'ready'} pageNumber={boardPage} pageSize={boardPageSize}
          pageSizes={closingBoardPageSizes} total={boardTotal}
          firstRow={boardFirstRow} lastRow={boardLastRow} busy={false}
          setPageNumber={setBoardPage} setPageSize={setBoardPageSize} />
        <p className="closing-help">
          Filtrar por estado o buscar una sucursal no cambia el orden: la rendición más reciente queda arriba.
          El filtro de estado y la paginación los resuelve el servidor; la búsqueda de sucursal filtra solo las filas de la página cargada.
        </p>
      </>}
    </section>

    <section className="closing-selected" aria-labelledby="closing-selected-title">
      <header className="closing-selected-head">
        <div>
          <small>RENDICIÓN SELECCIONADA</small>
          <h2 id="closing-selected-title" tabIndex={-1}>{closing === null
            ? 'Rendición de cuentas'
            : `${closing.branch_name} · ${closingStatusLabels[closing.status]}`}</h2>
          {closing !== null && period !== null && <p className="closing-selected-meta">
            Período <span>{closingPeriodLabel(period)}</span>
            {' · '}última acción <span>{closingBoardLastActionText(closing)}</span>
          </p>}
        </div>
        {closing !== null && <div className="closing-selected-tags">
          {closingIsLive(closing.status) && <span className="closing-tag frozen">Sucursal congelada</span>}
          <span className={`closing-tag ${closingIsLive(closing.status) ? 'live' : 'closed'}`}>
            {closingStatusLabels[closing.status]}
          </span>
          <span className={`closing-tag ${differenceCount > 0 ? 'warn' : ''}`}>{differenceTag}</span>
        </div>}
      </header>
      {closing !== null && period !== null && period.empty
        && <small className="closing-muted closing-selected-note">
          Primera rendición: el período arranca y corta en el mismo instante.
        </small>}
      {resumed !== null && <p role="status" className="closing-note">
        La sucursal ya tenía la rendición #{resumed} abierta: la retomamos con su conteo y su caja.
      </p>}
      {closing !== null && closing.status === 'proposed'
        && <p className="closing-note closing-readonly-notice">
          Esta rendición ya fue propuesta a la sucursal: no admite edición desde el Almacén.
          La sucursal decide si la acepta o la rechaza con motivo.
        </p>}
      {closing !== null && closing.status === 'closed' && <div className="closing-selected-closed">
        <p className="closing-note closing-readonly-notice">
          Mostrando la rendición #{closedView ?? closing.id} cerrada: no se reabre, se corrige con
          aprobación de la sucursal.
        </p>
        <button type="button" className="primary" disabled={busy}
          onClick={() => void openSettlementFromClosed(closing.branch_location_id)}>
          Abrir rendición de cuentas
        </button>
      </div>}
      {phase === 'loading' && <p role="status" className="closing-muted">Consultando la rendición…</p>}
      {problem !== '' && closing === null && <p role="alert" className="closing-problem">{problem}
        <button type="button" disabled={busy}
          onClick={() => { setProblem(''); setRevision(value => value + 1); }}>Recargar la rendición</button>
      </p>}
      {phase === 'idle' && selection === null
        && <p className="closing-muted">Elegí una rendición de la bandeja para abrirla en esta región.</p>}

    {closing !== null && rail !== null && view !== null && <>
      <div className="closing-workspace-body">
        <div className="closing-workspace-main">
      {/* The four measurable facts of the selected settlement (S6): each one is a button that
          selects the panel it belongs to, with its true reading in words and in its own unit. */}
      <div className="closing-band" role="group" aria-label="Resumen de la rendición seleccionada">
        <button type="button" className="closing-band-cell"
          aria-pressed={activeTab === 'conteo'} aria-controls="closing-panel-conteo"
          aria-label={`Diferencias de conteo: ${differenceCount}`}
          onClick={() => setTab('conteo')}>
          <span className="closing-band-label">Diferencias de conteo</span>
          <strong className={`closing-band-value ${differenceCount > 0 ? 'warn' : 'zero'}`}>
            {differenceCount}
          </strong>
        </button>
        <button type="button" className="closing-band-cell"
          aria-pressed={activeTab === 'caja'} aria-controls="closing-panel-caja"
          aria-label={`Diferencia de caja: ${cashDifferenceText}${liveDifference !== null
            && liveDifference !== 0n ? `, ${cashDifferenceNameText}` : ''}`}
          onClick={() => setTab('caja')}>
          <span className="closing-band-label">Diferencia de caja</span>
          <strong className={`closing-band-value ${cashDifferenceTone}`}>
            {cashDifferenceText}
          </strong>
        </button>
        <button type="button" className="closing-band-cell"
          aria-pressed={activeTab === 'materiales'} aria-controls="closing-panel-materiales"
          aria-label={`Materiales: ${materialReading.value}`}
          onClick={() => setTab('materiales')}>
          <span className="closing-band-label">Materiales</span>
          <strong className={`closing-band-value ${materialReading.tone}`}>
            {materialReading.value}
          </strong>
        </button>
        <button type="button" className="closing-band-cell"
          aria-pressed={activeTab === 'caja'} aria-controls="closing-panel-caja"
          aria-label={fundView === null ? `Fondo de compras: ${fundNewText}`
            : `Fondo de compras: ${fundNewText}, esperado ${fundExpectedText}`}
          onClick={() => setTab('caja')}>
          <span className="closing-band-label">Fondo de compras</span>
          <strong className="closing-band-value">{fundNewText}</strong>
          {fundView !== null && <span className="closing-band-sub">
            {`esperado ${fundExpectedText}`}
          </span>}
        </button>
      </div>

      {/* One settlement, one closure, one acceptance: the tabs are navigation over the same
          document (S10). Each tab carries the difference or the pending fact of its account in
          words, never a bare dot, and only the selected panel is visible (S6, S13). */}
      <div className="closing-tabs" role="tablist" aria-label={closingTabsLabel} onKeyDown={moveTab}>
        {offeredTabs.map(key => {
          const badge = key === 'conteo' ? { text: differenceBadge, tone: differenceCount > 0 ? 'warn' : '' }
            : key === 'caja' ? { text: cashDifferenceText, tone: cashBadgeTone }
            : key === 'materiales'
              ? { text: materialReading.value, tone: materialsBadgeTone }
              : pendingCorrection !== null
                ? { text: 'Corrección pendiente', tone: 'warn' }
                : null;
          return <button key={key} type="button" role="tab" id={`closing-tab-${key}`}
            aria-selected={activeTab === key} aria-controls={`closing-panel-${key}`}
            tabIndex={activeTab === key ? 0 : -1}
            ref={element => { tabButtons.current[key] = element; }}
            onClick={() => setTab(key)}>
            {workspaceTabLabels[key]}
            {badge !== null && <span className={`closing-tag ${badge.tone}`}>{badge.text}</span>}
          </button>;
        })}
      </div>

      <div id="closing-panel-conteo" role="tabpanel" aria-labelledby="closing-tab-conteo"
        className="closing-tabpanel" hidden={activeTab !== 'conteo'}>
        <section className="closing-panel closing-count-panel" aria-labelledby="closing-count-title">
          <header className="closing-panel-head">
            <div>
              <h3 id="closing-count-title">Conteo de baterías</h3>
              <small className="closing-muted">
                {`${closing.branch_name} · ${countOrdered.length} ${countOrdered.length === 1 ? 'variante' : 'variantes'} en la planilla de la sucursal; las que tienen diferencia primero y página de ${countPageSize}.`}
              </small>
            </div>
            <span className={`closing-tag ${countReading.differing === 0 ? 'ok' : 'warn'}`}>
              {countTag}
            </span>
          </header>
          <div className="closing-count-filters">
            <label htmlFor="closing-count-search">Buscar en la planilla
              <input id="closing-count-search" type="search" autoComplete="off"
                placeholder="Marca, modelo o capacidad" value={search}
                onChange={event => { setSearch(event.target.value); setCountPage(1); }} />
            </label>
            <label className="check" htmlFor="closing-count-differences">
              <input id="closing-count-differences" type="checkbox" checked={countDifferencesOnly}
                onChange={event => { setCountDifferencesOnly(event.target.checked); setCountPage(1); }} />
              {' '}Sólo diferencias
            </label>
            <button type="button" className="quiet" id="closing-count-go-difference"
              onClick={goToFirstDifference}>Ir a la primera diferencia</button>
            <label htmlFor="closing-count-brand">Marca
              <select id="closing-count-brand" value={countBrand}
                onChange={event => { setCountBrand(event.target.value); setCountPage(1); }}>
                <option value="">Todas</option>
                {countBrands.map(brand => <option key={brand} value={brand}>{brand}</option>)}
              </select>
            </label>
          </div>
          <div className="closing-legendline">
            <span>Escribí sólo lo que no coincide con el sistema; Enter confirma y pasa a la fila siguiente.</span>
            {countHasDifference && <span className="closing-start-hint">
              <span className="closing-caret" aria-hidden="true">▾</span>
              <span>Empezá acá: escribí la cantidad y Enter pasa a la siguiente</span>
            </span>}
          </div>
          {!searchValid && <p role="alert" className="closing-problem">{closingSearchMessage}</p>}
          {editable && <div className="closing-catalogue-trigger">
            <p className="closing-muted">{closingCatalogueHelp}</p>
            <button type="button" className="closing-catalogue-open" aria-haspopup="dialog"
              disabled={busy} onClick={openCatalogue}>Agregar batería</button>
          </div>}
          {countFiltered.length === 0
            ? <div className="closing-count-empty">
              <p className="closing-muted">{countNarrowed
                ? countDifferencesOnly
                  ? 'No hay baterías con diferencia.'
                  : 'Ninguna batería coincide con el filtro.'
                : 'La planilla no tiene baterías para contar.'}</p>
              {countNarrowed && <button type="button" onClick={clearCountFilters}>Limpiar filtros</button>}
            </div>
            : <div className="closing-table-wrap closing-count-wrap">
              <table className="closing-table closing-count-table">
                <caption className="sr-only">Conteo de baterías de {closing.branch_name}</caption>
                <thead>
                  <tr>
                    <th scope="col">Batería</th>
                    <th scope="col" className="num">Sistema</th>
                    <th scope="col" className="num">Contado (escribí acá)</th>
                    <th scope="col" className="num">Diferencia</th>
                    <th scope="col">Estado</th>
                  </tr>
                </thead>
                <tbody onKeyDown={moveFocus}>{countPageRows.map(line => {
                  const typed = counted[line.variant_id];
                  const difference = draftDifference(line, typed);
                  const changedRow = changedIDs.has(line.variant_id);
                  // A row added by hand is not a row of the cut: the system had none of it, so it
                  // carries no expected quantity and says so at a glance.
                  const outside = closingLineIsOutsideSystem(line);
                  const removal = added.some(entry => entry.variant_id === line.variant_id);
                  const differenceClass = difference === null || difference === 0 ? 'zero'
                    : difference < 0 ? 'neg' : 'pos';
                  const rowState = difference !== null && difference !== 0 ? 'diff' : 'ok';
                  const rowStateText = rowState === 'diff' ? 'Diferencia' : 'Coincide';
                  const rowStateTone = rowState === 'diff' ? 'warn' : 'ok';
                  return <tr key={line.variant_id} data-variant-id={line.variant_id}
                    data-state={rowState}
                    data-outside={outside ? 'true' : undefined}
                    data-changed={changedRow ? 'true' : undefined}
                    className={[changedRow ? 'changed' : '', outside ? 'outside' : '']
                      .filter(name => name !== '').join(' ') || undefined}>
                    <td>
                      {closingIsBatteryLine(line)
                        ? <><strong>{line.brand}</strong>{' '}
                          <small>{line.model} · {line.capacity_ah} Ah · {line.polarity}</small></>
                        : <><strong>{line.name}</strong>{' '}
                          <small>{line.detail}</small></>}
                      {outside && <span className="closing-outside" title={closingOutsideSystemHelp}>
                        {closingOutsideSystemTag}</span>}
                      {changedRow && <span className="closing-changed">{closingChangedTag}</span>}
                      {editable && removal && <button type="button" className="closing-unadd" disabled={busy}
                        aria-label={`Quitar ${closingLineLabel(line)} del borrador`}
                        onClick={() => setAdded(current => closingRemoveLine(current, line.variant_id))}>
                        Quitar
                      </button>}
                    </td>
                    <td className="num">{outside ? '—' : line.expected_quantity}
                      {!outside && (line.held_in_case_quantity ?? 0) > 0
                        && <small className="closing-muted held-in-case">
                          {` · ${line.held_in_case_quantity} en garantía`}
                        </small>}</td>
                    <td className="num">{editable
                      ? <input className={`count${line.variant_id === firstDifferenceID ? ' is-next' : ''}`}
                        inputMode="numeric" placeholder="—"
                        aria-label={`Contado de ${closingLineLabel(line)}`} value={typed ?? ''}
                        ref={element => {
                          if (element) countInputs.current.set(line.variant_id, element);
                          else countInputs.current.delete(line.variant_id);
                        }}
                        onChange={event => setCountedValue(line, event.target.value)} />
                      : <span>{line.counted_quantity ?? '—'}</span>}</td>
                    <td className={`num diff ${differenceClass}`}>{closingQuantityText(difference)}</td>
                    <td><span className={`closing-state ${rowStateTone}`}>{rowStateText}</span></td>
                  </tr>;
                })}</tbody>
              </table>
            </div>}
          <Pager ariaLabel="Paginación del conteo" rowsLabel="Baterías por página"
            id="closing-count-size" unit={{ one: 'batería', many: 'baterías' }}
            ready={true} pageNumber={safeCountPage} pageSize={countPageSize}
            pageSizes={countPageSizes} total={countTotal}
            firstRow={countFirstRow} lastRow={countLastRow} busy={false}
            setPageNumber={setCountPage} setPageSize={setCountPageSize} />
          <p className="closing-help">Escribí sólo las variantes que no coinciden con el sistema: la fila queda marcada como diferencia y al cerrar la existencia queda exactamente igual a lo contado.</p>
        </section>
      </div>

      <div id="closing-panel-caja" role="tabpanel" aria-labelledby="closing-tab-caja"
        className="closing-tabpanel" hidden={activeTab !== 'caja'}>
        <div className="closing-caja-grid">
        <aside className="closing-rail" aria-label="Números de la caja">
          <section className="closing-panel closing-caja-panel" aria-labelledby="closing-caja-title">
            <header className="closing-caja-head">
              <div>
                <h3 className="closing-caja-title" id="closing-caja-title">Caja del período</h3>
                <p className="closing-caja-sub">{`Caja operativa de ${closing.branch_name}`}</p>
              </div>
            </header>
            <div className="closing-caja-body">
              <p className="closing-calc-note">Las líneas con <span className="closing-calc">calculado</span> salen del sistema; los campos con borde los escribís vos.</p>
              <div className="closing-group closing-caja-ledger">
                <dl className="closing-summary">
                  <div><dt>Fondo heredado (apertura)</dt><dd>{closingMoneyText(rail.opening_cents)}</dd></div>
                  <div><dt>Ventas en efectivo</dt><dd>{closingMoneyText(rail.cash_sales_cents)}</dd></div>
                  <div><dt>Gastos del período<span className="closing-count-note">{` (${closing.expenses.length})`}</span></dt>
                    <dd>{rail.cash_expenses_cents === 0n ? closingMoneyText(0n) : `− ${closingMoneyText(rail.cash_expenses_cents)}`}</dd></div>
                  {/* The rest of the drawer's effect, one line per kind the window moved: the expense above is the
                      `gasto` kind alone, so a period that received an aporte or paid a recaudación or the return of
                      a sale states those terms here, each with its own sign. A kind the window never moved prints
                      no line: an acta never states a zero for a movement nobody made (S17). */}
                  {rail.movement_totals.map(line => <div key={line.kind} data-movement-kind={line.kind}>
                    <dt>{closingMovementTotalLabel(line.kind)}</dt>
                    <dd>{closingSignedText(line.effective_cents)}</dd></div>)}
                  <div className="total"><dt>Caja esperada <span className="closing-calc">calculado</span></dt><dd>{closingMoneyText(view.expected_cents)}</dd></div>
                </dl>
                {/* The expenses the total above is made of, each one with the motive it was recorded with
                    and the note beside it: the warehouse reads what it is subtracting, exactly as the
                    branch reads what it is being charged for (S8, S13). */}
                {closing.expenses.length > 0 && <fieldset className="closing-expenses"
                  aria-label="Gastos del período">
                  <h4>Gastos del período</h4>
                  <ul>
                    {closing.expenses.map(expense => <li key={expense.id} data-expense-id={expense.id}>
                      <span className="closing-expense-motive">{closingExpenseMotive(expense)}</span>
                      {closingExpenseNote(expense) !== null &&
                        <small className="closing-expense-note closing-muted">
                          {closingExpenseNote(expense)}</small>}
                      {expense.corrects_id !== null && <span className="closing-expense-ref">
                        {`Corrige el gasto #${expense.corrects_id}`}</span>}
                      {/* The pay-out that carries a receipt opens the photo itself; a row without one shows
                          nothing extra, and the acta publishes the metadata alone (S1, S7). */}
                      {expense.evidence !== null && <a className="closing-expense-evidence"
                        href={closingEvidencePath(expense.id)} target="_blank" rel="noreferrer"
                        aria-label={`Ver el comprobante del gasto #${expense.id}`}
                        title={closingEvidenceText(expense.evidence)}>Ver comprobante</a>}
                      <strong className={`num ${expense.kind === 'gasto' ? 'neg' : 'pos'}`}>
                        {closingSignedText(closingExpenseEffect(expense))}</strong>
                    </li>)}
                  </ul>
                </fieldset>}
                <div className="closing-field">
                  <label htmlFor="closing-counted">Lo que contaste en la caja</label>
                  <div className={`closing-money-input${editable ? '' : ' is-disabled'}`}>
                    <span aria-hidden="true">Bs</span>
                    <input id="closing-counted" inputMode="decimal" placeholder="—"
                      value={draft.counted} disabled={!editable}
                      onChange={event => setDraft(current => ({ ...current, counted: event.target.value }))} />
                  </div>
                </div>
                <div className={`closing-diffbox ${cashDifferenceTone}`}>
                  <div>
                    <small>Diferencia <span className="closing-calc">calculado</span></small>
                    <strong className={cashDifferenceTone} aria-live="polite">
                      {liveDifference === null ? 'Sin contar' : closingSignedText(liveDifference)}
                    </strong>
                  </div>
                  {liveDifference !== null && <span className={`closing-tag ${cashDifferenceTone === 'neg' ? 'short' : cashDifferenceTone === 'pos' ? 'ok' : ''}`}>
                    {cashDifferenceNameText}
                  </span>}
                </div>
              </div>

              <fieldset className="closing-group closing-caja-fund">
                <legend className="closing-group-title">Fondo que queda en la caja</legend>
                <div className="closing-field">
                  <label htmlFor="closing-fund">Monto que dejás en la caja (Bs)</label>
                  <div className={`closing-money-input${editable ? '' : ' is-disabled'}`}>
                    <span aria-hidden="true">Bs</span>
                    <input id="closing-fund" inputMode="decimal" placeholder="—"
                      aria-describedby={`closing-fund-note closing-fund-bound${exceedBlocker !== null ? ' closing-fund-excess' : ''}`}
                      value={draft.fund} disabled={!editable}
                      onChange={event => setDraft(current => ({ ...current, fund: event.target.value }))} />
                  </div>
                  <p className="closing-caja-help" id="closing-fund-note">Ese monto abre la caja del período siguiente.</p>
                  <p className="closing-caja-help" id="closing-fund-bound">{liveBoundText}</p>
                </div>
                {/* Beside the fund and not in a panel of its own: the contribution is the money the
                    warehouse puts into the till for this settlement, and it lifts the fund bound. */}
                <div className="closing-field">
                  <label htmlFor="closing-contribution">Aporte del Almacén (Bs)</label>
                  <div className={`closing-money-input${editable ? '' : ' is-disabled'}`}>
                    <span aria-hidden="true">Bs</span>
                    <input id="closing-contribution" inputMode="decimal" placeholder="—"
                      aria-describedby="closing-contribution-note"
                      value={draft.contribution} disabled={!editable}
                      onChange={event => setDraft(current => ({ ...current, contribution: event.target.value }))} />
                  </div>
                  <p className="closing-caja-help" id="closing-contribution-note">Plata que ponés en la caja para esta rendición; suma a la caja y no es venta ni comisión.</p>
                </div>
                {exceedBlocker !== null && <p className="closing-notice-warn" id="closing-fund-excess" role="alert">{exceedBlocker.message}</p>}
                <dl className="closing-summary closing-caja-breakdown">
                  <div><dt>Caja contada</dt>
                    <dd>{view.counted_cents === null ? 'Sin contar' : closingMoneyText(view.counted_cents)}</dd></div>
                  {view.contribution_cents !== null && view.contribution_cents !== 0n && <div>
                    <dt>Aporte del Almacén</dt><dd>{closingMoneyText(view.contribution_cents)}</dd></div>}
                  <div><dt>Fondo que queda en la caja</dt>
                    <dd>{view.fund_cents === null ? 'Sin contar' : `− ${closingMoneyText(view.fund_cents)}`}</dd></div>
                  <div className="total"><dt>Te llevás al Almacén <span className="closing-calc">calculado</span></dt>
                    <dd>{liveTaken === null ? 'Sin contar' : closingMoneyText(liveTaken)}</dd></div>
                </dl>
              </fieldset>

              <div className="closing-group">
                <div className="closing-field">
                  <label htmlFor="closing-observation">Observación del cierre</label>
                  <textarea id="closing-observation" rows={3} value={draft.observation} disabled={!editable}
                    onChange={event => setDraft(current => ({ ...current, observation: event.target.value }))} />
                </div>
              </div>

              <div className="closing-group">
                <h4>Comisión del período{rail.rate_percent !== null
                  && <span className="closing-head-rate">{` · ${closingRateText(rail.rate_percent)}`}</span>}<span className="closing-calc">calculado</span></h4>
                <dl className="closing-summary">
                  <div><dt>Ventas del período</dt><dd>{closingMoneyText(rail.sales_total_cents)}</dd></div>
                  <div><dt>Baterías del período (base)</dt><dd>{rail.commission_base_cents === null
                    ? 'Sin base registrada' : closingMoneyText(rail.commission_base_cents)}</dd></div>
                  <div><dt>Porcentaje congelado</dt><dd>{closingRateText(rail.rate_percent)}</dd></div>
                  <div className="total"><dt>Comisión</dt><dd>{closingMoneyText(rail.commission_cents)}</dd></div>
                </dl>
                <small className="closing-muted">Sólo las baterías pagan comisión: los demás productos del catálogo no. No depende de cómo se cobró, también lo cobrado por cheque, y se informa aparte: no se descuenta de la caja.</small>
              </div>

              <div className="closing-group">
                <h4>Electrónico fuera de caja <span className="closing-calc">calculado</span></h4>
                <dl className="closing-summary">
                  <div><dt>Tarjeta</dt><dd>{closingMoneyText(rail.card_cents)}</dd></div>
                  <div><dt>Transferencia</dt><dd>{closingMoneyText(rail.transfer_cents)}</dd></div>
                  <div><dt>Cheque</dt><dd>{closingMoneyText(rail.cheque_cents)}</dd></div>
                </dl>
                <small className="closing-muted">Ese dinero no está en la caja física: se informa, no se suma a ninguna igualdad de caja y sí cuenta para la comisión.</small>
              </div>
            </div>
          </section>
        </aside>
          <aside className="closing-rail" aria-label="Números del fondo de compras">
            <section className="closing-panel closing-caja-panel" aria-labelledby="closing-fondo-title">
              {/* The purchase fund is the branch's second envelope: counted apart from the drawer, fed
                  by no sale and inside no cash identity (S1, S12). Its count and the amount the
                  warehouse leaves are drafted here and travel in the same cash draft (S5, S6). */}
              <header className="closing-caja-head">
                <div>
                  <h3 className="closing-caja-title" id="closing-fondo-title">Fondo de compras</h3>
                  <p className="closing-caja-sub">Segundo sobre de la sucursal</p>
                </div>
              </header>
              {fund !== null && fundView !== null
                ? <div className="closing-caja-body">
                  <p className="closing-calc-note">El <b>Fondo esperado</b> lo calcula el sistema; lo contado y lo que dejás los escribís vos.</p>
                  <div className="closing-group">
                    <dl className="closing-summary">
                      <div><dt>Saldo heredado</dt><dd>{closingMoneyText(fund.opening_cents)}</dd></div>
                      <div><dt>Compras del período</dt>
                        <dd>{closingSignedText(-fund.purchases_cash_cents)}</dd></div>
                      <div className="total"><dt>Fondo esperado <span className="closing-calc">calculado</span></dt>
                        <dd>{closingMoneyText(fundView.expected_cents)}</dd></div>
                    </dl>
                    <div className="closing-field">
                      <label htmlFor="closing-purchase-counted">Lo que contaste en el fondo</label>
                      <div className={`closing-money-input${editable ? '' : ' is-disabled'}`}>
                        <span aria-hidden="true">Bs</span>
                        <input id="closing-purchase-counted" inputMode="decimal" placeholder="—"
                          value={envelope.counted} disabled={!editable}
                          onChange={event => setEnvelope(current => ({ ...current, counted: event.target.value }))} />
                      </div>
                      <div className="closing-difference">
                        <small>Diferencia <span className="closing-calc">calculado</span></small>
                        <strong className={fundView.difference_cents === null
                          || fundView.difference_cents === 0n ? 'zero'
                          : fundView.difference_cents < 0n ? 'neg' : 'pos'} aria-live="polite">
                          <span>{fundView.difference_cents === null ? 'Sin contar'
                            : closingSignedText(fundView.difference_cents)}</span>
                          {fundView.difference_cents !== null
                            && <span className="closing-difference-name">
                              {closingDifferenceName(fundView.difference_cents)}</span>}
                        </strong>
                      </div>
                      {fundView.problem !== '' && <small className="closing-muted">{fundView.problem}</small>}
                    </div>
                    <div className="closing-field">
                      <label htmlFor="closing-purchase-cash">Lo que dejás en el fondo</label>
                      <div className={`closing-money-input${editable ? '' : ' is-disabled'}`}>
                        <span aria-hidden="true">Bs</span>
                        <input id="closing-purchase-cash" inputMode="decimal" placeholder="—"
                          value={envelope.cash} disabled={!editable}
                          onChange={event => setEnvelope(current => ({ ...current, cash: event.target.value }))} />
                      </div>
                      <p className="closing-caja-help">{closingEnvelopeNewHelp}</p>
                    </div>
                    <p className="closing-caja-help">{closingEnvelopeApartHelp}</p>
                  </div>
                </div>
                : <div className="closing-caja-body">
                  <p className="closing-muted">Esta rendición no publica el sobre del fondo de compras.</p>
                </div>}
            </section>
          </aside>
        </div>
      </div>

      {/* The materials of the period against what the shelf holds (S7, S8, S9): the third account
          lives in its own panel now, beside the fund that bought it but never inside it. Two real
          tables answer to the model's own kinds: used batteries by the unit and scrap by the kg
          with three decimals; the counted cell is what the warehouse writes here (S9). */}
      <div id="closing-panel-materiales" role="tabpanel" aria-labelledby="closing-tab-materiales"
        className="closing-tabpanel" hidden={activeTab !== 'materiales'}>
          <section className="closing-panel closing-materials-panel" aria-labelledby="closing-materials-title">
            <header className="closing-panel-head closing-materials-head">
              <div>
                <h3 id="closing-materials-title">{`Materiales rendidos · ${closing.branch_name}`}</h3>
                <small className="closing-muted">
                  Las compradas vienen de la rendición de la sucursal; acá sólo se escriben las cantidades contadas.
                </small>
              </div>
              <span className={`closing-tag ${materialReading.differing === 0 ? 'ok' : 'warn'}`}>
                {materialReading.empty ? 'Sin materiales'
                  : materialReading.differing === 0 ? 'Sin diferencia'
                    : `${materialReading.differing} ${materialReading.differing === 1
                      ? 'diferencia' : 'diferencias'}`}
              </span>
            </header>
            {materialReading.empty
              ? <p className="closing-help">{closingMaterialEmptySheet}</p>
              : <>
                <div className="closing-materials-help">
                  <p className="closing-help">
                    La chatarra se pesa acá; lo comprado sale del fondo de compras, no de la caja del período. La sucursal rinde lo comprado y el almacén escribe acá las cantidades contadas.
                  </p>
                  <button type="button" className="quiet"
                    onClick={() => setTab('caja')}>Ver Caja y fondo</button>
                </div>
                <div className="closing-materials-toolbar">
                  <label htmlFor="closing-material-search">Buscar variante o material
                    <input id="closing-material-search" type="search" autoComplete="off"
                      placeholder="TOYO, 75 Ah, plomo, ácido" value={materialSearch}
                      onChange={event => {
                        setMaterialSearch(event.target.value);
                        setMaterialUsedPage(1); setMaterialScrapPage(1);
                      }} />
                  </label>
                  <small><kbd>Tab</kbd> avanza · <kbd>Enter</kbd> confirma · <kbd>↑</kbd><kbd>↓</kbd> mueven</small>
                </div>
                {!materialSearchValid
                  && <p role="alert" className="closing-problem">{closingSearchMessage}</p>}
                {materialReading.groups.map(group => {
                  const scrap = group.kind === 'scrap';
                  const title = scrap ? 'Chatarra rendida' : 'Baterías usadas rendidas';
                  const titleID = scrap ? 'closing-material-scrap-title' : 'closing-material-used-title';
                  const ordered = materialPendingFirst(group.lines);
                  const visible = materialSearchValid
                    ? filterMaterialRows(ordered, materialSearch) : ordered;
                  const page = scrap ? materialScrapPage : materialUsedPage;
                  const pageSize = scrap ? materialScrapPageSize : materialUsedPageSize;
                  const setPage = scrap ? setMaterialScrapPage : setMaterialUsedPage;
                  const setPageSize = scrap ? setMaterialScrapPageSize : setMaterialUsedPageSize;
                  const pages = Math.max(1, Math.ceil(visible.length / pageSize));
                  const safePage = Math.min(Math.max(1, page), pages);
                  const firstRow = visible.length === 0 ? 0 : (safePage - 1) * pageSize + 1;
                  const lastRow = visible.length === 0 ? 0
                    : Math.min(safePage * pageSize, visible.length);
                  const pageRows = visible.slice((safePage - 1) * pageSize,
                    safePage * pageSize);
                  const totals = materialTotals(visible);
                  const totalsClass = totals.difference_milli === 0n ? 'zero'
                    : totals.difference_milli < 0n ? 'neg' : 'pos';
                  const totalsState = !totals.complete ? { tone: 'pending', text: 'Sin contar' }
                    : totals.difference_milli === 0n ? { tone: 'ok', text: 'Contada' }
                      : { tone: 'warn', text: 'Diferencia' };
                  return <section className="closing-materials-group" key={group.kind}
                    aria-labelledby={titleID}>
                    <header className="closing-materials-group-head">
                      <div>
                        <h4 id={titleID}>{title}</h4>
                        <p>{scrap
                          ? 'Kilogramos con tres decimales por material que la sucursal rindió en el período.'
                          : 'Unidades por modelo que la sucursal rindió en el período.'}</p>
                      </div>
                      <span className="closing-tag">{`${group.lines.length} ${scrap
                        ? group.lines.length === 1 ? 'material' : 'materiales'
                        : group.lines.length === 1 ? 'variante' : 'variantes'}`}</span>
                    </header>
                    <div className="closing-materials closing-table-wrap closing-materials-wrap">
                      <table className="closing-table closing-materials-table">
                        <caption className="sr-only">{title}</caption>
                        <thead>
                          <tr>
                            <th scope="col">{scrap ? 'Material' : 'Variante'}</th>
                            <th scope="col" className="num">{scrap ? 'Compradas (kg)' : 'Compradas'}</th>
                            <th scope="col" className="num">Contadas (escribí acá)</th>
                            <th scope="col" className="num">Diferencia</th>
                            <th scope="col">Estado</th>
                          </tr>
                        </thead>
                        <tbody onKeyDown={moveFocus}>{pageRows.length === 0
                          ? <tr><td colSpan={5} className="closing-muted">
                            Ninguna fila coincide con la búsqueda.
                          </td></tr>
                          : pageRows.map(row => {
                            const differenceClass = row.difference_milli === null || row.difference_milli === 0n
                              ? 'zero' : row.difference_milli < 0n ? 'neg' : 'pos';
                            const rowState = row.counted_milli === null ? 'pending'
                              : row.difference_milli !== null && row.difference_milli !== 0n ? 'diff' : 'ok';
                            const rowStateText = rowState === 'pending' ? 'Sin contar'
                              : rowState === 'diff' ? 'Diferencia' : 'Contada';
                            const rowStateTone = rowState === 'pending' ? 'pending'
                              : rowState === 'diff' ? 'warn' : 'ok';
                            return <tr key={row.key} data-material-key={row.key}
                              data-state={rowState}>
                              <td>{row.label}</td>
                              <td className="num">
                                {closingMaterialQuantityLabel(row.unit, row.line.expected_quantity)}</td>
                              <td className="num"><input className="count"
                                inputMode={row.unit === 'kg' ? 'decimal' : 'numeric'} placeholder="—"
                                aria-label={scrap
                                  ? `Contadas kg de ${row.label}` : `Contadas de ${row.label}`}
                                value={materials[row.key] ?? ''} disabled={!editable}
                                onChange={event => setMaterialValue(row, event.target.value)} /></td>
                              <td className={`num diff ${differenceClass}`}>
                                {closingMaterialSignedText(row.unit, row.difference_milli ?? 0n)}</td>
                              <td><span className={`closing-state ${rowStateTone}`}>{rowStateText}</span></td>
                            </tr>;
                          })}</tbody>
                        {visible.length > 0 && <tfoot>
                          <tr>
                            <td>Total</td>
                            <td className="num">{closingMaterialQuantityLabel(group.unit,
                              closingMaterialWireText(group.unit, totals.expected_milli))}</td>
                            <td className="num">{totals.counted_milli === null ? 'Sin contar'
                              : closingMaterialQuantityLabel(group.unit,
                                closingMaterialWireText(group.unit, totals.counted_milli))}</td>
                            <td className={`num ${totalsClass}`}>{totals.complete
                              ? closingMaterialSignedText(group.unit, totals.difference_milli) : '—'}</td>
                            <td><span className={`closing-state ${totalsState.tone}`}>
                              {totalsState.text}</span></td>
                          </tr>
                        </tfoot>}
                      </table>
                    </div>
                    <Pager ariaLabel={scrap
                      ? 'Paginación de chatarra rendida' : 'Paginación de baterías usadas rendidas'}
                      rowsLabel={scrap ? 'Materiales por página' : 'Baterías usadas por página'}
                      id={scrap ? 'closing-material-scrap-size' : 'closing-material-used-size'}
                      unit={scrap ? { one: 'material', many: 'materiales' }
                        : { one: 'batería usada', many: 'baterías usadas' }}
                      ready={true} pageNumber={safePage} pageSize={pageSize}
                      pageSizes={materialPageSizes} total={visible.length}
                      firstRow={firstRow} lastRow={lastRow} busy={false}
                      setPageNumber={setPage} setPageSize={setPageSize} />
                  </section>;
                })}
                {/* The baseline the sheet is read against sits under the regions, not above them:
                    the same block and the same words, below every table it explains (S7, S9). */}
                <p className="closing-help">{closingMaterialShelfHelp}</p>
                <p className="closing-help">{materialReading.delivery} {closingMaterialDeliveryHelp}</p>
              </>}
          </section>
      </div>

      {/* The corrections of a closed settlement: their own tab, so the two sheets keep the room
          they need while the warehouse counts. The panel is exactly the one that used to sit below
          them, and the tab that carries it says so while a correction waits (S16). */}
      {closing.status === 'closed' && <div id="closing-panel-correcciones" role="tabpanel"
        aria-labelledby="closing-tab-correcciones" className="closing-tabpanel"
        hidden={activeTab !== 'correcciones'}>
        <section className="closing-panel closing-corrections"
          aria-labelledby="closing-corrections-title">
        <header className="closing-panel-head">
          <div className="closing-corrections-head">
            <h3 id="closing-corrections-title">Correcciones de la rendición</h3>
            <p className="closing-corrections-copy">Una corrección queda pendiente hasta que la sucursal la acepta o la rechaza con motivo.</p>
            <small className="closing-muted">Un cierre no se reabre: se corrige con aprobación de la sucursal.</small>
          </div>
          {pendingCorrection !== null
            ? <span className="closing-tag warn">{closingCorrectionStatusLabels.proposed}</span>
            : acceptedCorrections.length > 0
              ? <span className="closing-tag ok">
                {acceptedCorrections.length} {acceptedCorrections.length === 1 ? 'aceptada' : 'aceptadas'}
              </span>
              : <span className="closing-tag">Sin correcciones</span>}
          {pendingCorrection === null && correction !== null
            && <button type="button" className="closing-correction-trigger" aria-haspopup="dialog"
              disabled={busy}
              onClick={() => { setProblem(''); setCorrectionOpen(true); }}>
              Proponer corrección
            </button>}
        </header>

        {acceptedCorrections.length === 0 && pendingCorrection === null
          && <p className="closing-help">El cierre no tiene correcciones: los números de arriba son los que
            la sucursal firmó y ninguno está corregido.</p>}

        {(correctedAmounts.length > 0 || correctedCounts.length > 0
          || correctedMaterials.length > 0) && <div className="closing-table-wrap">
          <table className="closing-table closing-corrected">
            <caption className="sr-only">Números corregidos del cierre</caption>
            <thead>
              <tr>
                <th scope="col">Concepto</th>
                <th scope="col" className="num">Firmado</th>
                <th scope="col" className="num">Corregido</th>
                <th scope="col" className="num">Diferencia</th>
              </tr>
            </thead>
            <tbody>
              {correctedAmounts.map(amount => <tr key={amount.kind} className="closing-correction-value"
                data-kind={amount.kind}>
                <td>{amount.label}</td>
                <td className="num">{closingMoneyText(amount.signed_cents)}</td>
                <td className="num corrected">{closingMoneyText(amount.corrected_cents)}
                  <span className="closing-pending">Corregido</span></td>
                <td className={`num ${amount.delta_cents < 0n ? 'neg' : 'pos'}`}>
                  {closingCorrectionDeltaText(amount.delta_cents)}</td>
              </tr>)}
              {correctedCounts.map(count => <tr key={`variant-${count.variant_id}`}
                className="closing-correction-value" data-variant-id={count.variant_id}>
                <td>{count.label}</td>
                <td className="num">{count.signed_quantity}</td>
                <td className="num corrected">{count.corrected_quantity}
                  <span className="closing-pending">Corregido</span></td>
                <td className={`num ${count.delta < 0 ? 'neg' : 'pos'}`}>
                  {closingCorrectionQuantityDeltaText(count.delta)}</td>
              </tr>)}
              {/* The corrected lines of the material sheet: the count the acta signed and the one
                  the accepted correction left, each in the unit of its own line (S1, S3). */}
              {correctedMaterials.map(entry => <tr key={`material-${entry.key}`}
                className="closing-correction-value" data-material-key={entry.key}>
                <td>{entry.label}</td>
                <td className="num">{materialQuantityText(entry.unit, entry.signed_milli)}</td>
                <td className="num corrected">{materialQuantityText(entry.unit, entry.corrected_milli)}
                  <span className="closing-pending">Corregido</span></td>
                <td className={`num ${entry.delta_milli < 0n ? 'neg' : 'pos'}`}>
                  {closingMaterialDifferenceText(entry.unit, entry.delta_milli)}</td>
              </tr>)}
            </tbody>
          </table>
        </div>}

        {(pendingCorrection !== null || acceptedCorrections.length > 0)
          && <ol className="closing-corrections-list" aria-label="Correcciones registradas">
          {pendingCorrection !== null && preview !== null && <li
            className="closing-correction-item closing-correction-pending"
            data-correction-status="proposed">
            <div className="closing-round-head">
              <strong>Corrección #{pendingCorrection.id}</strong>
              <span className="closing-tag warn">{closingPendingCorrectionMarker}</span>
            </div>
            <span className="closing-correction-state">Todavía no aplicada</span>
            <p className="closing-round-motive">{pendingCorrection.reason}</p>
            <small>Propuesta por {closingAccountLabel(pendingCorrection.proposed_by_account_id)} el
              {' '}{closingMomentText(pendingCorrection.proposed_at)}</small>
            <div className="closing-table-wrap">
              <table className="closing-table closing-correction-preview">
                <caption className="sr-only">Qué cambiaría la corrección pendiente</caption>
                <thead>
                  <tr>
                    <th scope="col">Concepto</th>
                    <th scope="col" className="num">Ahora</th>
                    <th scope="col" className="num">Quedaría</th>
                    <th scope="col" className="num">Diferencia</th>
                  </tr>
                </thead>
                <tbody>
                  <CorrectionPreviewRows amounts={preview.amounts} counts={preview.counts}
                    materials={preview.materials} />
                </tbody>
              </table>
            </div>
            <p className="closing-help">Nada de esto está aplicado: se aplica sólo si la sucursal acepta.
              Mientras espera su decisión no se puede proponer otra corrección.</p>
          </li>}
          {acceptedCorrections.map(entry => <li key={entry.id}
            className="closing-correction-item closing-correction-accepted"
            data-correction-status="accepted">
            <div className="closing-round-head">
              <strong>Corrección #{entry.id}</strong>
              <span className="closing-tag ok">{closingCorrectionStatusLabels.accepted}</span>
            </div>
            <p className="closing-round-motive">{entry.reason}</p>
            <small>Propuesta por {closingAccountLabel(entry.proposed_by_account_id)} el {closingMomentText(entry.proposed_at)}</small>
            {entry.decided_by_account_id !== null && entry.decided_at !== null
              && <small>Aceptada por {closingAccountLabel(entry.decided_by_account_id)} el {closingMomentText(entry.decided_at)}</small>}
          </li>)}
        </ol>}


        </section>
      </div>}

        </div>

      {closing !== null && closing.status === 'closed' && correction !== null
        && <Drawer open={correctionOpen}
          onClose={() => { if (busy) return; setProblem(''); setCorrectionOpen(false); }}
          title="Proponer una corrección"
          subtitle={`${closing.branch_name} · Rendición #${closing.id} · ${closingStatusLabels[closing.status]}`}
          wide busy={busy} initialFocusSelector="#closing-correction-reason"
          panelId="closing-correction-drawer" className="closing-correction-drawer"
          footer={<div className="closing-correction-foot">
            <p className="closing-reasonline" id="closing-correction-issue">
              {correctionIssue.problem === ''
                ? 'El motivo está escrito: la corrección se puede enviar a la sucursal.'
                : correctionIssue.problem}
            </p>
            {problem !== '' && <p role="alert"
              className="closing-problem closing-correction-problem">{problem}</p>}
            <div className="closing-correction-actions">
              <button type="button" disabled={busy}
                onClick={() => {
                  if (busy) return;
                  setProblem(''); setCorrectionOpen(false);
                }}>Cancelar</button>
              <button type="button" className="primary"
                disabled={busy || correctionIssue.body === null}
                aria-describedby="closing-correction-issue" onClick={() => void proposeCorrection()}>
                Enviar corrección a la sucursal
              </button>
            </div>
          </div>}>
          <div className="closing-correction-form">
            <h3 className="closing-correction-section-title">Formulario de corrección</h3>
            <div className="closing-correction-grid">
              <div className="closing-field closing-correction-reason-field">
                <label htmlFor="closing-correction-reason">Motivo de la corrección</label>
                <textarea id="closing-correction-reason" rows={3} required value={correction.reason}
                  aria-invalid={correctionIssue.problem === closingCorrectionReasonMessage}
                  onChange={event => setCorrection(current => current === null ? current
                    : { ...current, reason: event.target.value })} />
              </div>
              <div className="closing-field">
                <label htmlFor="closing-correction-cash">Caja contada corregida (Bs)</label>
                <input id="closing-correction-cash" inputMode="decimal" value={correction.counted_cash}
                  onChange={event => setCorrection(current => current === null ? current
                    : { ...current, counted_cash: event.target.value })} />
              </div>
              <div className="closing-field">
                <label htmlFor="closing-correction-commission">Comisión corregida (Bs)</label>
                <input id="closing-correction-commission" inputMode="decimal" value={correction.commission}
                  onChange={event => setCorrection(current => current === null ? current
                    : { ...current, commission: event.target.value })} />
              </div>
              <div className="closing-field">
                <label htmlFor="closing-correction-fund">Fondo que queda corregido (Bs)</label>
                <input id="closing-correction-fund" inputMode="decimal" value={correction.fund}
                  onChange={event => setCorrection(current => current === null ? current
                    : { ...current, fund: event.target.value })} />
              </div>
            </div>
            <div className="closing-table-wrap">
              <table className="closing-table">
                <caption className="sr-only">Conteo corregido de {closing.branch_name}</caption>
                <thead>
                  <tr>
                    <th scope="col">Artículo</th>
                    <th scope="col" className="num">Sistema</th>
                    <th scope="col" className="num">Firmado</th>
                    <th scope="col" className="num">Corregido</th>
                  </tr>
                </thead>
                <tbody>{closing.count_lines.map(line => <tr key={line.variant_id}>
                  <td>{closingLineLabel(line)}</td>
                  <td className="num">{line.expected_quantity}</td>
                  <td className="num">{line.counted_quantity ?? '—'}</td>
                  <td className="num">
                    <input className="count" inputMode="numeric"
                      aria-label={`Contado corregido de ${closingLineLabel(line)}`}
                      value={correction.counted[line.variant_id] ?? ''}
                      onChange={event => {
                        const value = event.target.value;
                        if (!/^\d{0,7}$/.test(value)) return;
                        setCorrection(current => current === null ? current
                          : { ...current, counted: { ...current.counted, [line.variant_id]: value } });
                      }} />
                  </td>
                </tr>)}</tbody>
              </table>
            </div>
            {/* The fifth book the closure signs: the material sheet is corrected from this same panel,
                with one absolute count per line -- what the count should have been -- exactly like the
                stock sheet above it. The signed acta is never rewritten: the correction is a delta the
                branch approves or rejects (S1, S2, S6). */}
            {closingMaterialLines(closing).length > 0 && <section className="closing-materials-correction"
              aria-labelledby="closing-correction-materials-title">
              <h3 id="closing-correction-materials-title">Corrección de la planilla de materiales</h3>
              <p className="closing-help">Cada línea arranca con lo que la planilla contó: escribí lo que
                debió contar. La cantidad es absoluta, como el conteo de stock, y la sucursal la aprueba
                o la rechaza sin que el acta firmada se reescriba.</p>
              <div className="closing-material-fields">
                {closingMaterialLines(closing).map(line => {
                  const key = closingMaterialKey(line);
                  const field = `closing-correction-material-${key.replace(':', '-')}`;
                  return <div className="closing-field" key={key} data-material-key={key}>
                    <label htmlFor={field}>{closingMaterialLabel(line)}</label>
                    <input id={field} inputMode={line.unit === 'kg' ? 'decimal' : 'numeric'}
                      value={correction.materials[key] ?? ''}
                      onChange={event => {
                        const value = event.target.value;
                        if (!typedMaterialCell(line.unit, value)) return;
                        setCorrection(current => current === null ? current
                          : { ...current, materials: { ...current.materials, [key]: value } });
                      }} />
                  </div>;
                })}
              </div>
            </section>}
            <h3 className="closing-correction-section-title">Revisión antes de enviar</h3>
            {draftPreview !== null && <div className="closing-table-wrap">
              <table className="closing-table closing-correction-preview closing-correction-draft-preview">
                <caption>Qué cambiaría en la rendición #{closing.id} al proponer la corrección</caption>
                <thead>
                  <tr>
                    <th scope="col">Concepto</th>
                    <th scope="col" className="num">Ahora</th>
                    <th scope="col" className="num">Quedaría</th>
                    <th scope="col" className="num">Diferencia</th>
                  </tr>
                </thead>
                <tbody>
                  <CorrectionPreviewRows amounts={draftPreview.amounts} counts={draftPreview.counts}
                    materials={draftPreview.materials} />
                </tbody>
              </table>
            </div>}
            <p className="closing-correction-note">La sucursal recibe el motivo junto con los valores
              actuales y corregidos, y decide si acepta o rechaza la corrección. Mientras espera su
              decisión no se puede proponer otra.</p>
          </div>
        </Drawer>}

      {/* T9 · S10: the catalogue the count sheet completes itself from lives in a lateral drawer,
          searched and paged on the server with its total always visible; Enter adds the first
          addable match and a click adds any other, keeping the drawer open. */}
      {closing !== null && editable && <Drawer open={catalogueOpen}
        onClose={closeCatalogue}
        title="Agregar batería"
        subtitle={`${closing.branch_name} · catálogo de la sucursal`}
        busy={busy} initialFocusSelector="#closing-catalogue-search"
        panelId="closing-catalogue-drawer" className="closing-catalogue-drawer"
        closeLabel="Cerrar el panel"
        footer={<>
          <span className="closing-catalogue-foot-hint">
            {`Se agrega a la planilla de ${closing.branch_name} como fila fuera del sistema.`}
          </span>
          <button type="button" className="primary" disabled={busy}
            onClick={closeCatalogue}>Cerrar</button>
        </>}>
        <div className="closing-catalogue-field">
          <label htmlFor="closing-catalogue-search">Buscar batería o producto</label>
          <input id="closing-catalogue-search" type="search" autoComplete="off"
            placeholder="Marca, modelo o capacidad" value={catalogueSearch}
            onChange={event => {
              setCatalogueSearch(event.target.value);
              setCataloguePage(1);
              setCatalogueStatus('');
            }}
            onKeyDown={event => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (busy || catalogue.phase !== 'ready') return;
              const first = options.find(option => option.state === 'addable');
              if (first !== undefined) addFromCatalogue(first.variant);
              else setCatalogueStatus(
                'Ninguna coincidencia disponible para agregar; probá con otra marca o capacidad.');
            }} />
        </div>
        <p className="closing-catalogue-hint">Se busca en todo el catálogo de la sucursal, no sólo en la página visible. <b>Enter</b> agrega la primera coincidencia disponible.</p>
        {catalogue.phase === 'ready' && catalogue.page !== null
          && <p className="closing-catalogue-resultline">{catalogueTotal === 0
            ? `Sin coincidencias para «${catalogueSearch.trim()}».`
            : `Mostrando ${catalogueFirstRow}–${catalogueLastRow} coincidencias de ${catalogueTotal} en el catálogo · ${addableCount} disponibles para agregar`}</p>}
        {catalogue.phase === 'loading' && <p role="status" className="closing-muted">
          Consultando el catálogo de la sucursal…</p>}
        {catalogue.phase === 'error'
          && <div role="alert" className="closing-problem closing-catalogue-problem">
            {catalogue.problem}
            <button type="button" disabled={busy}
              onClick={() => setCatalogueRefresh(value => value + 1)}>Reintentar</button>
          </div>}
        {catalogue.phase === 'ready' && catalogue.page !== null && catalogueTotal === 0
          && <p className="closing-muted">{closingCatalogueEmpty}</p>}
        {catalogue.phase === 'ready' && options.length > 0
          && <ul className="closing-catalogue-list" aria-label="Variantes del catálogo para agregar">
            {options.map(option => {
              const label = catalogueOptionLabel(option.variant);
              return <li key={option.variant.variant_id} data-variant-id={option.variant.variant_id}
                data-state={option.state}>
                <span>{label}</span>
                {option.state === 'addable' && <button type="button" disabled={busy}
                  aria-label={`Agregar ${label}`}
                  onClick={() => addFromCatalogue(option.variant)}>Agregar</button>}
                {option.state === 'listed' && <span className="closing-tag">
                  {closingCatalogueListedTag}</span>}
                {option.state === 'held' && <span className="closing-tag warn">
                  {closingCatalogueHeldTag}</span>}
              </li>;
            })}
          </ul>}
        {problem !== '' && <p role="alert" className="closing-problem closing-catalogue-problem">
          {problem}</p>}
        <p className="closing-catalogue-status" role="status" aria-live="polite">
          {catalogueStatus === '' ? 'Sin agregadas en esta sesión.' : catalogueStatus}
        </p>
        <Pager ariaLabel="Paginación del catálogo de la sucursal" rowsLabel="Resultados por página"
          id="closing-catalogue-size" unit={{ one: 'resultado', many: 'resultados' }}
          ready={catalogue.phase === 'ready'} pageNumber={safeCataloguePage}
          pageSize={cataloguePageSize} pageSizes={closingCataloguePageSizes} total={catalogueTotal}
          firstRow={catalogueFirstRow} lastRow={catalogueLastRow}
          busy={busy || catalogue.phase === 'loading'}
          setPageNumber={setCataloguePage} setPageSize={setCataloguePageSize} />
        <p className="closing-catalogue-hint">La lista del catálogo se carga por páginas; la última página queda con el remanente exacto y nunca esconde resultados.</p>
      </Drawer>}

      {/* T10 · S10(c): the proposal is confirmed in the shared modal with the honest summary of
          what the branch will receive; the refusal of the server stays inside it. */}
      <ConfirmModal open={proposeOpen} onClose={closePropose} busy={busy}
        title="Proponer rendición"
        actions={<>
          <button type="button" disabled={busy} onClick={closePropose}>Cancelar</button>
          <button type="button" className="primary" disabled={busy}
            onClick={() => void propose()}>Proponer rendición</button>
        </>}>
        <div className="closing-confirm-summary">
          <section className="closing-confirm-group">
            <h3>Rendición</h3>
            <dl className="closing-confirm-list">
              <div><dt>Sucursal</dt><dd>{closing.branch_name}</dd></div>
              <div><dt>Período</dt><dd>{period === null ? 'Sin período'
                : closingPeriodLabel(period)}</dd></div>
            </dl>
          </section>
          <section className="closing-confirm-group">
            <h3>Caja declarada</h3>
            <dl className="closing-confirm-list">
              <div><dt>Contada</dt><dd>{view.counted_cents === null ? 'Sin contar'
                : closingMoneyText(view.counted_cents)}</dd></div>
              <div><dt>Diferencia</dt><dd>{liveDifference === null ? 'Sin contar'
                : liveDifference === 0n ? closingDifferenceName(liveDifference)
                : `${cashDifferenceNameText} · ${closingSignedText(liveDifference)}`}</dd></div>
              <div><dt>Lo que dejás en la caja</dt><dd>{view.fund_cents === null ? 'Sin contar'
                : closingMoneyText(view.fund_cents)}</dd></div>
              <div><dt>Aporte del Almacén</dt><dd>{view.contribution_cents === null ? 'Sin contar'
                : closingMoneyText(view.contribution_cents)}</dd></div>
              <div><dt>Te llevás al Almacén</dt><dd>{liveTaken === null ? 'Sin contar'
                : closingMoneyText(liveTaken)}</dd></div>
            </dl>
          </section>
          <section className="closing-confirm-group">
            <h3>Conteo</h3>
            <dl className="closing-confirm-list">
              <div><dt>Diferencias de conteo</dt>
                <dd>{closingDifferenceCountText(countReading.differing)}</dd></div>
            </dl>
          </section>
          {fund !== null && fundView !== null && fundDifference !== null
            && fundDifference !== 0n && <section className="closing-confirm-group">
            <h3>Fondo de compras</h3>
            <dl className="closing-confirm-list">
              <div><dt>Diferencia del fondo</dt><dd>{fundDifferenceSummary}</dd></div>
              <div><dt>Lo que contaste en el fondo</dt><dd>{fundView.counted_cents === null
                ? 'Sin contar' : closingMoneyText(fundView.counted_cents)}</dd></div>
              <div><dt>Lo que dejás en el fondo</dt><dd>{fundView.new_cents === null
                ? 'Sin contar' : closingMoneyText(fundView.new_cents)}</dd></div>
            </dl>
          </section>}
          {materialReading.differing > 0 && <section className="closing-confirm-group">
            <h3>Materiales</h3>
            <dl className="closing-confirm-list">
              <div><dt>Diferencia de materiales</dt><dd>{materialReading.value}</dd></div>
              <div><dt>Se lleva</dt><dd>{materialReading.delivery}</dd></div>
            </dl>
          </section>}
        </div>
        <p className="closing-confirm-note">Con el borrador guardado, el conteo y la caja no se
          editan desde el Almacén mientras la sucursal decide.</p>
        {problem !== '' && <p role="alert"
          className="closing-problem closing-confirm-problem">{problem}</p>}
      </ConfirmModal>

      {/* T10 · S10(d): a dirty settlement asks before leaving for another row or rendition; the
          clean switch keeps its immediate path. */}
      <ConfirmModal open={pendingSwitch !== null} onClose={keepEditing} busy={busy}
        title="Descartar cambios"
        actions={<>
          <button type="button" disabled={busy} onClick={keepEditing}>Seguir editando</button>
          <button type="button" className="ui-modal-danger" disabled={busy}
            onClick={confirmDiscard}>Descartar cambios</button>
        </>}>
        <p>{`Hay cambios sin guardar en la rendición de ${closing.branch_name}. Si descartás se`}
          {' '}pierden el conteo, la caja, el fondo, los materiales y la corrección que no guardaste;
          {' '}la rendición anterior de la sucursal no cambia.</p>
      </ConfirmModal>

      <section className="closing-bar" aria-label="Acciones de la rendición">
        <div className="closing-bar-state">
          <span className={`closing-tag ${countReading.differing === 0 ? 'ok' : 'warn'}`}>
            {countTag}
          </span>
          {liveDifference !== null && <span className={`closing-tag ${liveDifference < 0n ? 'short' : 'ok'}`}>
            {`Diferencia de caja ${closingSignedText(liveDifference)}`}
          </span>}
          <small id={reasonID}>{closingBlockReason(blockers)}</small>
          {/* The blocker names its own fix: the panel where the warehouse fixes the rate. */}
          {commissionMissing && <a className="closing-block-link" href="#/administracion/sucursales">
            Configurar la comisión de esta sucursal
          </a>}
          {problem !== '' && !correctionOpen && !catalogueOpen && !proposeOpen
            && <small role="alert" className="closing-bar-problem">{problem}</small>}
        </div>
        <div className="closing-bar-action">
          <button type="button" disabled={busy || !editable} onClick={() => void save()}>Guardar borrador</button>
          <button type="button" className="primary" disabled={busy || blocked} aria-describedby={reasonID}
            onClick={openPropose}>Proponer rendición</button>
        </div>
      </section>
      </div>
    </>}
    </section>
  </section>;
}
