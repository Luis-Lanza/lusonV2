import { spawn } from 'node:child_process';

/**
 * La siembra de los dos fondos de una sucursal (S8, S10).
 *
 * El producto dejó de ofrecer la carga de fondos: la ruta de administración que la cargaba ya no se sirve
 * (responde el `404 not_found` de la casa) y la pantalla de Administración no la ofrece, porque una
 * sucursal nace en `0,00` y su dinero entra desde su propia caja (el movimiento `aporte`) y desde sus
 * cierres. Cuatro arneses de otras verticales —compras, rendiciones, garantías y el libro— siguen
 * necesitando un saldo de fondo de compras antes de armar una compra, y el único camino que queda en el
 * producto es un cierre entero, que es un ciclo de dos roles y no un paso de armado.
 *
 * Por eso este fixture siembra las mismas filas auditadas que aquel acto escribía —el `aporte` del cajón
 * y el `aporte` del fondo de compras, los dos firmados por la cuenta del Almacén— llamando a la función
 * SQL `load_branch_funds(branch_id, opening_cash, purchase_fund, actor_account_id)` de la migración 054
 * dentro del PostgreSQL de la corrida. La base sigue siendo la única fuente de verdad y la siembra pasa
 * por las mismas guardas que el acto pasaba: la cuenta del Almacén, la sucursal viva y la sucursal sin
 * rendición abierta (`assert_load_of_branch_funds`).
 *
 * Nada de este módulo lo importa el producto (`apps/web/src`): es utillaje de la suite, nunca una puerta
 * trasera de la aplicación.
 */

/**
 * Las tres variables con las que `scripts/test-e2e.sh` presenta la base que él mismo creó al suite. Una
 * corrida contra un servidor iniciado por fuera de ese script tiene que declararlas.
 */
export const fixtureVariables = Object.freeze({
  container: 'LUSON_E2E_PG_CONTAINER',
  user: 'LUSON_E2E_PG_USER',
  database: 'LUSON_E2E_PG_DATABASE',
});

/**
 * Falta una variable del fixture: el arnés no puede sembrar los fondos de una sucursal contra un servidor
 * que no arrancó `scripts/test-e2e.sh`. La siembra nunca se saltea en silencio y nunca vuelve por la ruta
 * HTTP que el producto retiró.
 */
export class MissingFixtureVariable extends Error {
  constructor(name: string) {
    super(`${name} no está definida: el arnés no puede sembrar los fondos de una sucursal contra un `
      + 'servidor que no arrancó scripts/test-e2e.sh. Ese script exporta '
      + `${fixtureVariables.container}, ${fixtureVariables.user} y ${fixtureVariables.database} para la `
      + 'base que él mismo creó; una corrida contra otro servidor tiene que declararlas.');
    this.name = 'MissingFixtureVariable';
  }
}

/**
 * La sucursal tiene una rendición abierta y su caja está congelada (`assert_branch_not_frozen`,
 * SQLSTATE `LC001`). Es un estado real del producto y no un fallo del arnés: quien la reciba decide si se
 * conforma con los hechos que ya hay.
 */
export class BranchFrozen extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BranchFrozen';
  }
}

/** Lo que la siembra escribe: los dos montos canónicos y la cuenta del Almacén que los firma. */
export interface BranchFunds {
  /** La ubicación de la sucursal, que es su `locationId` en las sesiones de la suite. */
  readonly branchId: number;
  /** El monto del cajón operativo, en la forma canónica del contrato (`"0.00"`). */
  readonly openingCash: string;
  /** El monto del fondo de compras, en la forma canónica del contrato (`"200000.00"`). */
  readonly purchaseFund: string;
  /** La cuenta que firma el acto: la del Almacén, la única que la guarda admite. */
  readonly actorAccountId: number;
}

/** Un monto canónico del contrato: dos decimales, sin signo. */
const canonicalAmount = /^\d{1,12}\.\d{2}$/;

interface Finished {
  readonly status: number;
  readonly stderr: string;
  readonly failure: string;
}

/** La variable de entorno del fixture, o la excepción que nombra la que falta. */
function fixtureInput(name: string): string {
  const value = process.env[name]?.trim() ?? '';
  if (value === '') throw new MissingFixtureVariable(name);
  return value;
}

/** El literal SQL de un monto: el contrato ya lo publica canónico y acá se rehúsa cualquier otra forma. */
function amountLiteral(field: string, value: string): string {
  if (!canonicalAmount.test(value)) {
    throw new Error(`los fondos de la sucursal se siembran con un monto canónico de dos decimales, `
      + `no con "${value}" (${field})`);
  }
  return `'${value}'`;
}

/** El literal SQL de un entero dentro del rango de la columna, o la excepción que lo nombra. */
function integerLiteral(field: string, value: number, min: number, max: number): string {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${field} tiene que ser un entero entre ${min} y ${max}, no ${value}`);
  }
  return String(value);
}

/** `docker` sin shell: los argumentos van tal cual y nada del comando se interpola en una línea de texto. */
function docker(args: readonly string[]): Promise<Finished> {
  return new Promise(resolve => {
    const child = spawn('docker', [...args], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => { stderr += chunk; });
    child.on('error', error => resolve({ status: -1, stderr, failure: error.message }));
    child.on('close', (status, signal) => resolve({
      status: status ?? -1, stderr,
      failure: status === null ? `docker exec terminó por la señal ${signal ?? 'desconocida'}` : '',
    }));
  });
}

/** La línea del rechazo de PostgreSQL, que es lo único de su salida que el arnés tiene que leer. */
function refusal(stderr: string): string {
  const line = stderr.split('\n').find(entry => entry.trimStart().startsWith('ERROR:'));
  return (line ?? stderr).trim();
}

/**
 * Siembra los dos fondos de una sucursal con la función SQL del acto, dentro del contenedor de la base de
 * la corrida. Resuelve sin valor cuando el acto quedó aplicado —el equivalente del `204` que el servidor
 * respondía— y lanza `BranchFrozen` cuando la sucursal está congelada; cualquier otra negativa es un fallo
 * del arnés y se lanza con la salida de PostgreSQL y el comando exacto.
 */
export async function seedBranchFunds(funds: BranchFunds): Promise<void> {
  const container = fixtureInput(fixtureVariables.container);
  const user = fixtureInput(fixtureVariables.user);
  const database = fixtureInput(fixtureVariables.database);
  const branch = integerLiteral('branchId', funds.branchId, 2, 32767);
  const opening = amountLiteral('openingCash', funds.openingCash);
  const purchase = amountLiteral('purchaseFund', funds.purchaseFund);
  const actor = integerLiteral('actorAccountId', funds.actorAccountId, 1, 2147483647);
  const statement = `SELECT load_branch_funds(${branch}::smallint, ${opening}::numeric, `
    + `${purchase}::numeric, ${actor}::integer)`;
  // `VERBOSITY=verbose` hace que PostgreSQL publique el SQLSTATE antes del mensaje, que es lo que distingue
  // una sucursal congelada (`LC001`) de cualquier otra negativa sin depender del texto del mensaje.
  const args = ['exec', '-i', container, 'psql', '-U', user, '-d', database,
    '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-c', statement];
  const finished = await docker(args);
  if (finished.status === 0) return;
  const output = finished.stderr.trim();
  if (/LC001:/.test(output) || /open account settlement/i.test(output)) {
    throw new BranchFrozen(`la sucursal ${branch} tiene una rendición abierta: ${refusal(output)}`);
  }
  throw new Error(`docker ${args.join(' ')} respondió ${finished.status}`
    + `${finished.failure === '' ? '' : ` (${finished.failure})`}: ${output || 'sin salida'}`);
}
