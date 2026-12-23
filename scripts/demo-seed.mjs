#!/usr/bin/env node
// Fictional demo dataset for a local trial of Luson.
//
// The script drives the running server over its public HTTP contracts and nothing else: no
// database connection, no migration, no Docker, no repository write. Every document it creates
// is fictional (Bolivian-style names, Bs amounts), it never charges a real customer and it never
// prints, logs or stores a password.
//
// Re-running it is safe: every idempotent document states a deterministic operation/retry key,
// every created record is looked up first, and a phase that already happened is reported as
// `reused` instead of being created a second time.
//
// Usage (credentials are never passed on the command line):
//
//   node scripts/demo-seed.mjs                          # the trial's own accounts file
//   node scripts/demo-seed.mjs --accounts-file <path>    # another accounts document
//   DEMO_WAREHOUSE_PASSWORD=... DEMO_BRANCH_A_PASSWORD=... DEMO_BRANCH_B_PASSWORD=... \
//     node scripts/demo-seed.mjs                        # per-account environment instead of a file
//
// Dependency-free Node ESM: global fetch, node:fs and node:process only.

import { readFile } from 'node:fs/promises'
import process from 'node:process'

const DEFAULT_BASE = 'http://127.0.0.1:8080'
const DEFAULT_ACCOUNTS_FILE = '/home/luis/.local/share/luson-demo/demo-accounts.json'

// The warehouse is location 1 and is never a sale destination. The demo has accounts for
// the first two branches (`SUC 1` and `SUC 2`); every active branch (ids 2..7) receives
// the fictional price list.
const WAREHOUSE = 1
const BRANCH_A = 2
const BRANCH_B = 3
const SALE_BRANCHES = [BRANCH_A, BRANCH_B]
const ACTIVE_BRANCHES = [2, 3, 4, 5, 6, 7]

// A battery price is the same pair in every active branch, strictly below 1000 Bs.
const batteryPrice = (id) => {
  const min = 450 + ((id * 7) % 400)
  return { min: money(min * 100), suggested: money((min + 120) * 100) }
}
// An other product is priced below 1000 Bs as well, on its own deterministic scale.
const productPrice = (id) => {
  const min = 90 + ((id * 13) % 210)
  return { min: money(min * 100), suggested: money((min + 60) * 100) }
}
// The wholesale amount belongs to the battery and is not compared with any branch pair.
const wholesalePrice = (id) => money((380 + ((id * 5) % 120)) * 100)

// Canonical money is always integer cents rendered with exactly two decimals.
function money(cents) {
  const value = BigInt(cents)
  const sign = value < 0n ? '-' : ''
  const absolute = value < 0n ? -value : value
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`
}
function centsOf(text) {
  return BigInt(String(text).replace('.', ''))
}

// ---------------------------------------------------------------------------------------------
// HTTP: one cookie jar per account, one login per account, origin + CSRF on every mutation.
// ---------------------------------------------------------------------------------------------

class CookieJar {
  #cookies = new Map()
  absorb(response) {
    const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
    for (const raw of list) {
      const pair = raw.split(';')[0]
      const index = pair.indexOf('=')
      if (index === -1) continue
      const name = pair.slice(0, index).trim()
      const value = pair.slice(index + 1).trim()
      if (value === '') this.#cookies.delete(name)
      else this.#cookies.set(name, value)
    }
  }
  header() {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }
}

class Client {
  constructor(base, jar, token, identity) {
    this.base = base
    this.jar = jar
    this.token = token
    this.identity = identity
  }

  async #call(method, path, body) {
    if (method !== 'GET' && path.includes('?')) {
      throw new Error(`refusing a mutation with a query string: ${method} ${path}`)
    }
    const headers = {}
    const cookie = this.jar.header()
    if (cookie) headers.cookie = cookie
    let payload
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    if (method !== 'GET') {
      headers.origin = this.base
      headers['x-csrf-token'] = this.token
    }
    const response = await fetch(this.base + path, { method, headers, body: payload })
    this.jar.absorb(response)
    const text = await response.text()
    let json = null
    if (text !== '') {
      try {
        json = JSON.parse(text)
      } catch {
        json = null
      }
    }
    return { status: response.status, json, text }
  }

  get(path) {
    return this.#call('GET', path)
  }
  post(path, body) {
    return this.#call('POST', path, body)
  }
  put(path, body) {
    return this.#call('PUT', path, body)
  }
}

// ok() turns one answer into the payload every phase reads, and names the exact refusal otherwise.
function ok(result, allowed, what) {
  if (!allowed.includes(result.status)) {
    const code = (result.json && (result.json.error ?? result.json.id)) || result.text.slice(0, 200)
    throw new Error(`${what}: HTTP ${result.status} ${code}`)
  }
  return result.json
}

const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000))

async function loginOnce(base, account, jar) {
  const anonymous = await fetch(`${base}/api/auth/session`, { headers: {} })
  jar.absorb(anonymous)
  const pre = await anonymous.json()
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: {
      origin: base,
      'content-type': 'application/json',
      'x-csrf-token': pre.csrf_token,
      cookie: jar.header(),
    },
    body: JSON.stringify({ username: account.username, password: account.password }),
  })
  jar.absorb(login)
  return login
}

async function authenticate(base, account) {
  const jar = new CookieJar()
  let login = await loginOnce(base, account, jar)
  if (login.status === 429) {
    // The server throttles login attempts inside a one minute window. Waiting the window out once
    // is what a repeated demo run needs; a second refusal is a real problem and aborts.
    const wait = Math.min(Math.max(Number(login.headers.get('retry-after')) || 60, 1), 120)
    process.stdout.write(`login of ${account.username} is rate limited: waiting ${wait}s once\n`)
    await sleep(wait)
    login = await loginOnce(base, account, jar)
  }
  const answer = await login.json().catch(() => ({}))
  if (login.status !== 200) {
    throw new Error(`login of ${account.username} refused: HTTP ${login.status} ${answer.error ?? ''}`.trim())
  }
  const session = await fetch(`${base}/api/auth/session`, { headers: { cookie: jar.header() } })
  jar.absorb(session)
  const body = await session.json()
  if (body.authenticated !== true) {
    throw new Error(`session of ${account.username} is not authenticated after login`)
  }
  if (body.identity.must_change_password === true) {
    throw new Error(`account ${account.username} must still change its password: the demo needs a completed session`)
  }
  return new Client(base, jar, body.csrf_token, body.identity)
}

// ---------------------------------------------------------------------------------------------
// Credentials: an accounts file (default path) or the per-account environment. Nothing is echoed.
// ---------------------------------------------------------------------------------------------

// --accounts-file <path> (or DEMO_ACCOUNTS_FILE) names the JSON document with the three demo
// accounts. The default is the trial's own private file; nothing else is ever read for credentials.
function accountsFileFromArgv(argv) {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--accounts-file') {
      if (index + 1 >= argv.length) throw new Error('--accounts-file requires a path')
      return argv[index + 1]
    }
    if (arg.startsWith('--accounts-file=')) return arg.slice('--accounts-file='.length)
  }
  return null
}

async function readAccounts(base) {
  const file = accountsFileFromArgv(process.argv.slice(2)) ?? process.env.DEMO_ACCOUNTS_FILE ?? DEFAULT_ACCOUNTS_FILE
  const fromEnv = () => ({
    warehouse: {
      username: process.env.DEMO_WAREHOUSE_USERNAME ?? 'almacen',
      password: process.env.DEMO_WAREHOUSE_PASSWORD,
    },
    branch_a: {
      username: process.env.DEMO_BRANCH_A_USERNAME ?? 'sucursal_a',
      password: process.env.DEMO_BRANCH_A_PASSWORD,
    },
    branch_b: {
      username: process.env.DEMO_BRANCH_B_USERNAME ?? 'sucursal_b',
      password: process.env.DEMO_BRANCH_B_PASSWORD,
    },
  })

  let document = null
  try {
    document = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    document = null
  }
  if (document && document.accounts) {
    const accounts = {}
    for (const key of ['warehouse', 'branch_a', 'branch_b']) {
      const entry = document.accounts[key]
      if (!entry || typeof entry.username !== 'string' || typeof entry.password !== 'string' || entry.password === '') {
        throw new Error(`accounts file ${file} has no usable ${key} entry`)
      }
      accounts[key] = { username: entry.username, password: entry.password }
    }
    return { accounts, source: file }
  }

  const environment = fromEnv()
  for (const key of ['warehouse', 'branch_a', 'branch_b']) {
    if (!environment[key].password) {
      throw new Error(
        `no credentials: neither ${file} nor the per-account environment is readable ` +
          '(set DEMO_ACCOUNTS_FILE or DEMO_WAREHOUSE_PASSWORD/DEMO_BRANCH_A_PASSWORD/DEMO_BRANCH_B_PASSWORD)',
      )
    }
  }
  return { accounts: environment, source: 'environment' }
}

// ---------------------------------------------------------------------------------------------
// Small helpers shared by the phases.
// ---------------------------------------------------------------------------------------------

// Deterministic idempotency keys: both contracts admit [A-Za-z0-9_-]{16,128}.
const key = (suffix) => `demo-seed-${suffix}`

function formatIds(ids) {
  const sorted = [...new Set(ids)].sort((a, b) => a - b)
  if (sorted.length === 0) return 'none'
  const parts = []
  let start = sorted[0]
  let previous = sorted[0]
  for (const id of sorted.slice(1)) {
    if (id === previous + 1) {
      previous = id
      continue
    }
    parts.push(start === previous ? `${start}` : `${start}-${previous}`)
    start = id
    previous = id
  }
  parts.push(start === previous ? `${start}` : `${start}-${previous}`)
  return parts.join(',')
}

function phase(name, created, reused, ids, extra = '') {
  const counts = `created=${created} reused=${reused}`
  const detail = ids.length > 0 ? ` ids=${formatIds(ids)}` : ''
  process.stdout.write(`phase=${name} ${counts}${detail}${extra === '' ? '' : ` ${extra}`}\n`)
}

// Every battery catalogue entry, in two pages of 50 (the admitted page size).
async function batteryEntries(warehouse) {
  const rows = []
  for (const page of [1, 2]) {
    const answer = ok(
      await warehouse.get(`/api/catalog/prices?kind=battery&page=${page}&page_size=50`),
      [200],
      'GET /api/catalog/prices?kind=battery',
    )
    rows.push(...(answer.rows ?? []))
  }
  if (rows.length === 0) {
    throw new Error('the catalogue served no battery entries: the installation is not initialized')
  }
  return rows
}

// variant id of every catalogue entry, read from the inventory of one location.
async function variantIndex(warehouse, locationID) {
  const items = []
  for (let page = 1; page <= 8; page += 1) {
    const answer = ok(
      await warehouse.get(`/api/inventory?location_id=${locationID}&kind=all&page=${page}&page_size=50`),
      [200],
      `GET /api/inventory?location_id=${locationID}`,
    )
    const pageItems = answer.items ?? []
    items.push(...pageItems)
    if (pageItems.length < 50) break
  }
  const byEntry = new Map()
  const byVariant = new Map()
  for (const item of items) {
    byVariant.set(item.variant_id, item)
    if (!byEntry.has(item.catalog_entry_id)) byEntry.set(item.catalog_entry_id, [])
    byEntry.get(item.catalog_entry_id).push(item.variant_id)
  }
  for (const list of byEntry.values()) list.sort((a, b) => a - b)
  return { items, byEntry, byVariant }
}

function existingAt(index, variantID) {
  const item = index.byVariant.get(variantID)
  return item ? item.existing : 0
}

// ---------------------------------------------------------------------------------------------
// Phase 1: a battery price below 1000 Bs for all 76 batteries, in every active branch.
// ---------------------------------------------------------------------------------------------

async function phaseBatteryPrices(ctx) {
  const entries = await batteryEntries(ctx.warehouse)
  let created = 0
  let reused = 0
  const ids = []
  for (const row of entries) {
    const price = batteryPrice(row.catalog_entry_id)
    const already = ACTIVE_BRANCHES.every((branch) =>
      (row.prices ?? []).some(
        (pair) => pair.branch_location_id === branch && pair.min_price === price.min && pair.suggested_price === price.suggested,
      ),
    )
    ok(
      await ctx.warehouse.put('/api/catalog/prices', {
        catalog_entry_id: row.catalog_entry_id,
        min_price: price.min,
        suggested_price: price.suggested,
        branch_ids: ACTIVE_BRANCHES,
      }),
      [200],
      `PUT /api/catalog/prices (entry ${row.catalog_entry_id})`,
    )
    if (already) reused += 1
    else created += 1
    ids.push(row.catalog_entry_id)
  }
  phase('battery-prices', created, reused, ids, 'branches=2-7 below=1000.00')
  return entries
}

// ---------------------------------------------------------------------------------------------
// Phase 2: other products, with typed fields, and their price in every active branch.
// ---------------------------------------------------------------------------------------------

// Every name is distinct from the five complementary products the real catalog seeds
// (`Agua destilada 1 lts`, `agua destilada 2 lts`, `Agua acidulada 1 lts`, `borne positivo`,
// `borne negativo`), so the demo creates its own product entries instead of reusing them.
const OTHER_PRODUCTS = [
  { name: 'Agua destilada de 1 litro', fields: [{ name: 'volumen', kind: 'number', unit: 'L', number: '1' }] },
  { name: 'Agua acidulada 5 L', fields: [{ name: 'volumen', kind: 'number', unit: 'L', number: '5' }] },
  { name: 'Grasa para bornes 100 g', fields: [{ name: 'peso', kind: 'number', unit: 'g', number: '100' }] },
  { name: 'Limpiador de bornes', fields: [{ name: 'presentacion', kind: 'text', text: 'frasco 500 ml' }] },
]

async function findProduct(warehouse, name) {
  const answer = ok(
    await warehouse.get(`/api/catalog/other-products?page=1&page_size=50&search=${encodeURIComponent(name)}`),
    [200],
    'GET /api/catalog/other-products',
  )
  return (answer.products ?? []).find((product) => product.name.trim().toLowerCase() === name.toLowerCase()) ?? null
}

async function phaseOtherProducts(ctx) {
  let created = 0
  let reused = 0
  const ids = []
  for (const product of OTHER_PRODUCTS) {
    let record = await findProduct(ctx.warehouse, product.name)
    if (record) {
      reused += 1
    } else {
      record = ok(
        await ctx.warehouse.post('/api/catalog/other-products', { name: product.name, fields: product.fields }),
        [201],
        `POST /api/catalog/other-products (${product.name})`,
      )
      created += 1
    }
    ids.push(record.id)
    const price = productPrice(record.id)
    ok(
      await ctx.warehouse.put('/api/catalog/prices', {
        catalog_entry_id: record.id,
        min_price: price.min,
        suggested_price: price.suggested,
        branch_ids: ACTIVE_BRANCHES,
      }),
      [200],
      `PUT /api/catalog/prices (product ${record.id})`,
    )
  }
  phase('other-products', created, reused, ids, 'priced_in=2-7')

  // The variant of every product, read from the inventory listing that carries both kinds.
  const index = await variantIndex(ctx.warehouse, WAREHOUSE)
  const variants = new Map()
  for (const id of ids) {
    const variant = (index.byEntry.get(id) ?? [])[0]
    if (!variant) throw new Error(`product ${id} has no variant in the inventory listing`)
    variants.set(id, variant)
  }
  return { entries: ids, variants }
}

// ---------------------------------------------------------------------------------------------
// Phase 3: two suppliers, each with the offers its own ingress documents use.
// ---------------------------------------------------------------------------------------------

const SUPPLIERS = {
  battery: { name: 'Proveedor Baterías Andinas', contact: '777-12345' },
  other: { name: 'Insumos El Rayo', contact: '777-67890' },
}

async function findSupplier(warehouse, name) {
  const answer = ok(await warehouse.get('/api/suppliers?page=1&page_size=50'), [200], 'GET /api/suppliers')
  return (answer.suppliers ?? []).find((supplier) => supplier.name.trim().toLowerCase() === name.toLowerCase()) ?? null
}

async function phaseSuppliers(ctx, batteryOfferEntries, productEntries) {
  const result = {}
  const ids = []
  let created = 0
  let reused = 0
  for (const [kind, spec] of Object.entries(SUPPLIERS)) {
    let record = await findSupplier(ctx.warehouse, spec.name)
    if (record) {
      reused += 1
    } else {
      record = ok(
        await ctx.warehouse.post('/api/suppliers', { name: spec.name, contact: spec.contact }),
        [201],
        `POST /api/suppliers (${spec.name})`,
      )
      created += 1
    }
    ids.push(record.id)
    result[kind] = record.id
    // The offer set is replaced whole, so writing it again is idempotent.
    ok(
      await ctx.warehouse.put(`/api/suppliers/${record.id}/offers`, {
        catalog_entry_ids: kind === 'battery' ? batteryOfferEntries : productEntries,
      }),
      [200],
      `PUT /api/suppliers/${record.id}/offers`,
    )
  }
  phase('suppliers', created, reused, ids, 'offers=battery,other')
  return result
}

// ---------------------------------------------------------------------------------------------
// Phase 4: five warehouse ingresses (three of batteries, two of other products).
// ---------------------------------------------------------------------------------------------

async function phaseStockEntries(ctx, entryVariants) {
  const docs = [
    { suffix: 'ingress-bat-01', note: 'Remito 0001-000045871', supplier: 'battery', lines: entryVariants.battery[0] },
    { suffix: 'ingress-bat-02', note: 'Remito 0001-000045872', supplier: 'battery', lines: entryVariants.battery[1] },
    { suffix: 'ingress-bat-03', note: 'Remito 0001-000045873', supplier: 'battery', lines: entryVariants.battery[2] },
    { suffix: 'ingress-oth-01', note: 'Remito 0001-000045874', supplier: 'other', lines: entryVariants.other[0] },
    { suffix: 'ingress-oth-02', note: 'Remito 0001-000045875', supplier: 'other', lines: entryVariants.other[1] },
  ]
  const ids = []
  let created = 0
  let reused = 0
  for (const doc of docs) {
    const answer = await ctx.warehouse.post('/api/stock-entries', {
      operation_key: key(doc.suffix),
      supplier_id: ctx.suppliers[doc.supplier],
      note: doc.note,
      lines: doc.lines,
    })
    if (answer.status === 201) created += 1
    else if (answer.status === 200) reused += 1
    else ok(answer, [201, 200], `POST /api/stock-entries (${doc.suffix})`)
    ids.push(answer.json.id)
  }
  phase('stock-entries', created, reused, ids, 'kind=battery,other')
}

// ---------------------------------------------------------------------------------------------
// Transfers: creation, the documented act sequence and the destination's receipt.
// ---------------------------------------------------------------------------------------------

async function driveTransfer(transfer, doc, sessions) {
  const sessionFor = (role) => sessions[doc[role]]
  let record = transfer
  // A direct shipment is authorized and reserved at creation; a branch request waits for the
  // warehouse. Every act below is a documented retry, so re-running it answers the current record.
  for (;;) {
    if (record.status === 'received' || record.status === 'cancelled' || record.status === 'rejected') return record
    if (record.status === 'pending') {
      const actor = sessionFor('approver')
      record = ok(await actor.post(`/api/transfers/${record.id}/approve`, {}), [200], `POST /api/transfers/${record.id}/approve`)
      continue
    }
    if (record.status === 'approved') {
      const actor = sessionFor('origin')
      record = ok(await actor.post(`/api/transfers/${record.id}/dispatch`, {}), [200], `POST /api/transfers/${record.id}/dispatch`)
      continue
    }
    if (record.status === 'in_transit') {
      const actor = sessionFor('destination')
      const items = record.items.map((item) => ({ variant_id: item.variant_id, actual_quantity: item.quantity }))
      record = ok(
        await actor.post(`/api/transfers/${record.id}/receive`, { items }),
        [200],
        `POST /api/transfers/${record.id}/receive`,
      )
      continue
    }
    return record
  }
}

async function phaseTransfers(ctx, batteryVariants, productVariants) {
  const batteryItems = batteryVariants.map((variant) => ({ variant_id: variant, quantity: '3' }))
  const productItems = productVariants.map((variant) => ({ variant_id: variant, quantity: '4' }))
  const productItemsB = productVariants.map((variant) => ({ variant_id: variant, quantity: '3' }))
  const outItems = batteryVariants.map((variant) => ({ variant_id: variant, quantity: '2' }))

  const docs = [
    // direct shipment: the warehouse authorizes and reserves at creation, dispatches and the branch receives
    { suffix: 'transfer-01', kind: 'direct_shipment', counterparty: BRANCH_A, items: productItems, origin: 'warehouse', destination: 'branch_a', approver: 'warehouse' },
    { suffix: 'transfer-02', kind: 'direct_shipment', counterparty: BRANCH_B, items: productItemsB, origin: 'warehouse', destination: 'branch_b', approver: 'warehouse' },
    { suffix: 'transfer-03', kind: 'direct_shipment', counterparty: BRANCH_A, items: batteryItems, origin: 'warehouse', destination: 'branch_a', approver: 'warehouse' },
    // send to warehouse: the branch asks, the warehouse approves, the origin dispatches, the warehouse receives
    { suffix: 'transfer-04', kind: 'send_to_warehouse', counterparty: WAREHOUSE, items: outItems, origin: 'branch_a', destination: 'warehouse', approver: 'warehouse' },
    { suffix: 'transfer-05', kind: 'send_to_warehouse', counterparty: WAREHOUSE, items: outItems, origin: 'branch_b', destination: 'warehouse', approver: 'warehouse' },
  ]

  const ids = []
  let created = 0
  let reused = 0
  for (const doc of docs) {
    const creator = ctx.sessions[doc.kind === 'direct_shipment' ? 'warehouse' : doc.origin]
    const answer = await creator.post('/api/transfers', {
      kind: doc.kind,
      counterparty_location_id: doc.counterparty,
      retry_key: key(doc.suffix),
      items: doc.items,
    })
    if (answer.status === 201) created += 1
    else if (answer.status === 200) reused += 1
    else ok(answer, [201, 200], `POST /api/transfers (${doc.suffix})`)
    const done = await driveTransfer(answer.json, doc, ctx.sessions)
    if (done.status !== 'received') {
      throw new Error(`transfer ${done.id} (${doc.suffix}) ended in ${done.status}, not received`)
    }
    ids.push(done.id)
  }
  phase('transfers', created, reused, ids, 'kind=direct_shipment,send_to_warehouse')
}

// ---------------------------------------------------------------------------------------------
// Phase 5: wholesale businesses, their price list and five wholesale sales.
// ---------------------------------------------------------------------------------------------

const BUSINESSES = [
  { name: 'Negocio Doña Rosa', phone: '700-12345', document: 'NIT 1234567', address: 'Calle Junín 456, Santa Cruz' },
  { name: 'Distribuidora El Sol', phone: '700-67890', document: 'NIT 7654321', address: 'Av. Cristo Redentor 1200' },
]

async function findBusiness(warehouse, name) {
  const answer = ok(
    await warehouse.get(`/api/wholesale/businesses?page=1&page_size=50&search=${encodeURIComponent(name)}`),
    [200],
    'GET /api/wholesale/businesses',
  )
  return (answer.businesses ?? []).find((business) => business.name.trim().toLowerCase() === name.toLowerCase()) ?? null
}

function lineSignature(lines) {
  return lines
    .map((line) => `${line.variant_id}x${line.quantity}`)
    .sort()
    .join(',')
}

async function wholesaleSignatures(warehouse, businessID) {
  const signatures = new Map()
  const answer = ok(
    await warehouse.get(`/api/wholesale/sales?business_id=${businessID}&page=1&page_size=50`),
    [200],
    'GET /api/wholesale/sales',
  )
  for (const sale of answer.sales ?? []) {
    const detail = ok(await warehouse.get(`/api/wholesale/sales/${sale.id}`), [200], `GET /api/wholesale/sales/${sale.id}`)
    signatures.set(lineSignature(detail.lines ?? []), detail)
  }
  return signatures
}

async function phaseWholesale(ctx, batteryEntries, variantIDs) {
  // Two registered businesses, reused by name.
  const businesses = []
  let businessCreated = 0
  let businessReused = 0
  for (const spec of BUSINESSES) {
    let record = await findBusiness(ctx.warehouse, spec.name)
    if (record) businessReused += 1
    else {
      record = ok(await ctx.warehouse.post('/api/wholesale/businesses', spec), [201], `POST /api/wholesale/businesses (${spec.name})`)
      businessCreated += 1
    }
    businesses.push(record)
  }

  // The wholesale amount of every battery this phase sells.
  const entries = batteryEntries.slice(0, 4).map((row) => row.catalog_entry_id)
  for (const entry of entries) {
    ok(
      await ctx.warehouse.put('/api/catalog/wholesale-prices', { catalog_entry_id: entry, price: wholesalePrice(entry) }),
      [200],
      `PUT /api/catalog/wholesale-prices (entry ${entry})`,
    )
  }

  // Five sales: three to the first business, two to the second. Each line total is unique so a
  // re-run recognises its own document by its lines and never creates a second one.
  const [v1, v3, v5, v7] = variantIDs
  const plan = [
    { business: 0, lines: [{ variant_id: v1, quantity: 3 }, { variant_id: v3, quantity: 2 }], paidPart: 2n, note: '' },
    { business: 0, lines: [{ variant_id: v5, quantity: 4 }], paidPart: 1n, note: '' },
    { business: 0, lines: [{ variant_id: v7, quantity: 5 }, { variant_id: v1, quantity: 2 }], paidPart: 1n, note: '' },
    { business: 1, lines: [{ variant_id: v3, quantity: 2 }, { variant_id: v5, quantity: 6 }], paidPart: 2n, note: '' },
    { business: 1, lines: [{ variant_id: v7, quantity: 3 }], paidPart: 3n, note: '' },
  ]

  const ids = []
  let created = 0
  let reused = 0
  for (const [index, sale] of plan.entries()) {
    const business = businesses[sale.business]
    const priceOf = new Map(entries.map((entry, position) => [variantIDs[position], centsOf(wholesalePrice(entry))]))
    const total = sale.lines.reduce((sum, line) => sum + priceOf.get(line.variant_id) * BigInt(line.quantity), 0n)
    const collected = (total * sale.paidPart) / 5n
    const existing = await wholesaleSignatures(ctx.warehouse, business.id)
    const known = existing.get(lineSignature(sale.lines))
    if (known) {
      reused += 1
      ids.push(known.id)
      continue
    }
    const record = ok(
      await ctx.warehouse.post('/api/wholesale/sales', {
        business_id: business.id,
        collected_at_issue: money(collected),
        lines: sale.lines,
      }),
      [201],
      `POST /api/wholesale/sales (${business.name} #${index + 1})`,
    )
    created += 1
    ids.push(record.id)
  }
  phase(
    'wholesale',
    businessCreated + created,
    businessReused + reused,
    ids,
    `businesses=${formatIds(businesses.map((business) => business.id))} sales_created=${created}`,
  )
}

// ---------------------------------------------------------------------------------------------
// Phase 6: ten retail sales in each branch (eight batteries, two product-only).
// ---------------------------------------------------------------------------------------------

const CUSTOMERS = [
  { name: 'Rosa Quispe Mamani', phone: '700-11223', document: 'CI 7845123', address: 'Barrio Los Lotes, Santa Cruz' },
  { name: 'Juan Carlos Flores', phone: '700-22334', document: 'CI 8123456', address: 'Av. Grigotá 780' },
  { name: 'María Elena Vaca', phone: '700-33445', document: 'CI 6543210', address: 'Calle Sucre 210' },
  { name: 'Pedro Mamani Choque', phone: '700-44556', document: 'CI 9012345', address: 'Zona Norte, El Alto' },
  { name: 'Ana Belén Rojas', phone: '700-55667', document: 'CI 7234567', address: '' },
  { name: 'Luis Alberto Chávez', phone: '700-66778', document: 'CI 8456123', address: 'Av. Cristo Redentor 1450' },
  { name: 'Silvia Ortiz Vargas', phone: '700-77889', document: 'CI 5678123', address: 'Barrio Petrolero' },
  { name: 'Jorge Villarroel', phone: '700-88990', document: 'CI 6789234', address: 'Calle Warnes 55' },
  { name: 'Consumidor final', phone: '', document: '', address: '' },
  { name: 'Consumidor final', phone: '', document: '', address: '' },
]

async function branchSales(session) {
  const sales = []
  for (let page = 1; page <= 4; page += 1) {
    const answer = ok(await session.get(`/api/sales?page=${page}&page_size=50`), [200], 'GET /api/sales')
    sales.push(...(answer.sales ?? []))
    if ((answer.sales ?? []).length < 50) break
  }
  const serials = new Set()
  const documents = new Set()
  for (const sale of sales) {
    const detail = ok(await session.get(`/api/sales/${sale.id}`), [200], `GET /api/sales/${sale.id}`)
    for (const line of detail.lines ?? []) {
      for (const unit of line.units ?? []) serials.add(String(unit.serial_number).toUpperCase())
    }
    const document = (detail.customer?.document ?? '').trim().toUpperCase()
    if (document !== '') documents.add(document)
  }
  return { tidings: sales.length, serials, documents }
}

// A settlement of the document: one method, a single method, or cash plus transfer.
function settlement(totalCents, mode) {
  if (mode === 'cash') return [{ method: 'cash', amount: money(totalCents) }]
  if (mode === 'cheque') return [{ method: 'cheque', amount: money(totalCents) }]
  const cash = totalCents / 2n
  return [
    { method: 'cash', amount: money(cash) },
    { method: 'transfer', amount: money(totalCents - cash) },
  ]
}

async function phaseRetailSales(ctx, batteryEntryIDs, productVariants) {
  const water = ctx.products.entries[0]
  const grease = ctx.products.entries[2]
  const cleaner = ctx.products.entries[3]
  const results = []

  for (const [branchIndex, branchID] of SALE_BRANCHES.entries()) {
    const session = ctx.sessions[branchIndex === 0 ? 'branch_a' : 'branch_b']
    const letter = branchIndex === 0 ? 'A' : 'B'
    const inventory = await variantIndex(ctx.warehouse, branchID)
    // Eight batteries this branch can cover right now, in catalogue order.
    const candidates = batteryEntryIDs
      .map((entry) => ({ entry, variant: (inventory.byEntry.get(entry) ?? [])[0] }))
      .filter((candidate) => candidate.variant !== undefined && existingAt(inventory, candidate.variant) >= 2)
      .slice(0, 8)
    if (candidates.length < 8) {
      throw new Error(`branch ${branchID} holds fewer than eight sellable batteries for the demo sales`)
    }

    const plan = []
    for (const [index, candidate] of candidates.entries()) {
      const price = batteryPrice(candidate.entry)
      plan.push({
        marker: `CI-DMO-${letter}-${String(index + 1).padStart(2, '0')}`,
        customer: { ...CUSTOMERS[index], document: `CI-DMO-${letter}-${String(index + 1).padStart(2, '0')}` },
        mode: ['cash', 'cheque', 'mixed', 'cash', 'cheque', 'mixed', 'cash', 'cheque'][index],
        lines: [
          {
            variant_id: candidate.variant,
            quantity: 1,
            unit_price: price.suggested,
            units: [
              {
                serial_number: `DMO-${letter}-${String(index + 1).padStart(4, '0')}`,
                warranty_months: [12, 6, 24, null, 12, null, 6, 24][index],
              },
            ],
          },
        ],
      })
    }
    // Two product-only sales, and the first of them carries the distilled water the trial asks for.
    plan.push({
      marker: `CI-DMO-${letter}-09`,
      customer: { ...CUSTOMERS[8], document: `CI-DMO-${letter}-09` },
      mode: 'cash',
      lines: [
        { variant_id: productVariants.get(water), quantity: 2, unit_price: productPrice(water).suggested, units: [] },
        { variant_id: productVariants.get(cleaner), quantity: 1, unit_price: productPrice(cleaner).suggested, units: [] },
      ],
    })
    plan.push({
      marker: `CI-DMO-${letter}-10`,
      customer: { ...CUSTOMERS[9], document: `CI-DMO-${letter}-10` },
      mode: 'cheque',
      lines: [
        { variant_id: productVariants.get(water), quantity: 1, unit_price: productPrice(water).suggested, units: [] },
        { variant_id: productVariants.get(grease), quantity: 1, unit_price: productPrice(grease).suggested, units: [] },
      ],
    })

    // The branch's own history is what makes a re-run safe: a serial or a marker already sold
    // means the document exists and is not created again.
    const history = await branchSales(session)
    const ids = []
    let created = 0
    let reused = 0
    for (const sale of plan) {
      const serials = sale.lines.flatMap((line) => line.units.map((unit) => unit.serial_number.toUpperCase()))
      const alreadySold = serials.length > 0 && serials.every((serial) => history.serials.has(serial))
      if (alreadySold || history.documents.has(sale.marker)) {
        reused += 1
        continue
      }
      const total = sale.lines.reduce((sum, line) => sum + centsOf(line.unit_price) * BigInt(line.quantity), 0n)
      const record = ok(
        await session.post('/api/sales', {
          payments: settlement(total, sale.mode),
          customer: sale.customer,
          lines: sale.lines,
        }),
        [201],
        `POST /api/sales (${sale.marker})`,
      )
      created += 1
      ids.push(record.sale.id)
    }
    phase(`retail-sales-branch-${branchID}`, created, reused, ids, `serials=DMO-${letter}-*`)
    results.push({ branchID, ids })
  }
  return results
}

// ---------------------------------------------------------------------------------------------
// Phase 7: the two warranty returns over sold serials, and the used-battery pool they need.
// ---------------------------------------------------------------------------------------------

async function warrantyTray(warehouse) {
  const answer = ok(await warehouse.get('/api/warranty-cases'), [200], 'GET /api/warranty-cases')
  return answer.cases ?? []
}

async function warrantyCase(warehouse, id) {
  return ok(await warehouse.get(`/api/warranty-cases/${id}`), [200], `GET /api/warranty-cases/${id}`)
}

// driveCase moves one case along the documented journey until it reaches the state `target`
// describes. Every act is stated only when the case does not hold it yet, so the same call is a
// no-op on a case that already travelled.
async function driveCase(ctx, id, target) {
  const { warehouse } = ctx
  const branch = ctx.sessions[target.branchSession]
  let current = await warrantyCase(warehouse, id)

  const advance = async (phase, factoryCaseNumber, note) => {
    current = ok(
      await (phase === 'at_warehouse' || phase === 'at_factory' ? warehouse : branch).post(
        `/api/warranty-cases/${id}/advance`,
        { phase, factory_case_number: factoryCaseNumber, note },
      ),
      [200],
      `POST /api/warranty-cases/${id}/advance ${phase}`,
    )
  }

  if (target.loan) {
    if ((current.loans ?? []).length === 0) {
      current = ok(
        await branch.post(`/api/warranty-cases/${id}/loans`, {
          model: target.loan.model,
          quantity: target.loan.quantity,
          serial_number: '',
          source_location_id: target.loan.source,
        }),
        [201],
        `POST /api/warranty-cases/${id}/loans`,
      )
    }
  }

  // received -> in_transit -> at_warehouse -> at_factory (the branch, then the warehouse).
  const order = ['in_transit', 'at_warehouse', 'at_factory']
  for (const phase of order) {
    if (current.phase === phase || current.phase === 'resolved' || current.phase === 'closed') continue
    await advance(phase, phase === 'at_factory' ? target.factoryCaseNumber : '', `Demo: ${phase}`)
  }

  if (current.verdict === null || current.verdict === undefined) {
    current = ok(
      await warehouse.post(`/api/warranty-cases/${id}/resolution`, {
        verdict: target.verdict,
        reported_destination: target.destination,
        note: target.resolutionNote,
      }),
      [200],
      `POST /api/warranty-cases/${id}/resolution`,
    )
  }

  const hasEvent = (kind) => (current.events ?? []).some((event) => event.kind === kind)

  if (target.notice && !hasEvent('notice')) {
    current = ok(
      await branch.post(`/api/warranty-cases/${id}/notice`, { note: target.notice }),
      [200],
      `POST /api/warranty-cases/${id}/notice`,
    )
  }
  if (target.release && !hasEvent('release')) {
    current = ok(
      await warehouse.post(`/api/warranty-cases/${id}/release`, { note: target.release }),
      [200],
      `POST /api/warranty-cases/${id}/release`,
    )
  }

  if (target.loanFate) {
    const open = (current.loans ?? []).filter((loan) => loan.fate === 'open')
    for (const loan of open) {
      current = ok(
        await branch.post(`/api/warranty-cases/${id}/loans/${loan.ordinal}/fate`, { fate: target.loanFate }),
        [200],
        `POST /api/warranty-cases/${id}/loans/${loan.ordinal}/fate`,
      )
    }
  }

  if (target.close === 'delivery' && current.phase !== 'closed') {
    current = ok(
      await branch.post(`/api/warranty-cases/${id}/delivery`, { loan_fate: target.deliveryFate, note: target.deliveryNote }),
      [200],
      `POST /api/warranty-cases/${id}/delivery`,
    )
  }
  if (target.close === 'tramo' && current.phase !== 'closed') {
    await advance('closed', '', target.deliveryNote)
  }
  if (target.close && current.phase !== 'closed') {
    throw new Error(`warranty case ${id} did not close: it is at ${current.phase}`)
  }
  return current
}

async function phaseWarranty(ctx, batteryEntries, branchSerials) {
  const tray = await warrantyTray(ctx.warehouse)
  const bySerial = new Map()
  const findings = []
  for (const row of tray) {
    if (row.serial_number) bySerial.set(String(row.serial_number).toUpperCase(), row)
    if (row.origin === 'stock_defect') findings.push(row)
  }

  // The used-battery pool of this installation starts empty, and a loan may only hand over a model
  // the pool already knows and already holds. The documented route that fills it without any money
  // is the factory's refusal of a battery found failed on the shelf: the units of that finding stay
  // in the used pool, at the warehouse, under the catalogue model of the battery. One finding of
  // two units gives both returns the model they lend.
  const seedModelEntry = batteryEntries[0].catalog_entry_id
  const seedModel = String(batteryEntries[0].model).trim().toUpperCase()
  let seed = findings.find((row) => String(row.declared_failure ?? '').includes('DEMO-POOL-SEED')) ?? null
  let seedCreated = 0
  let seedReused = 0
  if (seed) {
    seedReused = 1
  } else {
    const inventory = await variantIndex(ctx.warehouse, BRANCH_A)
    const variant = (inventory.byEntry.get(seedModelEntry) ?? []).find((id) => existingAt(inventory, id) >= 2)
    if (!variant) throw new Error(`branch ${BRANCH_A} has no stock of entry ${seedModelEntry} to write off`)
    seed = ok(
      await ctx.sessions.branch_a.post('/api/warranty-cases/stock-defects', {
        variant_id: variant,
        quantity: 2,
        declared_failure: 'DEMO-POOL-SEED: dos baterías del estante no retienen carga',
        reason: 'Probadas en mostrador y apartadas para la fábrica',
      }),
      [201],
      'POST /api/warranty-cases/stock-defects',
    )
    seedCreated = 1
  }
  await driveCase(ctx, seed.id, {
    branchSession: 'branch_a',
    verdict: 'not_covered',
    destination: 'stock',
    resolutionNote: 'Fábrica no cubre la garantía: las unidades quedan en el pool de usadas',
    factoryCaseNumber: 'FAB-DEMO-0001',
    close: 'tramo',
    deliveryNote: 'Caso cerrado: la fábrica rechazó las unidades del estante',
  })

  // The two returns over sold serials of the branch that sold them.
  const claims = [
    {
      caseKey: 'claim-rejected',
      branchSession: 'branch_a',
      branchID: BRANCH_A,
      serial: branchSerials.branch_a[0],
      declared: 'No arranca el motor en frío',
      verdict: 'not_covered',
      destination: 'scrap',
      resolutionNote: 'Fábrica no cubre: batería dañada por mal uso',
      factoryCaseNumber: 'FAB-DEMO-0002',
      loanFate: 'kept_by_customer',
      close: 'tramo',
      deliveryNote: 'Cliente avisado: la garantía no cubre el daño, conserva la batería de préstamo',
    },
    {
      caseKey: 'claim-repaired',
      branchSession: 'branch_b',
      branchID: BRANCH_B,
      serial: branchSerials.branch_b[0],
      declared: 'Se descarga en pocas horas',
      verdict: 'repaired',
      destination: 'customer',
      resolutionNote: 'Fábrica repara la batería y la devuelve',
      factoryCaseNumber: 'FAB-DEMO-0003',
      notice: 'Cliente avisado: su batería reparada está lista',
      release: 'Unidad reparada devuelta al estante de la sucursal',
      close: 'delivery',
      deliveryFate: 'returned',
      deliveryNote: 'Batería reparada entregada al cliente; el préstamo vuelve a la sucursal',
    },
  ]

  const ids = [seed.id]
  let created = seedCreated
  let reused = seedReused
  for (const claim of claims) {
    let record = bySerial.get(String(claim.serial).toUpperCase()) ?? null
    if (record) {
      reused += 1
    } else {
      record = ok(
        await ctx.sessions[claim.branchSession].post('/api/warranty-cases/claims', {
          serial_number: claim.serial,
          declared_failure: claim.declared,
        }),
        [201],
        `POST /api/warranty-cases/claims (${claim.serial})`,
      )
      created += 1
    }
    await driveCase(ctx, record.id, {
      branchSession: claim.branchSession,
      verdict: claim.verdict,
      destination: claim.destination,
      resolutionNote: claim.resolutionNote,
      factoryCaseNumber: claim.factoryCaseNumber,
      loan: { model: seedModel, quantity: 1, source: WAREHOUSE },
      notice: claim.notice,
      release: claim.release,
      loanFate: claim.loanFate,
      close: claim.close,
      deliveryFate: claim.deliveryFate,
      deliveryNote: claim.deliveryNote,
    })
    ids.push(record.id)
  }
  phase('warranty-cases', created, reused, ids, `pool_model=${seedModel} pool_route=stock_defect_not_covered_stock`)
  return ids
}

// ---------------------------------------------------------------------------------------------
// Phase 8: one settlement of `SUC 1` (branch 2), last, because opening it freezes the branch.
// ---------------------------------------------------------------------------------------------

async function phaseClosing(ctx) {
  const { warehouse } = ctx
  const branch = ctx.sessions.branch_a

  const commission = await warehouse.post(`/api/closings/branches/${BRANCH_A}/commission`, {
    commission_rate_percent: '12.50',
  })
  ok(commission, [200], `POST /api/closings/branches/${BRANCH_A}/commission`)

  const history = ok(
    await warehouse.get(`/api/closings?branch_location_id=${BRANCH_A}&page=1&page_size=10`),
    [200],
    'GET /api/closings',
  )
  const existing = (history.closings ?? []).find((closing) => closing.status === 'closed') ?? null
  if (existing) {
    phase('closing-branch-2', 0, 1, [existing.id], `state=${existing.status} rate=12.50`)
    return existing
  }

  const live = (history.closings ?? [])[0] ?? null
  let closing = live
  let created = 0
  if (!closing) {
    closing = ok(await warehouse.post('/api/closings', { branch_location_id: BRANCH_A }), [201], 'POST /api/closings')
    created = 1
  }

  if (closing.status === 'open' || closing.status === 'rejected') {
    // The sheet opens aligned with the system, so the count states the quantities the cut
    // photographed: a clean count is the truth of the period and moves no stock on acceptance.
    const full = ok(await warehouse.get(`/api/closings/${closing.id}`), [200], `GET /api/closings/${closing.id}`)
    const lines = (full.count_lines ?? []).map((line) => ({
      variant_id: line.variant_id,
      counted_quantity: line.expected_quantity,
    }))
    if (lines.length > 0) {
      ok(await warehouse.post(`/api/closings/${closing.id}/count`, { lines }), [200], `POST /api/closings/${closing.id}/count`)
    }
    // The drawer: the warehouse counted exactly what the period's own ledgers expect, leaves a
    // small float behind and takes the rest.
    ok(
      await warehouse.post(`/api/closings/${closing.id}/cash`, {
        counted_cash: full.expected_cash,
        contributed_cash: '0.00',
        closing_cash: centsOf(full.expected_cash) >= 20000n ? '200.00' : '0.00',
        observation: 'Contado en persona por el Almacén',
      }),
      [200],
      `POST /api/closings/${closing.id}/cash`,
    )
    closing = ok(await warehouse.post(`/api/closings/${closing.id}/propose`), [200], `POST /api/closings/${closing.id}/propose`)
  }

  if (closing.status === 'proposed') {
    closing = ok(
      await branch.post(`/api/closings/${closing.id}/decision`, { decision: 'accepted' }),
      [200],
      `POST /api/closings/${closing.id}/decision`,
    )
  }
  if (closing.status !== 'closed') {
    throw new Error(`settlement ${closing.id} ended in ${closing.status}, not closed`)
  }
  phase(
    'closing-branch-2',
    created,
    1 - created,
    [closing.id],
    `state=${closing.status} rate=${closing.commission_rate_percent} commission=${closing.commission_amount} sales=${closing.sales_total}`,
  )
  return closing
}

// ---------------------------------------------------------------------------------------------
// Verification: independent reads of what the run left behind.
// ---------------------------------------------------------------------------------------------

async function verify(ctx) {
  const { warehouse } = ctx
  const lines = []

  const entries = await batteryEntries(warehouse)
  const unpriced = entries.filter(
    (row) =>
      !ACTIVE_BRANCHES.every((branch) => (row.prices ?? []).some((pair) => pair.branch_location_id === branch)),
  )
  const overLimit = entries.filter((row) =>
    (row.prices ?? []).some((pair) => centsOf(pair.min_price) >= 100000n || centsOf(pair.suggested_price) >= 100000n),
  )
  if (entries.length !== 76) throw new Error(`expected 76 battery entries, the catalogue served ${entries.length}`)
  if (unpriced.length > 0) throw new Error(`${unpriced.length} battery entries have no price in every active branch`)
  if (overLimit.length > 0) throw new Error(`${overLimit.length} battery prices are not below 1000 Bs`)
  lines.push(`verify battery-prices: entries=${entries.length} priced_in_branches=2-7 max_suggested=${entries
    .map((row) => Math.max(...row.prices.map((pair) => Number(pair.suggested_price))))
    .reduce((a, b) => Math.max(a, b), 0).toFixed(2)}`)

  const products = ok(await warehouse.get('/api/catalog/other-products?page=1&page_size=50'), [200], 'GET /api/catalog/other-products')
  const productRows = ok(await warehouse.get('/api/catalog/prices?kind=other&page=1&page_size=50'), [200], 'GET /api/catalog/prices?kind=other')
  // The real catalog seeds five complementary products and the demo creates four more.
  // The ones the demo creates must be priced in every active branch; the seeded ones
  // keep whatever price (or none) the installation gave them.
  const minimumOther = 5 + OTHER_PRODUCTS.length
  if ((products.products ?? []).length < minimumOther) {
    throw new Error(`expected at least ${minimumOther} other products (5 seeded complementary plus ${OTHER_PRODUCTS.length} demo), found ${(products.products ?? []).length}`)
  }
  const productsPriced = (productRows.rows ?? []).filter(
    (row) =>
      ACTIVE_BRANCHES.every((branch) => (row.prices ?? []).some((pair) => pair.branch_location_id === branch)) &&
      (row.prices ?? []).every((pair) => centsOf(pair.suggested_price) < 100000n),
  ).length
  if (productsPriced < OTHER_PRODUCTS.length) {
    throw new Error(`${productsPriced} other products are priced in every active branch below 1000 Bs, expected at least ${OTHER_PRODUCTS.length}`)
  }
  lines.push(`verify other-products: products=${(products.products ?? []).length} priced_in_branches=2-7_below_1000=${productsPriced}`)

  const suppliers = ok(await warehouse.get('/api/suppliers?page=1&page_size=50'), [200], 'GET /api/suppliers')
  lines.push(`verify suppliers: total=${suppliers.total_suppliers} offers=${(suppliers.suppliers ?? []).map((s) => s.offers).join('+')}`)

  const ingresses = ok(await warehouse.get('/api/stock-entries?page=1&page_size=50'), [200], 'GET /api/stock-entries')
  if ((ingresses.total_entries ?? 0) < 5) throw new Error(`expected at least 5 ingress documents, found ${ingresses.total_entries}`)
  lines.push(`verify stock-entries: total=${ingresses.total_entries}`)

  const transfers = ok(await warehouse.get('/api/transfers?page=1&page_size=50&status=all'), [200], 'GET /api/transfers')
  if (Number(transfers.total_count) !== 5) throw new Error(`expected 5 transfers, found ${transfers.total_count}`)
  const received = (transfers.records ?? []).filter((record) => record.status === 'received').length
  if (received !== 5) throw new Error(`${received} of the 5 transfers are not received`)
  lines.push(`verify transfers: total=${transfers.total_count} received=${received}`)

  const wholesale = ok(await warehouse.get('/api/wholesale/sales?page=1&page_size=50'), [200], 'GET /api/wholesale/sales')
  if ((wholesale.total ?? 0) !== 5) throw new Error(`expected 5 wholesale sales, found ${wholesale.total}`)
  lines.push(`verify wholesale-sales: total=${wholesale.total} numbers=${(wholesale.sales ?? []).map((s) => s.number).join(',')}`)

  const retail = []
  for (const [index, branchID] of SALE_BRANCHES.entries()) {
    const session = ctx.sessions[index === 0 ? 'branch_a' : 'branch_b']
    const page = ok(await session.get('/api/sales?page=1&page_size=50'), [200], 'GET /api/sales')
    if ((page.total_sales ?? 0) < 10) throw new Error(`branch ${branchID} holds ${page.total_sales} sales, fewer than ten`)
    const units = (page.sales ?? []).reduce((sum, sale) => sum + sale.units_total, 0)
    const withWarranty = (page.sales ?? []).reduce((sum, sale) => sum + sale.units_with_warranty, 0)
    retail.push(`branch=${branchID} sales=${page.total_sales} units=${units} with_warranty=${withWarranty}`)
  }
  lines.push(`verify retail-sales: ${retail.join(' ')}`)

  const tray = await warrantyTray(warehouse)
  const claimRows = tray.filter((row) => row.origin === 'warranty_claim')
  const defectRows = tray.filter((row) => row.origin === 'stock_defect')
  // The tray publishes the header and the act that closed the case, never the verdict: the
  // verdict of each return is read from its own document.
  const claims = []
  for (const row of claimRows) claims.push(await warrantyCase(warehouse, row.id))
  const rejected = claims.filter((claim) => claim.verdict === 'not_covered')
  const repaired = claims.filter((claim) => claim.verdict === 'repaired' || claim.verdict === 'replaced')
  if (claimRows.length !== 2) throw new Error(`expected the 2 warranty returns, found ${claimRows.length} claims`)
  if (rejected.length !== 1) throw new Error(`expected one rejected claim, found ${rejected.length}`)
  if (repaired.length !== 1) throw new Error(`expected one accepted claim, found ${repaired.length}`)
  if (repaired[0].phase !== 'closed') throw new Error(`the accepted claim is ${repaired[0].phase}, not closed`)
  if (repaired[0].reported_destination !== 'customer') {
    throw new Error(`the accepted claim states ${repaired[0].reported_destination}, not the client`)
  }
  lines.push(
    `verify warranty-cases: claims=${claimRows.length} stock_defects=${defectRows.length} ` +
      `rejected=${rejected[0].case_number}/${rejected[0].verdict}/${rejected[0].phase} ` +
      `accepted=${repaired[0].case_number}/${repaired[0].verdict}/${repaired[0].phase}`,
  )

  const used = ok(await warehouse.get('/api/warranty-cases/used-stock'), [200], 'GET /api/warranty-cases/used-stock')
  lines.push(`verify used-stock: rows=${(used.stock ?? []).length} ${(used.stock ?? []).map((row) => `loc${row.location_id}:${row.model}:available=${row.available}`).join(' ')}`)

  const closings = ok(
    await warehouse.get(`/api/closings?branch_location_id=${BRANCH_A}&page=1&page_size=10`),
    [200],
    'GET /api/closings',
  )
  if ((closings.total_closings ?? 0) !== 1) throw new Error(`expected one settlement of branch 2, found ${closings.total_closings}`)
  const settlement = (closings.closings ?? [])[0]
  if (settlement.status !== 'closed') throw new Error(`the settlement is ${settlement.status}, not closed`)
  lines.push(
    `verify closings: total=${closings.total_closings} id=${settlement.id} state=${settlement.status} ` +
      `rate=${settlement.commission_rate_percent} commission=${settlement.commission_amount} sales=${settlement.sales_total}`,
  )

  for (const line of lines) process.stdout.write(`${line}\n`)
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------

async function main() {
  const base = (process.env.DEMO_BASE_URL ?? DEFAULT_BASE).replace(/\/$/, '')
  const { accounts, source } = await readAccounts(base)

  const sessions = {}
  for (const key of ['warehouse', 'branch_a', 'branch_b']) {
    sessions[key] = await authenticate(base, accounts[key])
  }
  process.stdout.write(
    `credentials: read from ${source} (warehouse=${sessions.warehouse.identity.username}, ` +
      `branch_a=${sessions.branch_a.identity.username}, branch_b=${sessions.branch_b.identity.username})\n`,
  )
  process.stdout.write(
    `sessions: warehouse=${sessions.warehouse.identity.account_id}@${sessions.warehouse.identity.location.id} ` +
      `branch_a=${sessions.branch_a.identity.account_id}@${sessions.branch_a.identity.location.id} ` +
      `branch_b=${sessions.branch_b.identity.account_id}@${sessions.branch_b.identity.location.id}\n`,
  )

  const ctx = { base, sessions, warehouse: sessions.warehouse }

  // A live settlement freezes its branch, so a previous run that stopped in the middle of the
  // closing left nothing else able to happen. Finish that settlement first and the dataset then
  // proceeds exactly as on a clean run.
  const live = ok(
    await ctx.warehouse.get(`/api/closings?branch_location_id=${BRANCH_A}&page=1&page_size=10`),
    [200],
    'GET /api/closings',
  )
  if ((live.closings ?? []).some((closing) => closing.status !== 'closed')) {
    process.stdout.write('closing: a live settlement was found and is driven to its closure first\n')
    await phaseClosing(ctx)
  }

  const entries = await phaseBatteryPrices(ctx)
  const batteryEntryIDs = entries.map((row) => row.catalog_entry_id)
  const products = await phaseOtherProducts(ctx)
  ctx.products = products

  // The battery entries the ingresses use, and the variants of every line they carry.
  const batteryIngressEntries = batteryEntryIDs.slice(0, 9)
  ctx.suppliers = await phaseSuppliers(ctx, batteryIngressEntries, products.entries)

  const index = await variantIndex(ctx.warehouse, WAREHOUSE)
  const variantOf = (entry) => (index.byEntry.get(entry) ?? [])[0]
  const entryVariants = {
    battery: [
      batteryIngressEntries.slice(0, 3).map((entry) => ({ variant_id: variantOf(entry), quantity: 8 + (entry * 3) % 17 })),
      batteryIngressEntries.slice(3, 6).map((entry) => ({ variant_id: variantOf(entry), quantity: 8 + (entry * 5) % 17 })),
      batteryIngressEntries.slice(6, 9).map((entry) => ({ variant_id: variantOf(entry), quantity: 8 + (entry * 7) % 17 })),
    ],
    other: [
      [
        { variant_id: products.variants.get(products.entries[0]), quantity: 10 },
        { variant_id: products.variants.get(products.entries[1]), quantity: 8 },
      ],
      [
        { variant_id: products.variants.get(products.entries[2]), quantity: 12 },
        { variant_id: products.variants.get(products.entries[3]), quantity: 9 },
      ],
    ],
  }
  await phaseStockEntries(ctx, entryVariants)

  // The batteries the transfers move: the L variant of the first four catalogue entries.
  const transferVariants = batteryIngressEntries.slice(0, 4).map(variantOf)
  const productVariants = [
    products.variants.get(products.entries[0]),
    products.variants.get(products.entries[1]),
    products.variants.get(products.entries[2]),
    products.variants.get(products.entries[3]),
  ]
  await phaseTransfers(ctx, transferVariants, productVariants)

  await phaseWholesale(ctx, entries, transferVariants)

  const retail = await phaseRetailSales(ctx, batteryEntryIDs, products.variants)

  // The serials the two returns claim are the ones each branch sold in this run.
  const branchSerials = { branch_a: [], branch_b: [] }
  for (const [index, branchID] of SALE_BRANCHES.entries()) {
    const session = ctx.sessions[index === 0 ? 'branch_a' : 'branch_b']
    const page = ok(await session.get('/api/sales?page=1&page_size=50'), [200], 'GET /api/sales')
    const prefix = branchID === BRANCH_A ? 'DMO-A-' : 'DMO-B-'
    const target = branchID === BRANCH_A ? branchSerials.branch_a : branchSerials.branch_b
    for (const sale of page.sales ?? []) {
      const detail = ok(await session.get(`/api/sales/${sale.id}`), [200], `GET /api/sales/${sale.id}`)
      for (const line of detail.lines ?? []) {
        for (const unit of line.units ?? []) {
          // A claim needs a serial sold with a term; the units without one would be refused.
          if (String(unit.serial_number).startsWith(prefix) && unit.warranty_months !== null) target.push(unit.serial_number)
        }
      }
    }
  }
  if (branchSerials.branch_a.length === 0 || branchSerials.branch_b.length === 0) {
    throw new Error('no demo serial was sold with a warranty, so the returns have nothing to claim')
  }
  await phaseWarranty(ctx, entries, branchSerials)

  await phaseClosing(ctx)
  await verify(ctx)
  process.stdout.write(`retail documents: ${retail.map((entry) => entry.branchID).join(',')}\n`)
}

main().catch((error) => {
  process.stderr.write(`demo-seed failed: ${error.message}\n`)
  if (error.stack && process.env.DEMO_DEBUG === '1') process.stderr.write(`${error.stack}\n`)
  process.exit(1)
})
