import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useDialogFocus } from '../../shared/ui/useDialogFocus';
import { ChatarraAPIError, createChatarraAPI } from './chatarraAPI';
import {
  availableScrapLines, availableUsedLines, buyerContactTooLongMessage, buyerNameRequiredMessage,
  buyerNameTooLongMessage, canonicalCorrectionInput, canonicalSaleInput, chatarraBuyerContactMax,
  chatarraBuyerNameMax, chatarraBuyersDefaultPageSize, chatarraDefaultPageSize, chatarraErrorMessages,
  chatarraPaperFileName, chatarraPaperPath,
  chatarraPageSizes, correctionPreview, draftPreviewAmount, draftPreviewTotal, filterMovementsForTab,
  formatDate, formatKg, formatKgPlain, formatMoney, formatMoneyCents, formatUnits, formatUnitsPlain,
  formatUnitsUnprefixed, hasMorePages, ingresoScrapTotal, ingresoUsedTotal, ingestMovements, kgInputValue,
  motiveRequiredMessage, negativeLineAmount, newChatarraOperationKey, pageMovements, parseWeightInput,
  parsePriceInput, restoreSummary, usedBalanceTotal, validateBuyerDraft, validateCorrectionMotive,
  validateSaleDraft,
  type BalancesPage, type Buyer, type ChatarraErrorCode, type ChatarraMovement, type ChatarraTab,
  type Ingreso, type SaleDocument, type ScrapBalance, type UsedBalance,
  type SaleDraftValidation, type UsedDraft, type ScrapDraft,
} from './chatarraModel';
import './chatarra.css';

interface BalancesState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly page: BalancesPage | null; readonly problem: string;
}
interface AllBalancesState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly scrap: readonly ScrapBalance[]; readonly used: readonly UsedBalance[]; readonly problem: string;
}
interface MovementsState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly movements: readonly ChatarraMovement[]; readonly problem: string;
}
interface BuyersState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly page: import('./chatarraModel').BuyersPage | null; readonly problem: string;
}
interface SaleBuyersState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly buyers: readonly Buyer[]; readonly problem: string;
}
interface BuyerFormState {
  readonly mode: 'new' | 'edit'; readonly id: number | null;
  readonly name: string; readonly contact: string;
}
interface CorrectionState { readonly doc: SaleDocument; readonly motive: string; readonly operationKey: string }
interface ServerProblems { readonly [key: string]: string }

function counted(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function problemOf(failure: unknown, fallback: string): string {
  if (failure instanceof ChatarraAPIError) {
    if (failure.code === 'unauthenticated' || failure.code === 'forbidden'
      || failure.code === 'network' || failure.code === 'aborted') {
      return chatarraErrorMessages[failure.code];
    }
    if (failure.status !== null) return `${fallback} (${failure.status}).`;
    return fallback;
  }
  return fallback;
}
function errorMessageOf(failure: unknown): string {
  if (failure instanceof ChatarraAPIError) return chatarraErrorMessages[failure.code];
  return chatarraErrorMessages.invalid_response;
}
function refusalOf(failure: unknown): ChatarraErrorCode {
  return failure instanceof ChatarraAPIError ? failure.code : 'invalid_response';
}

let fallbackLineKey = 0;
function nextLineKey(prefix: string): string { fallbackLineKey += 1; return `${prefix}-${Date.now()}-${fallbackLineKey}`; }

function Sheet({ open, onClose, title, busy, className, initialFocusSelector, footer, children }: {
  open: boolean; onClose: () => void; title: ReactNode; busy: boolean; className: string;
  initialFocusSelector?: string; footer?: ReactNode; children: ReactNode;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const titleId = useId();
  useDialogFocus(open, panelRef, busy, onClose, initialFocusSelector);
  if (!open) return null;
  return <div className="chat-overline" onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy}
      tabIndex={-1} className={`chat-modal ${className}`}>
      <header className="chat-modal-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="chat-quiet" disabled={busy} onClick={onClose}>Volver</button>
      </header>
      <div className="chat-modal-body">{children}</div>
      {footer !== undefined && footer !== null && <footer className="chat-modal-footer">{footer}</footer>}
    </section>
  </div>;
}

function docTag(kind: ChatarraMovement['kind']): string {
  if (kind === 'ingreso') return 'Ingreso';
  return kind === 'venta' ? 'Venta' : 'Contradoc';
}
function docTagClass(kind: ChatarraMovement['kind']): string {
  if (kind === 'ingreso') return 'chat-tag ok';
  return kind === 'venta' ? 'chat-tag wine' : 'chat-tag short';
}
function documentLabel(entry: ChatarraMovement): string {
  if (entry.kind === 'ingreso') return `#${entry.ingreso.closing_id}`;
  return entry.sale.number;
}
function movementOrigin(entry: ChatarraMovement): string {
  return entry.kind === 'ingreso' ? entry.ingreso.branch_name : entry.sale.buyer_name;
}
function movementValue(entry: ChatarraMovement, tab: ChatarraTab): string {
  if (entry.kind === 'ingreso') {
    return tab === 'scrap' ? ingresoScrapTotal(entry.ingreso) : ingresoUsedTotal(entry.ingreso);
  }
  return formatMoney(entry.sale.total);
}
function movementValueTone(entry: ChatarraMovement): string {
  if (entry.kind === 'ingreso') return 'chat-num pos';
  if (entry.sale.total.startsWith('-')) return 'chat-num neg';
  return 'chat-num';
}

export interface ChatarraProps {
  csrf: string;
  fetcher?: typeof globalThis.fetch;
}

export default function Chatarra({ csrf, fetcher = globalThis.fetch }: ChatarraProps) {
  const api = useMemo(() => createChatarraAPI(fetcher), [fetcher]);
  const [activeTab, setActiveTab] = useState<ChatarraTab>('scrap');
  const [usedSearch, setUsedSearch] = useState('');
  const [usedPage, setUsedPage] = useState(1);
  const [usedPageSize, setUsedPageSize] = useState(chatarraDefaultPageSize);
  const [balancesRevision, setBalancesRevision] = useState(0);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [balancesState, setBalancesState] = useState<BalancesState>({ phase: 'loading', page: null, problem: '' });
  const [allBalancesState, setAllBalancesState] = useState<AllBalancesState>({
    phase: 'loading', scrap: [], used: [], problem: '',
  });
  const [movementsState, setMovementsState] = useState<MovementsState>({
    phase: 'loading', movements: [], problem: '',
  });
  const [movementSearch, setMovementSearch] = useState('');
  const [movementPage, setMovementPage] = useState(1);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const [saleOpen, setSaleOpen] = useState(false);
  const [saleBuyerId, setSaleBuyerId] = useState<number | null>(null);
  const [scrapDrafts, setScrapDrafts] = useState<ScrapDraft[]>([]);
  const [usedDrafts, setUsedDrafts] = useState<UsedDraft[]>([]);
  const [saleOperationKey, setSaleOperationKey] = useState(() => newChatarraOperationKey());
  const [saleStatus, setSaleStatus] = useState('');
  const [saleServerProblems, setSaleServerProblems] = useState<ServerProblems>({});
  const [saleBusy, setSaleBusy] = useState(false);
  const [saleBuyersState, setSaleBuyersState] = useState<SaleBuyersState>({
    phase: 'loading', buyers: [], problem: '',
  });

  const [buyersOpen, setBuyersOpen] = useState(false);
  const [buyerSearch, setBuyerSearch] = useState('');
  const [buyerPage, setBuyerPage] = useState(1);
  const [buyerPageSize, setBuyerPageSize] = useState(chatarraBuyersDefaultPageSize);
  const [buyersRevision, setBuyersRevision] = useState(0);
  const [buyersState, setBuyersState] = useState<BuyersState>({ phase: 'loading', page: null, problem: '' });
  const [buyerForm, setBuyerForm] = useState<BuyerFormState>({ mode: 'new', id: null, name: '', contact: '' });
  const [buyerProblem, setBuyerProblem] = useState('');
  const [buyerNotice, setBuyerNotice] = useState('');
  const [buyersBusy, setBuyersBusy] = useState(false);
  const buyerNameRef = useRef<HTMLInputElement>(null);

  const [correction, setCorrection] = useState<CorrectionState | null>(null);
  const [correctionBusy, setCorrectionBusy] = useState(false);
  const [correctionProblem, setCorrectionProblem] = useState('');

  const lifetime = useRef(new AbortController());
  const mounted = useRef(true);
  const salePending = useRef(false);
  const correctionPending = useRef(false);
  const buyersPending = useRef(false);

  useEffect(() => {
    mounted.current = true;
    const flight = new AbortController();
    lifetime.current = flight;
    return () => { mounted.current = false; flight.abort(); };
  }, []);
  const alive = () => mounted.current && !lifetime.current.signal.aborted;

  const balancesRequest = useMemo(() => ({
    query: { search: usedSearch, page: usedPage, page_size: usedPageSize },
    generation: balancesRevision,
  }), [usedSearch, usedPage, usedPageSize, balancesRevision]);
  useEffect(() => {
    const controller = new AbortController();
    const current = () => alive() && !controller.signal.aborted;
    setBalancesState(previous => ({ phase: 'loading', page: previous.page, problem: '' }));
    void (async () => {
      try {
        const page = await api.balances(balancesRequest.query, controller.signal);
        if (!current()) return;
        setBalancesState({ phase: 'ready', page, problem: '' });
      } catch (failure) {
        if (!current()) return;
        setBalancesState({ phase: 'error', page: null,
          problem: problemOf(failure, 'No pudimos cargar los movimientos') });
      }
    })();
    return () => controller.abort();
  }, [api, balancesRequest]);

  const allBalancesRequest = useMemo(() => ({ generation: balancesRevision }), [balancesRevision]);
  useEffect(() => {
    const controller = new AbortController();
    const current = () => alive() && !controller.signal.aborted;
    setAllBalancesState(previous => ({ phase: 'loading', scrap: previous.scrap, used: previous.used, problem: '' }));
    void (async () => {
      try {
        let page = 1;
        let scrap: readonly ScrapBalance[] = [];
        const used: UsedBalance[] = [];
        for (;;) {
          const result = await api.balances({ page, page_size: 50 }, controller.signal);
          if (page === 1) scrap = result.scrap;
          used.push(...result.used);
          if (!hasMorePages(used.length, result.total_used) || result.used.length === 0) break;
          page += 1;
          if (page > 1_000_000) break;
        }
        if (!current()) return;
        setAllBalancesState({ phase: 'ready', scrap, used, problem: '' });
      } catch (failure) {
        if (!current()) return;
        setAllBalancesState({ phase: 'error', scrap: [], used: [],
          problem: problemOf(failure, 'No pudimos cargar los saldos disponibles') });
      }
    })();
    return () => controller.abort();
  }, [api, allBalancesRequest]);

  const historyRequest = useMemo(() => ({ generation: historyRevision }), [historyRevision]);
  useEffect(() => {
    const controller = new AbortController();
    const current = () => alive() && !controller.signal.aborted;
    setMovementsState(previous => ({ phase: 'loading', movements: previous.movements, problem: '' }));
    void (async () => {
      try {
        const ingresos: Ingreso[] = [];
        let ingresoPage = 1;
        for (;;) {
          const result = await api.ingresos({ page: ingresoPage, page_size: 50 }, controller.signal);
          ingresos.push(...result.ingresos);
          if (ingresos.length >= result.total_ingresos || result.ingresos.length === 0) break;
          ingresoPage += 1;
          if (ingresoPage > 1_000_000) break;
        }
        const sales: import('./chatarraModel').SaleSummary[] = [];
        let salesPage = 1;
        for (;;) {
          const result = await api.sales({ page: salesPage, page_size: 50 }, controller.signal);
          sales.push(...result.sales);
          if (sales.length >= result.total_sales || result.sales.length === 0) break;
          salesPage += 1;
          if (salesPage > 1_000_000) break;
        }
        const details = new Map<number, SaleDocument>();
        for (const summary of sales) {
          const document = await api.sale(summary.id, controller.signal);
          details.set(summary.id, document);
        }
        if (!current()) return;
        setMovementsState({ phase: 'ready', movements: ingestMovements(ingresos, sales, details), problem: '' });
      } catch (failure) {
        if (!current()) return;
        setMovementsState({ phase: 'error', movements: [],
          problem: problemOf(failure, 'No pudimos cargar los movimientos') });
      }
    })();
    return () => controller.abort();
  }, [api, historyRequest]);

  useEffect(() => {
    const controller = new AbortController();
    const current = () => alive() && !controller.signal.aborted;
    setSaleBuyersState(previous => ({ phase: 'loading', buyers: previous.buyers, problem: '' }));
    void (async () => {
      try {
        let page = 1;
        const buyers: Buyer[] = [];
        for (;;) {
          const result = await api.buyers({ page, page_size: 50 }, controller.signal);
          buyers.push(...result.buyers);
          if (!hasMorePages(buyers.length, result.total_buyers) || result.buyers.length === 0) break;
          page += 1;
          if (page > 1_000_000) break;
        }
        if (!current()) return;
        setSaleBuyersState({ phase: 'ready', buyers, problem: '' });
      } catch (failure) {
        if (!current()) return;
        setSaleBuyersState({ phase: 'error', buyers: [],
          problem: problemOf(failure, 'No pudimos cargar los compradores') });
      }
    })();
    return () => controller.abort();
  }, [api, buyersRevision]);

  const buyersRequest = useMemo(() => ({
    open: buyersOpen,
    query: { search: buyerSearch, page: buyerPage, page_size: buyerPageSize },
    generation: buyersRevision,
  }), [buyersOpen, buyerSearch, buyerPage, buyerPageSize, buyersRevision]);
  useEffect(() => {
    if (!buyersRequest.open) return;
    const controller = new AbortController();
    const current = () => alive() && !controller.signal.aborted;
    setBuyersState(previous => ({ phase: 'loading', page: previous.page, problem: '' }));
    void (async () => {
      try {
        const page = await api.buyers(buyersRequest.query, controller.signal);
        if (!current()) return;
        setBuyersState({ phase: 'ready', page, problem: '' });
      } catch (failure) {
        if (!current()) return;
        setBuyersState({ phase: 'error', page: null,
          problem: problemOf(failure, 'No pudimos cargar los compradores') });
      }
    })();
    return () => controller.abort();
  }, [api, buyersRequest]);

  const activePage = balancesState.page;
  const scrapBalances = activePage?.scrap ?? [];
  const usedModels = activePage?.used ?? [];
  const totalUsed = allBalancesState.phase === 'ready' ? usedBalanceTotal(allBalancesState.used) : null;
  const sellAllUnavailable = allBalancesState.phase === 'loading'
    ? 'Cargando el saldo completo del almacén: «Vender todo lo disponible» se habilita cuando estén todos los materiales y modelos.'
    : allBalancesState.phase === 'error'
      ? 'No se pudo cargar el saldo completo del almacén: no se puede vender todo sin el saldo completo. Reintentá la consulta y volvé a abrir la venta.'
      : '';

  const filteredMovements = useMemo(() => {
    if (movementsState.phase !== 'ready') return [];
    return filterMovementsForTab(movementsState.movements, activeTab, movementSearch);
  }, [movementsState, activeTab, movementSearch]);
  const movementsPage = useMemo(() => pageMovements(filteredMovements, movementPage, 10), [filteredMovements, movementPage]);
  const selectedMovement = movementsState.movements.find(entry => entry.key === selectedKey) ?? null;

  const saleDraft = useMemo(() => ({
    buyer_id: saleBuyerId,
    scrap: scrapDrafts.map(line => ({ material_id: line.material_id, kg: line.kg, price: line.price })),
    used: usedDrafts.map(line => ({ model: line.model, units: line.units, price: line.price })),
  }), [saleBuyerId, scrapDrafts, usedDrafts]);
  const saleValidation = useMemo(() => validateSaleDraft(saleDraft, saleOperationKey),
    [saleDraft, saleOperationKey]);
  const saleHasServerProblems = Object.keys(saleServerProblems).length > 0;

  const correctionMotive = useMemo(() => validateCorrectionMotive(correction?.motive ?? ''),
    [correction?.motive]);

  const buyerNameTrim = buyerForm.name.trim();
  const buyerNameProblem = buyerNameTrim === '' ? buyerNameRequiredMessage
    : [...buyerNameTrim].length > chatarraBuyerNameMax ? buyerNameTooLongMessage : '';
  const buyerContactProblem = [...buyerForm.contact.trim()].length > chatarraBuyerContactMax
    ? buyerContactTooLongMessage : '';

  const loading = (balancesState.phase === 'loading' && balancesState.page === null)
    || movementsState.phase === 'loading';
  const pageError = balancesState.phase === 'error' ? balancesState.problem
    : movementsState.phase === 'error' ? movementsState.problem : '';

  function retryPage() {
    setBalancesRevision(value => value + 1);
    setHistoryRevision(value => value + 1);
  }
  function chooseTab(tab: ChatarraTab) {
    if (tab === activeTab) return;
    setActiveTab(tab);
    setMovementPage(1);
    setSelectedKey(null);
    setMovementSearch('');
  }
  function onTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, tab: ChatarraTab) {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next: ChatarraTab = event.key === 'ArrowRight' ? (tab === 'scrap' ? 'used' : 'scrap')
      : event.key === 'ArrowLeft' ? (tab === 'scrap' ? 'used' : 'scrap')
        : event.key === 'Home' ? 'scrap' : 'used';
    chooseTab(next);
    document.getElementById(`chat-tab-${next}`)?.focus();
  }

  function resetSeller(): { scrap: ScrapDraft[]; used: UsedDraft[] } {
    if (activeTab === 'scrap') {
      return { scrap: [{ material_id: 0, kg: '', price: '' }], used: [] };
    }
    return { scrap: [], used: [{ model: '', units: '', price: '' }] };
  }
  function openSale() {
    const initial = resetSeller();
    setScrapDrafts(initial.scrap);
    setUsedDrafts(initial.used);
    setSaleBuyerId(null);
    setSaleOperationKey(newChatarraOperationKey());
    setSaleStatus('');
    setSaleServerProblems({});
    setNotice('');
    setSaleOpen(true);
  }
  function closeSale() {
    if (saleBusy) return;
    setSaleOpen(false);
    setSaleStatus('');
    setSaleServerProblems({});
  }
  function touchSale() {
    setSaleOperationKey(newChatarraOperationKey());
    setSaleStatus('');
  }
  function clearSaleServerProblems(keys: readonly string[]) {
    setSaleServerProblems(current => {
      const stale = keys.filter(key => key !== '' && Object.hasOwn(current, key));
      if (stale.length === 0) return current;
      const next = { ...current };
      for (const key of stale) delete next[key];
      return next;
    });
  }
  function scrapProblemKey(materialId: number): string {
    return Number.isInteger(materialId) && materialId > 0 ? `scrap-${materialId}` : '';
  }
  function usedProblemKey(model: string): string {
    const canonical = model.trim().toUpperCase();
    return canonical === '' ? '' : `used-${canonical}`;
  }
  function addScrapLine() {
    if (saleBusy) return;
    touchSale();
    setScrapDrafts(current => [...current, { material_id: 0, kg: '', price: '' }]);
  }
  function addUsedLine() {
    if (saleBusy) return;
    touchSale();
    setUsedDrafts(current => [...current, { model: '', units: '', price: '' }]);
  }
  function changeScrapLine(index: number, patch: Partial<ScrapDraft>) {
    if (saleBusy) return;
    touchSale();
    const currentLine = scrapDrafts[index];
    const nextMaterial = patch.material_id ?? currentLine?.material_id ?? 0;
    clearSaleServerProblems([
      scrapProblemKey(currentLine?.material_id ?? 0), scrapProblemKey(nextMaterial),
    ]);
    setScrapDrafts(current => current.map((line, position) => position === index ? { ...line, ...patch } : line));
  }
  function changeUsedLine(index: number, patch: Partial<UsedDraft>) {
    if (saleBusy) return;
    touchSale();
    const currentLine = usedDrafts[index];
    const nextModel = patch.model ?? currentLine?.model ?? '';
    clearSaleServerProblems([
      usedProblemKey(currentLine?.model ?? ''), usedProblemKey(nextModel),
    ]);
    setUsedDrafts(current => current.map((line, position) => position === index ? { ...line, ...patch } : line));
  }
  function removeScrapLine(index: number) {
    if (saleBusy) return;
    touchSale();
    const line = scrapDrafts[index];
    if (line !== undefined) clearSaleServerProblems([scrapProblemKey(line.material_id)]);
    setScrapDrafts(current => current.filter((_, position) => position !== index));
  }
  function removeUsedLine(index: number) {
    if (saleBusy) return;
    touchSale();
    const line = usedDrafts[index];
    if (line !== undefined) clearSaleServerProblems([usedProblemKey(line.model)]);
    setUsedDrafts(current => current.filter((_, position) => position !== index));
  }
  function sellAll() {
    if (saleBusy) return;
    if (allBalancesState.phase !== 'ready') {
      setSaleStatus(allBalancesState.phase === 'loading'
        ? 'El saldo completo todavía se está cargando: no se cargó ninguna línea.'
        : 'No se pudo cargar el saldo completo: no se cargó ninguna línea.');
      return;
    }
    const source = { scrap: allBalancesState.scrap, used: allBalancesState.used, page: 1,
      page_size: 50, total_used: allBalancesState.used.length };
    const scrap = availableScrapLines(source);
    const used = availableUsedLines(source);
    setScrapDrafts(scrap.map(line => ({ material_id: line.material_id, kg: line.kg, price: line.price })));
    setUsedDrafts(used.map(line => ({ model: line.model, units: line.units, price: line.price })));
    setSaleOperationKey(newChatarraOperationKey());
    setSaleServerProblems({});
    setSaleStatus(scrap.length + used.length === 0
      ? 'No hay saldo disponible para vender.'
      : `${scrap.length + used.length} líneas cargadas con todo el saldo. El saldo no cambia hasta emitir.`);
  }
  function materialName(materialId: number): string {
    const found = (allBalancesState.phase === 'ready' ? allBalancesState.scrap : scrapBalances)
      .find(row => row.material_id === materialId);
    return found?.material ?? `material ${materialId}`;
  }
  async function emitSale() {
    if (salePending.current || !alive() || saleBusy) return;
    const validation = saleValidation;
    if (!validation.valid || validation.input === null || saleHasServerProblems) return;
    setSaleStatus('');
    setSaleServerProblems({});
    salePending.current = true; setSaleBusy(true);
    try {
      const document = await api.createSale(validation.input, csrf, lifetime.current.signal);
      if (!alive()) return;
      setSaleOpen(false);
      setSelectedKey(`sale-${document.id}`);
      setNotice(`Venta ${document.number} emitida.`);
      setHistoryRevision(value => value + 1);
      setBalancesRevision(value => value + 1);
    } catch (failure) {
      if (!alive()) return;
      const refusal = refusalOf(failure);
      if (failure instanceof ChatarraAPIError && refusal === 'insufficient_stock') {
        const problems: Record<string, string> = {};
        if (failure.materialId !== null) {
          const line = scrapDrafts.find(entry => entry.material_id === failure.materialId);
          if (line !== undefined) {
            problems[`scrap-${failure.materialId}`] =
              `Saldo insuficiente para ${materialName(failure.materialId)}: la línea pide más de lo disponible. No se guardó nada.`;
          }
        }
        if (failure.model !== null) {
          const model = failure.model.trim().toUpperCase();
          const line = usedDrafts.find(entry => entry.model.trim().toUpperCase() === model);
          if (line !== undefined) {
            problems[`used-${model}`] =
              `Saldo insuficiente para ${model}: la línea pide más de lo disponible. No se guardó nada.`;
          }
        }
        if (Object.keys(problems).length > 0) {
          setSaleServerProblems(problems);
          setSaleStatus('No se guardó nada: revisá la línea marcada.');
        } else {
          setSaleStatus(chatarraErrorMessages.insufficient_stock);
        }
      } else {
        setSaleStatus(errorMessageOf(failure));
      }
    } finally {
      salePending.current = false;
      if (mounted.current) setSaleBusy(false);
    }
  }

  function openBuyers() {
    setBuyersOpen(true);
    setBuyerSearch('');
    setBuyerPage(1);
    setBuyerForm({ mode: 'new', id: null, name: '', contact: '' });
    setBuyerProblem('');
    setBuyerNotice('');
  }
  function closeBuyers() {
    if (buyersBusy) return;
    setBuyersOpen(false);
    setBuyerProblem('');
  }
  function startNewBuyer() {
    if (buyersBusy) return;
    setBuyerForm({ mode: 'new', id: null, name: '', contact: '' });
    setBuyerProblem('');
    setBuyerNotice('');
    buyerNameRef.current?.focus();
  }
  function editBuyer(buyer: Buyer) {
    if (buyersBusy) return;
    setBuyerForm({ mode: 'edit', id: buyer.id, name: buyer.name, contact: buyer.contact });
    setBuyerProblem('');
    setBuyerNotice('');
    buyerNameRef.current?.focus();
  }
  async function saveBuyer() {
    if (buyersPending.current || !alive() || buyersBusy) return;
    const validation = validateBuyerDraft({ name: buyerForm.name, contact: buyerForm.contact });
    if (!validation.valid) { setBuyerProblem(validation.message); return; }
    setBuyerProblem('');
    buyersPending.current = true; setBuyersBusy(true);
    try {
      const record = buyerForm.mode === 'edit' && buyerForm.id !== null
        ? await api.updateBuyer(buyerForm.id, validation.value, csrf, lifetime.current.signal)
        : await api.createBuyer(validation.value, csrf, lifetime.current.signal);
      if (!alive()) return;
      setBuyerNotice(`Comprador ${record.name} guardado.`);
      setBuyerForm({ mode: 'new', id: null, name: '', contact: '' });
      setBuyersRevision(value => value + 1);
    } catch (failure) {
      if (alive()) setBuyerProblem(errorMessageOf(failure));
    } finally {
      buyersPending.current = false;
      if (mounted.current) setBuyersBusy(false);
    }
  }

  function openCorrection(document: SaleDocument) {
    setCorrection({ doc: document, motive: '', operationKey: newChatarraOperationKey() });
    setCorrectionProblem('');
  }
  function closeCorrection() {
    if (correctionBusy) return;
    setCorrection(null);
    setCorrectionProblem('');
  }
  function changeMotive(value: string) {
    if (correctionBusy) return;
    setCorrectionProblem('');
    setCorrection(current => current === null ? null
      : { ...current, motive: value, operationKey: newChatarraOperationKey() });
  }
  async function emitCorrection() {
    if (correctionPending.current || !alive() || correctionBusy || correction === null) return;
    const validation = validateCorrectionMotive(correction.motive);
    if (!validation.valid) return;
    let input: ReturnType<typeof canonicalCorrectionInput>;
    try { input = canonicalCorrectionInput({ operation_key: correction.operationKey, motive: validation.value }); }
    catch { setCorrectionProblem('El motivo o la clave de operación no son válidos.'); return; }
    setCorrectionProblem('');
    correctionPending.current = true; setCorrectionBusy(true);
    try {
      const document = await api.correctSale(correction.doc.id, input, csrf, lifetime.current.signal);
      if (!alive()) return;
      setCorrection(null);
      setSelectedKey(`sale-${document.id}`);
      setNotice(`Contradocumento ${document.number} emitido.`);
      setHistoryRevision(value => value + 1);
      setBalancesRevision(value => value + 1);
    } catch (failure) {
      if (alive()) setCorrectionProblem(errorMessageOf(failure));
    } finally {
      correctionPending.current = false;
      if (mounted.current) setCorrectionBusy(false);
    }
  }

  const tabs = <>
    <div className="chat-tabs" role="tablist" aria-label="Secciones de chatarra">
      <button type="button" role="tab" id="chat-tab-scrap" aria-controls="chat-panel-scrap"
        aria-selected={activeTab === 'scrap'} tabIndex={activeTab === 'scrap' ? 0 : -1}
        onClick={() => chooseTab('scrap')} onKeyDown={event => onTabKeyDown(event, 'scrap')}>Chatarra</button>
      <button type="button" role="tab" id="chat-tab-used" aria-controls="chat-panel-used"
        aria-selected={activeTab === 'used'} tabIndex={activeTab === 'used' ? 0 : -1}
        onClick={() => chooseTab('used')} onKeyDown={event => onTabKeyDown(event, 'used')}>Baterías usadas</button>
    </div>
  </>;

  function renderMovementsTable(tab: ChatarraTab, label: string, controls = true) {
    if (movementsState.phase !== 'ready') return null;
    const scrapEmpty = movementsState.movements.length === 0;
    const searchActive = movementSearch.trim() !== '';
    const entries = tab === activeTab ? movementsPage.items : [];
    return <div className="chat-list-col">
      <div className="chat-list-head">
        <div>
          <h2>{tab === 'scrap' ? 'Movimientos' : 'Movimientos de usadas'}</h2>
          <small>{`${filteredMovements.length} movimientos · página ${movementsPage.page} de ${movementsPage.pages}`}</small>
        </div>
        {controls && <div className="chat-actions">
          <label className="chat-searchlabel" htmlFor={`chat-search-${tab}`}>Buscar movimientos
            <input id={`chat-search-${tab}`} type="search" value={movementSearch}
              placeholder="CH-000001, Sucursal A…" autoComplete="off"
              onChange={event => { setMovementSearch(event.target.value); setMovementPage(1); }} />
          </label>
          <button type="button" className="chat-quiet" onClick={openBuyers}>Compradores</button>
          <button type="button" className="primary" onClick={openSale}>Registrar venta</button>
        </div>}
      </div>
      {entries.length > 0 && <div className="chat-table-wrap">
        <table className="chat-table" aria-label={label}>
          <caption className="sr-only">{tab === 'scrap'
            ? 'Movimientos de chatarra: ingresos por rendición cerrada, ventas y contradocumentos; elegí uno para ver la ficha al costado'
            : 'Movimientos de usadas: ingresos por rendición cerrada, ventas por unidad y contradocumentos; elegí uno para ver la ficha'}</caption>
          <thead><tr>
            <th scope="col">Fecha</th><th scope="col">Documento</th><th scope="col">Origen</th>
            <th scope="col" className="chat-num">Valor</th>
          </tr></thead>
          <tbody>{entries.map(entry => <tr key={entry.key} data-movement-key={entry.key}
            className={selectedKey === entry.key ? 'selected' : ''}>
            <td data-label="Fecha">{formatDate(entry.kind === 'ingreso' ? entry.ingreso.closed_at : entry.sale.issued_at)}</td>
            <td data-label="Documento">
              <span className="chat-row-doc">
                <button type="button" className="chat-docbtn" aria-pressed={selectedKey === entry.key}
                  onClick={() => setSelectedKey(entry.key)}>{documentLabel(entry)}</button>
                <span className={docTagClass(entry.kind)}>{docTag(entry.kind)}</span>
                {entry.kind !== 'ingreso' && entry.sale.corrected_by !== null
                  && entry.kind === 'venta' && <span className="chat-tag warn">Corregido</span>}
              </span>
            </td>
            <td data-label="Origen">{movementOrigin(entry)}</td>
            <td data-label="Valor" className={movementValueTone(entry)}>{movementValue(entry, tab)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {entries.length === 0 && <div className="chat-empty">
        {searchActive
          ? <><strong>{`Ningún movimiento coincide con «${movementSearch.trim()}».`}</strong>
            <p>Probá con otro documento, comprador o sucursal. La búsqueda no cambia el saldo.</p>
            <button type="button" className="chat-quiet" onClick={() => { setMovementSearch(''); setMovementPage(1); }}>
              Limpiar búsqueda</button></>
          : <><strong>{tab === 'scrap' ? 'Todavía no hay movimientos de chatarra.' : 'Todavía no hay movimientos de usadas.'}</strong>
            <p>{tab === 'scrap'
              ? 'Los ingresos aparecen cuando se cierra una rendición; las ventas, desde Registrar venta. El saldo parte en cero.'
              : 'Los ingresos aparecen cuando se cierra una rendición y las ventas por unidad, desde Registrar venta.'}</p>
            <button type="button" className="primary" onClick={openSale}>Registrar venta</button></>}
      </div>}
      {entries.length > 0 && <div className="chat-pager">
        <span>{`Mostrando ${movementsPage.first}–${movementsPage.last} de ${movementsPage.total} movimientos`}</span>
        <div className="chat-pg-controls">
          <button type="button" disabled={movementsPage.page <= 1}
            onClick={() => setMovementPage(value => Math.max(1, value - 1))}>Anterior</button>
          <span className="chat-pg-cur" aria-current="page">{movementsPage.page}</span>
          <button type="button" disabled={movementsPage.page >= movementsPage.pages}
            onClick={() => setMovementPage(value => value + 1)}>Siguiente</button>
        </div>
      </div>}
      {scrapEmpty && <p className="chat-help">Los movimientos se leen de las rendiciones cerradas y de los documentos de venta del almacén. Sin caja ni asiento contable.</p>}
    </div>;
  }

  function renderFicha() {
    if (selectedMovement === null) {
      return <section className="chat-detail" aria-label="Ficha del movimiento seleccionado" aria-live="polite">
        <span className="chat-detail-label">Ficha</span>
        <p className="chat-help">Elegí un movimiento para ver su documento, sus líneas y su total al costado.</p>
      </section>;
    }
    if (selectedMovement.kind === 'ingreso') {
      const ingreso = selectedMovement.ingreso;
      const scrapLines = ingreso.scrap.map(line => <li key={`s-${line.material_id}`}>
        <span><b>{line.material}</b> {formatKg(line.kg)}</span><span>+{formatKg(line.kg)}</span></li>);
      const usedLines = ingreso.used.map(line => <li key={`u-${line.model}`}>
        <span><b>{line.model}</b> {formatUnitsUnprefixed(line.units)} u.</span>
        <span>+{formatUnitsUnprefixed(line.units)} u</span></li>);
      const lines = activeTab === 'scrap' ? scrapLines : usedLines;
      const total = activeTab === 'scrap' ? ingresoScrapTotal(ingreso) : ingresoUsedTotal(ingreso);
      return <section className="chat-detail" aria-label="Ficha del movimiento seleccionado" aria-live="polite">
        <span className="chat-detail-label">Ingreso por rendición cerrada</span>
        <div className="chat-detail-head"><span className="chat-doc">{`#${ingreso.closing_id}`}</span>
          <span className="chat-tag ok">Ingreso</span></div>
        <h3>{ingreso.branch_name}</h3>
        <p className="chat-detail-meta">{`Cerrada el ${formatDate(ingreso.closed_at)} · ${counted(ingreso.scrap.length, 'material', 'materiales')} y ${counted(ingreso.used.length, 'modelo', 'modelos')}`}</p>
        <ul className="chat-detail-lines">{lines}</ul>
        <p className="chat-detail-total"><span>Total</span><strong>{total}</strong></p>
      </section>;
    }
    const document = selectedMovement.document;
    if (document === undefined) {
      return <section className="chat-detail" aria-label="Ficha del movimiento seleccionado" aria-live="polite">
        <span className="chat-detail-label">Ficha</span>
        <p className="chat-help">No se pudo leer el documento de esta venta.</p>
      </section>;
    }
    const isCounter = document.reverses_sale_id !== null;
    const corrected = document.corrected_by !== null || isCounter;
    const lineCount = document.scrap_lines.length > 0 && document.used_lines.length > 0
      ? `${document.scrap_lines.length} líneas de chatarra y ${document.used_lines.length} de usadas`
      : document.scrap_lines.length > 0
        ? `${document.scrap_lines.length} ${document.scrap_lines.length === 1 ? 'línea' : 'líneas'} de chatarra`
        : `${document.used_lines.length} ${document.used_lines.length === 1 ? 'línea' : 'líneas'} de usadas`;
    return <section className="chat-detail" aria-label="Ficha del movimiento seleccionado" aria-live="polite">
      <span className="chat-detail-label">{isCounter ? 'Contradocumento negativo' : 'Venta registrada'}</span>
      <div className="chat-detail-head">
        <span className="chat-doc">{document.number}</span>
        <span className={isCounter ? 'chat-tag short' : 'chat-tag wine'}>{isCounter ? 'Contradoc' : 'Venta'}</span>
        {corrected && <span className="chat-pill ok">Ya corregido</span>}
      </div>
      <h3>{document.buyer_name}</h3>
      <p className="chat-detail-meta">{`${formatDate(document.issued_at)} · ${lineCount}${isCounter && document.reverses_sale_id !== null ? ' · se emite una sola vez' : ''}`}</p>
      <ul className="chat-detail-lines">
        {document.scrap_lines.map(line => <li key={`s-${line.material_id}`}>
          <span><b>{line.material}</b> {formatKgPlain(line.kg)} kg × {formatMoney(line.price_per_kg)}</span>
          <span className={line.amount.startsWith('-') ? 'neg' : ''}>{formatMoney(line.amount)}</span></li>)}
        {document.used_lines.map(line => <li key={`u-${line.model}`}>
          <span><b>{line.model}</b> {formatUnitsUnprefixed(line.units)} u. × {formatMoney(line.price_per_unit)}</span>
          <span className={line.amount.startsWith('-') ? 'neg' : ''}>{formatMoney(line.amount)}</span></li>)}
      </ul>
      <p className="chat-detail-total"><span>Total</span>
        <strong className={document.total.startsWith('-') ? 'neg' : ''}>{formatMoney(document.total)}</strong></p>
      {isCounter && <p className="chat-help">{`Motivo: ${document.motive}. ${restoreSummary(document)}`}</p>}
      {corrected && <p className="chat-help"><b>Estado:</b> venta ya corregida. No admite otro contradocumento.</p>}
      <div className="chat-actions">
        <a className="chat-paper" href={chatarraPaperPath(document.id)}
          download={chatarraPaperFileName(document.number)}
          aria-label={`Descargar el papel ${isCounter ? 'del contradocumento' : 'de la venta'} ${document.number}`}>
          Descargar el papel</a>
        {!corrected && <button type="button" className="chat-secondary" onClick={() => openCorrection(document)}>
          Corregir con contradocumento</button>}
      </div>
      {!corrected && <p className="chat-help">La venta no se edita ni se borra: el contradocumento negativo restaura stock y se emite una sola vez con motivo obligatorio.</p>}
      {!isCounter && document.corrected_by !== null && <p className="chat-help">Ya corregido.</p>}
    </section>;
  }

  function renderSaleModal() {
    if (!saleOpen) return null;
    const scrapOptions = allBalancesState.phase === 'ready' && allBalancesState.scrap.length > 0
      ? allBalancesState.scrap : scrapBalances;
    const buyerProblem = saleValidation.buyerProblem;
    const emitDisabled = saleBusy || !saleValidation.valid || saleValidation.input === null || saleHasServerProblems;
    return <Sheet open onClose={closeSale} title="Registrar venta" busy={saleBusy}
      className="chat-modal-wide" initialFocusSelector="#chat-sale-buyer"
      footer={<>
        <button type="button" className="chat-quiet" disabled={saleBusy} onClick={closeSale}>Cancelar</button>
        <button type="button" className="primary" disabled={emitDisabled} onClick={() => void emitSale()}>
          Emitir la venta y descontar stock</button>
      </>}>
      <p className="chat-help">Documento multilínea: la chatarra va por kilo y las baterías usadas por unidad. Mismo documento <b>CH</b>, mismo registro de compradores y un solo total. <b>Sin caja ni ledger.</b></p>
      <div className="chat-buyer-row">
        <label htmlFor="chat-sale-buyer">Comprador
          <select id="chat-sale-buyer" value={saleBuyerId === null ? '' : String(saleBuyerId)}
            disabled={saleBusy} aria-invalid={buyerProblem !== ''}
            onChange={event => {
              if (saleBusy) return;
              setSaleBuyerId(event.target.value === '' ? null : Number(event.target.value));
              touchSale();
            }}>
            <option value="">Elegí un comprador…</option>
            {saleBuyersState.buyers.map(buyer => <option key={buyer.id} value={buyer.id}>{buyer.name}</option>)}
          </select>
        </label>
        <button type="button" className="chat-quiet" disabled={saleBusy} onClick={openBuyers}>Compradores</button>
      </div>
      {buyerProblem !== '' && <p className="chat-field-error" role="alert">{buyerProblem}</p>}
      {saleBuyersState.phase === 'error' && <p className="chat-field-error" role="alert">{saleBuyersState.problem}</p>}
      <div className="chat-sale-tools">
        <button type="button" className="chat-secondary"
          disabled={saleBusy || allBalancesState.phase !== 'ready'} onClick={sellAll}>Vender todo lo disponible</button>
        {saleStatus !== '' && <p className="chat-status" role="status" aria-live="polite">{saleStatus}</p>}
      </div>
      {sellAllUnavailable !== '' && <p
        className={allBalancesState.phase === 'error' ? 'chat-field-error' : 'chat-help'}
        role="status" aria-live="polite">{sellAllUnavailable}</p>}
      <section className="chat-line-section" aria-label="Líneas de chatarra">
        <div className="chat-line-head"><h3>Chatarra</h3>
          <button type="button" className="chat-quiet" disabled={saleBusy} onClick={addScrapLine}>Agregar línea de chatarra</button></div>
        {scrapDrafts.length === 0
          ? <p className="chat-help">Sin líneas de chatarra. Agregá una o usá «Vender todo lo disponible».</p>
          : <div className="chat-table-wrap"><table className="chat-lines" aria-label="Líneas de chatarra de la venta">
            <caption className="sr-only">Líneas de chatarra con material, kilos, precio por kg e importe</caption>
            <thead><tr><th scope="col">Material</th><th scope="col" className="chat-num">Kg</th>
              <th scope="col" className="chat-num">Precio por kg</th><th scope="col" className="chat-num">Importe</th>
              <th scope="col">Estado</th><th scope="col"><span className="sr-only">Quitar</span></th></tr></thead>
            <tbody>{scrapDrafts.map((line, index) => {
              const check = saleValidation.scrap[index];
              const server = saleServerProblems[`scrap-${line.material_id}`] ?? '';
              const problem = server || check?.materialProblem || check?.kgProblem || check?.priceProblem || check?.keyProblem || '';
              const available = scrapOptions.find(row => row.material_id === line.material_id);
              return <tr key={`${line.material_id}-${index}`} className={problem !== '' ? 'has-error' : ''}>
                <td data-label="Material">
                  <select aria-label={`Material de la línea ${index + 1}`} value={String(line.material_id)}
                    disabled={saleBusy} aria-invalid={check?.materialProblem !== '' || undefined}
                    onChange={event => changeScrapLine(index, { material_id: Number(event.target.value) })}>
                    <option value="0">Elegí un material…</option>
                    {scrapOptions.map(row => <option key={row.material_id} value={row.material_id}>{row.material}</option>)}
                  </select>
                  {available !== undefined && <small className="chat-stock">{`Saldo ${formatKg(available.available)}`}</small>}
                </td>
                <td data-label="Kg" className="chat-num"><input aria-label={`Kilos de la línea ${index + 1}`}
                  inputMode="decimal" value={line.kg} disabled={saleBusy}
                  aria-invalid={check?.kgProblem !== '' || undefined}
                  onChange={event => changeScrapLine(index, { kg: event.target.value })} /></td>
                <td data-label="Precio por kg" className="chat-num"><input aria-label={`Precio por kg de la línea ${index + 1}`}
                  inputMode="decimal" value={line.price} disabled={saleBusy}
                  aria-invalid={check?.priceProblem !== '' || undefined}
                  onChange={event => changeScrapLine(index, { price: event.target.value })} /></td>
                <td data-label="Importe" className="chat-num chat-amount">{draftPreviewAmount(check?.amountCents ?? null) || '$ 0'}</td>
                <td data-label="Estado" className="chat-line-error">{problem}</td>
                <td data-label="Quitar"><button type="button" className="chat-quiet" disabled={saleBusy}
                  aria-label={`Quitar línea de chatarra ${index + 1}`} onClick={() => removeScrapLine(index)}>Quitar</button></td>
              </tr>;
            })}</tbody>
          </table></div>}
      </section>
      <section className="chat-line-section" aria-label="Líneas de baterías usadas">
        <div className="chat-line-head"><h3>Baterías usadas</h3>
          <button type="button" className="chat-quiet" disabled={saleBusy} onClick={addUsedLine}>Agregar línea de usada</button></div>
        {usedDrafts.length === 0
          ? <p className="chat-help">Sin líneas de usadas. Agregá una o usá «Vender todo lo disponible».</p>
          : <div className="chat-table-wrap"><table className="chat-lines" aria-label="Líneas de usadas de la venta">
            <caption className="sr-only">Líneas de baterías usadas con modelo, unidades, precio por unidad e importe</caption>
            <thead><tr><th scope="col">Modelo</th><th scope="col" className="chat-num">Unidades</th>
              <th scope="col" className="chat-num">Precio por unidad</th><th scope="col" className="chat-num">Importe</th>
              <th scope="col">Estado</th><th scope="col"><span className="sr-only">Quitar</span></th></tr></thead>
            <tbody>{usedDrafts.map((line, index) => {
              const check = saleValidation.used[index];
              const server = saleServerProblems[`used-${line.model.trim().toUpperCase()}`] ?? '';
              const problem = server || check?.modelProblem || check?.unitsProblem || check?.priceProblem || check?.keyProblem || '';
              const available = (allBalancesState.phase === 'ready' ? allBalancesState.used : usedModels)
                .find(row => row.model.toUpperCase() === line.model.trim().toUpperCase());
              return <tr key={`${line.model}-${index}`} className={problem !== '' ? 'has-error' : ''}>
                <td data-label="Modelo"><input aria-label={`Modelo de la línea ${index + 1}`} value={line.model}
                  disabled={saleBusy} aria-invalid={check?.modelProblem !== '' || undefined}
                  onChange={event => changeUsedLine(index, { model: event.target.value })} />
                  {available !== undefined && <small className="chat-stock">{`Saldo ${formatUnits(available.available)}`}</small>}</td>
                <td data-label="Unidades" className="chat-num"><input aria-label={`Unidades de la línea ${index + 1}`}
                  inputMode="numeric" value={line.units} disabled={saleBusy}
                  aria-invalid={check?.unitsProblem !== '' || undefined}
                  onChange={event => changeUsedLine(index, { units: event.target.value })} /></td>
                <td data-label="Precio por unidad" className="chat-num"><input aria-label={`Precio por unidad de la línea ${index + 1}`}
                  inputMode="decimal" value={line.price} disabled={saleBusy}
                  aria-invalid={check?.priceProblem !== '' || undefined}
                  onChange={event => changeUsedLine(index, { price: event.target.value })} /></td>
                <td data-label="Importe" className="chat-num chat-amount">{draftPreviewAmount(check?.amountCents ?? null) || '$ 0'}</td>
                <td data-label="Estado" className="chat-line-error">{problem}</td>
                <td data-label="Quitar"><button type="button" className="chat-quiet" disabled={saleBusy}
                  aria-label={`Quitar línea de usada ${index + 1}`} onClick={() => removeUsedLine(index)}>Quitar</button></td>
              </tr>;
            })}</tbody>
          </table></div>}
      </section>
      <dl className="chat-total-line"><dt>Total</dt><dd>{draftPreviewTotal(saleValidation)}</dd></dl>
      <p className="chat-help">Se emite un documento <b>CH</b> y se descuenta del saldo. Si una línea pide más de lo disponible no se guarda nada. No toca caja ni contabilidad.</p>
    </Sheet>;
  }

  function renderBuyersModal() {
    if (!buyersOpen) return null;
    const page = buyersState.page;
    const rows = page?.buyers ?? [];
    const total = page?.total_buyers ?? 0;
    const first = page !== null && rows.length > 0 ? (page.page - 1) * page.page_size + 1 : 0;
    const last = page !== null && rows.length > 0 ? first + rows.length - 1 : 0;
    return <Sheet open onClose={closeBuyers} title="Compradores" busy={buyersBusy}
      className="chat-modal-narrow" initialFocusSelector="#chat-buyer-name">
      <p className="chat-help">Registro de compradores de chatarra y usadas. Se crean y editan acá; la venta elige uno. Editar el contacto no cambia ventas ya emitidas.</p>
      <div className="chat-filters">
        <label htmlFor="chat-buyer-search">Buscar comprador
          <input id="chat-buyer-search" type="search" value={buyerSearch} disabled={buyersBusy}
            onChange={event => { setBuyerPage(1); setBuyerSearch(event.target.value); }} />
        </label>
        <label htmlFor="chat-buyer-page-size">Compradores por página
          <select id="chat-buyer-page-size" value={buyerPageSize} disabled={buyersBusy}
            onChange={event => {
              const next = Number(event.target.value);
              if (chatarraPageSizes.includes(next)) { setBuyerPage(1); setBuyerPageSize(next); }
            }}>{chatarraPageSizes.map(size => <option key={size} value={size}>{size}</option>)}</select>
        </label>
      </div>
      {buyersState.phase === 'loading' && <p className="chat-help" role="status">Consultando compradores…</p>}
      {buyersState.phase === 'error' && <p className="chat-field-error" role="alert">{buyersState.problem}
        <button type="button" className="chat-quiet" onClick={() => setBuyersRevision(value => value + 1)}>Reintentar compradores</button></p>}
      {buyersState.phase === 'ready' && rows.length === 0 && <div className="chat-empty">
        <strong>Todavía no hay compradores registrados.</strong>
        <p>Sin compradores no se puede emitir una venta: creá el primero desde acá o desde el formulario.</p>
        <button type="button" className="primary" disabled={buyersBusy}
          onClick={() => { startNewBuyer(); buyerNameRef.current?.focus(); }}>Crear el primer comprador</button>
      </div>}
      {rows.length > 0 && <ul className="chat-panel-list">
        {rows.map(buyer => <li key={buyer.id}>
          <b>{buyer.name}</b>
          <small>{buyer.contact === '' ? 'Sin contacto' : buyer.contact}</small>
          <button type="button" className="chat-quiet" disabled={buyersBusy}
            aria-label={`Editar ${buyer.name}`} onClick={() => editBuyer(buyer)}>Editar</button>
        </li>)}
      </ul>}
      {buyersState.phase === 'ready' && <div className="chat-pager">
        <span>{page === null ? 'Sin compradores cargados.' : `Mostrando ${first}–${last} de ${total} compradores`}</span>
        <div className="chat-pg-controls">
          <button type="button" disabled={buyersBusy || buyerPage <= 1}
            onClick={() => setBuyerPage(value => Math.max(1, value - 1))}>Anterior</button>
          <span className="chat-pg-cur" aria-current="page">{buyerPage}</span>
          <button type="button" disabled={buyersBusy || page === null || buyerPage * buyerPageSize >= total}
            onClick={() => setBuyerPage(value => value + 1)}>Siguiente</button>
        </div>
      </div>}
      <form className="chat-buyer-form" aria-label={buyerForm.mode === 'edit' ? 'Editar comprador' : 'Nuevo comprador'}
        onSubmit={event => { event.preventDefault(); void saveBuyer(); }}>
        <div className="chat-form-head">
          <h3>{buyerForm.mode === 'edit' ? 'Editar comprador' : 'Nuevo comprador'}</h3>
          <button type="button" className="chat-docbtn" disabled={buyersBusy} onClick={startNewBuyer}>Nuevo comprador</button>
        </div>
        <label htmlFor="chat-buyer-name">Nombre
          <input ref={buyerNameRef} id="chat-buyer-name" type="text" value={buyerForm.name} autoComplete="off"
            disabled={buyersBusy} required aria-invalid={buyerNameProblem !== ''}
            onChange={event => {
              if (buyersBusy) return;
              setBuyerProblem('');
              setBuyerForm(current => ({ ...current, name: event.target.value }));
            }} />
        </label>
        {buyerNameProblem !== '' && <p className="chat-field-error" role="alert">{buyerNameProblem}</p>}
        <label htmlFor="chat-buyer-contact">Contacto (opcional)
          <input id="chat-buyer-contact" type="text" value={buyerForm.contact} autoComplete="off"
            disabled={buyersBusy} maxLength={chatarraBuyerContactMax}
            onChange={event => {
              if (buyersBusy) return;
              setBuyerProblem('');
              setBuyerForm(current => ({ ...current, contact: event.target.value }));
            }} />
        </label>
        {buyerContactProblem !== '' && <p className="chat-field-error" role="alert">{buyerContactProblem}</p>}
        <div className="chat-sale-tools">
          <button type="submit" className="chat-secondary" disabled={buyersBusy || buyerNameProblem !== '' || buyerContactProblem !== ''}>
            {buyerForm.mode === 'edit' ? 'Guardar cambios' : 'Guardar comprador'}</button>
          {buyerNotice !== '' && <p className="chat-status" role="status" aria-live="polite">{buyerNotice}</p>}
        </div>
        {buyerProblem !== '' && <p className="chat-field-error" role="alert">{buyerProblem}</p>}
        <p className="chat-help">El nombre es obligatorio; el contacto se puede agregar después sin cambiar ventas ya emitidas.</p>
      </form>
    </Sheet>;
  }

  function renderCorrectionModal() {
    if (correction === null) return null;
    const preview = correctionPreview(correction.doc);
    const disabled = correctionBusy || !correctionMotive.valid;
    return <Sheet open onClose={closeCorrection} busy={correctionBusy}
      title={<>{`Contradocumento negativo · ${correction.doc.number}`}</>}
      className="chat-modal-narrow" initialFocusSelector="#chat-correction-motive"
      footer={<>
        <button type="button" className="chat-quiet" disabled={correctionBusy} onClick={closeCorrection}>Cancelar</button>
        <button type="button" className="chat-secondary" disabled={disabled} onClick={() => void emitCorrection()}>
          Emitir contradocumento</button>
      </>}>
      <p className="chat-help">Una venta no se edita ni se borra: el contradocumento <b>niega kg o unidades e importe</b>, restaura stock y se emite una sola vez por venta.</p>
      <p className="chat-notice wine"><b>Se emite una sola vez por venta.</b> Después la venta queda corregida y no admite otro contradocumento.</p>
      <p className="chat-help">{preview.restoreText}</p>
      <ul className="chat-corr-summary" aria-label="Líneas negativas del contradocumento">
        {preview.lines.map((line, index) => <li key={`${line.label}-${index}`}>
          <span><b>{line.label}</b> {line.detail}</span><span className="neg">{line.amountText}</span></li>)}
        <li><span>Total del contradocumento</span><span className="neg">{preview.totalText}</span></li>
      </ul>
      <div className="chat-motive-field">
        <label htmlFor="chat-correction-motive">Motivo de la corrección (obligatorio)</label>
        <textarea id="chat-correction-motive" rows={3} required value={correction.motive}
          disabled={correctionBusy} aria-describedby="chat-correction-help" aria-invalid={!correctionMotive.valid}
          onChange={event => changeMotive(event.target.value)} />
        <small id="chat-correction-help">Sin motivo no se puede emitir. Queda escrito en el contradocumento y se emite una sola vez por venta.</small>
      </div>
      {!correctionMotive.valid && <p className="chat-help">{motiveRequiredMessage}</p>}
      {correctionMotive.valid && correctionProblem === '' && <p className="chat-help">El motivo está listo; se emite una sola vez por venta.</p>}
      {correctionProblem !== '' && <p className="chat-field-error" role="alert">{correctionProblem}</p>}
    </Sheet>;
  }

  return <section className="chat-section" aria-labelledby="chat-page-title">
    <header className="chat-heading">
      <div>
        <p className="chat-crumb">Almacén / Chatarra</p>
        <h1 id="chat-page-title">Chatarra y usadas</h1>
        <p>Saldo real del almacén y sus movimientos. La venta queda en el documento <span className="chat-doc">CH</span>; sin caja ni contabilidad.</p>
      </div>
      <span className="chat-declaration">Sin caja ni ledger</span>
    </header>
    {notice !== '' && <p className="chat-notice wine" role="status">{notice}</p>}
    <section className="chat-workspace" aria-label="Chatarra y usadas">
      {tabs}
      {pageError !== '' && <div className="chat-error" role="alert">
        <b>{pageError}</b>
        <p>El saldo y la tabla quedaron sin actualizar. No se emitió ninguna venta ni se tocó la caja.</p>
        <button type="button" className="chat-secondary" onClick={retryPage}>Reintentar</button>
      </div>}
      {pageError === '' && loading && <div className="chat-loading" role="status" aria-live="polite" aria-busy="true">
        <p><b>Cargando movimientos y saldo…</b> Consultando rendiciones cerradas y ventas del almacén.</p>
        <div className="chat-skeleton" aria-hidden="true">
          <div className="chat-sk w35" /><div className="chat-sk w100" /><div className="chat-sk w85" />
          <div className="chat-sk w70" /><div className="chat-sk w55" />
        </div>
      </div>}
      {pageError === '' && !loading && <>
        <section className="chat-tabpanel" id="chat-panel-scrap" role="tabpanel"
          aria-labelledby="chat-tab-scrap" tabIndex={0} hidden={activeTab !== 'scrap'}>
          {activeTab === 'scrap' && <>
          <div className="chat-bal">
            {scrapBalances.map(row => <div key={row.material_id} className="chat-figure">
              <dt>{row.material}</dt>
              <dd>{formatKg(row.available)}</dd>
              <small>{`Entregado ${formatKgPlain(row.delivered)} · Vendido ${formatKgPlain(row.sold)}`}</small>
            </div>)}
            <p className="chat-bal-note">Saldo del almacén · 3 decimales.<br />Sólo rendiciones cerradas y ventas.</p>
          </div>
          <div className="chat-split">
            {renderMovementsTable('scrap', 'Movimientos de chatarra')}
            {renderFicha()}
          </div>
          </>}
        </section>
        <section className="chat-tabpanel" id="chat-panel-used" role="tabpanel"
          aria-labelledby="chat-tab-used" tabIndex={0} hidden={activeTab !== 'used'}>
          {activeTab === 'used' && <>
          <div className="chat-bal chat-bal-used">
            <div className="chat-figure chat-figure-total">
              <dt>Saldo real de usadas</dt>
              <dd>{totalUsed === null ? '—' : formatUnits(totalUsed.toString())}</dd>
              <small>{`${counted(allBalancesState.phase === 'ready' ? allBalancesState.used.length : usedModels.length, 'modelo', 'modelos')} · unidades enteras`}</small>
            </div>
            <p className="chat-bal-note">Rendiciones cerradas + devueltas de fábrica + préstamos devueltos − préstamos dados − ventas. El mismo saldo que controlan los préstamos.</p>
          </div>
          <div className="chat-split">
          <div className="chat-list-col">
            <div className="chat-list-head">
              <div><h2>Saldo por modelo</h2>
                <small>{balancesState.phase === 'ready' && activePage !== null
                  ? `Página ${activePage.page} · ${counted(activePage.total_used, 'modelo', 'modelos')}`
                  : 'Consultando modelos'}</small></div>
              <div className="chat-actions">
                <label className="chat-searchlabel" htmlFor="chat-used-search">Buscar modelo
                  <input id="chat-used-search" type="search" value={usedSearch} maxLength={128}
                    placeholder="NS60ZL, 12N5_3B…" autoComplete="off" disabled={balancesState.phase === 'loading'}
                    onChange={event => { setUsedSearch(event.target.value); setUsedPage(1); }} />
                </label>
                <button type="button" className="chat-quiet" onClick={openBuyers}>Compradores</button>
                <button type="button" className="primary" onClick={openSale}>Registrar venta</button>
              </div>
            </div>
            {usedModels.length > 0
              ? <div className="chat-table-wrap"><table className="chat-table chat-models" aria-label="Saldo real de usadas por modelo">
                <caption className="sr-only">Saldo real de baterías usadas por modelo: los cinco términos y su suma</caption>
                <thead><tr><th scope="col">Modelo</th><th scope="col" className="chat-num">Saldo (u)</th>
                  <th scope="col" className="chat-num">Ingresos</th><th scope="col" className="chat-num">Devueltas de fábrica</th>
                  <th scope="col" className="chat-num">Préstamos devueltos</th>
                  <th scope="col" className="chat-num">Préstamos dados</th>
                  <th scope="col" className="chat-num">Ventas</th></tr></thead>
                <tbody>{usedModels.map(row => <tr key={row.model} data-used-model={row.model}>
                  <td data-label="Modelo"><b>{row.model}</b></td>
                  <td data-label="Saldo (u)" className={`chat-num ${row.available.startsWith('-') ? 'neg' : ''}`}>
                    <b>{formatUnits(row.available)}</b></td>
                  <td data-label="Ingresos" className="chat-num">{formatUnitsPlain(row.delivered)}</td>
                  <td data-label="Devueltas de fábrica" className="chat-num">{formatUnitsPlain(row.factory_returns)}</td>
                  <td data-label="Préstamos devueltos" className="chat-num">{formatUnitsPlain(row.loans_returned)}</td>
                  <td data-label="Préstamos dados" className="chat-num">{formatUnitsPlain(row.loans_given)}</td>
                  <td data-label="Ventas" className="chat-num">{formatUnitsPlain(row.sold)}</td>
                </tr>)}</tbody>
              </table></div>
              : <div className="chat-empty">
                <strong>{usedSearch.trim() !== '' ? 'Ningún modelo coincide con la búsqueda.' : 'No hay modelos de usadas en el saldo.'}</strong>
                {usedSearch.trim() !== '' && <button type="button" className="chat-quiet"
                  onClick={() => { setUsedSearch(''); setUsedPage(1); }}>Limpiar búsqueda</button>}
              </div>}
            <div className="chat-pager">
              <span>{activePage !== null && activePage.used.length > 0
                ? `Mostrando ${(activePage.page - 1) * activePage.page_size + 1}–${(activePage.page - 1) * activePage.page_size + activePage.used.length} de ${counted(activePage.total_used, 'modelo', 'modelos')}`
                : '0 modelos'}</span>
              <div className="chat-pg-controls">
                <label className="chat-inline-label" htmlFor="chat-used-size">Modelos por página
                  <select id="chat-used-size" value={usedPageSize} disabled={balancesState.phase === 'loading'}
                    onChange={event => {
                      const next = Number(event.target.value);
                      if (chatarraPageSizes.includes(next)) { setUsedPage(1); setUsedPageSize(next); }
                    }}>{chatarraPageSizes.map(size => <option key={size} value={size}>{size}</option>)}</select>
                </label>
                <button type="button" disabled={balancesState.phase === 'loading' || usedPage <= 1}
                  onClick={() => setUsedPage(value => Math.max(1, value - 1))}>Anterior</button>
                <span className="chat-pg-cur" aria-current="page">{usedPage}</span>
                <button type="button" disabled={balancesState.phase === 'loading' || activePage === null
                  || usedPage * usedPageSize >= activePage.total_used}
                  onClick={() => setUsedPage(value => value + 1)}>Siguiente</button>
              </div>
            </div>
            {renderMovementsTable('used', 'Movimientos de usadas', false)}
          </div>
          {renderFicha()}
          </div>
          </>}
        </section>
      </>}
    </section>
    {correction !== null ? renderCorrectionModal()
      : buyersOpen ? renderBuyersModal() : renderSaleModal()}
  </section>;
}
