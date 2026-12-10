// El fixture con el que las verticales siembran los dos fondos de una sucursal
// (`apps/web/e2e/fixtures/branch-funds.ts`, S8 y S10 de odd/tasks/admin-branches-without-funds.md).
//
// Lo que se prueba acá es la negativa, no la siembra: cuando falta una de las tres variables con las que
// `scripts/test-e2e.sh` presenta su contenedor, el arnés tiene que fallar en voz alta y nombrar la que
// falta en vez de saltear la siembra —o, peor, de volver por la ruta HTTP que el producto retiró—. Por eso
// este caso no necesita docker: la excepción se lanza antes de ejecutar nada.
//
// Se ejecuta con `node --test apps/web/e2e/*.test.mjs` (el `npm run test:r05` del manifiesto web y el paso
// de `.github/workflows/verify.yml`), que corre sin argumentos y sin base de datos.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MissingFixtureVariable, fixtureVariables, seedBranchFunds,
} from './fixtures/branch-funds.ts';

const names = [fixtureVariables.container, fixtureVariables.user, fixtureVariables.database];

/** Una siembra válida: lo único que falta es la variable que cada caso retira. */
const funds = () => ({
  branchId: 2, openingCash: '0.00', purchaseFund: '200000.00', actorAccountId: 1,
});

/** Guarda las tres variables y devuelve cómo dejarlas como estaban. */
function snapshot() {
  const saved = new Map(names.map(name => [name, process.env[name]]));
  return () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

test('sin una de sus variables el fixture falla en voz alta y la nombra', async t => {
  for (const missing of names) {
    await t.test(`sin ${missing}`, async () => {
      const restore = snapshot();
      try {
        // Las otras dos quedan presentes: así la excepción nombra exactamente la que falta y ninguna
        // validación posterior —ni un `docker exec`— llega a ejecutarse.
        for (const name of names) process.env[name] = 'presente';
        delete process.env[missing];
        const error = await seedBranchFunds(funds()).then(() => null, cause => cause);
        assert.ok(error instanceof MissingFixtureVariable,
          `esperaba MissingFixtureVariable, llegó ${error}`);
        assert.match(error.message, new RegExp(missing));
        assert.match(error.message, /no puede sembrar/);
        for (const name of names) {
          if (name !== missing) assert.match(error.message, new RegExp(name));
        }
      } finally {
        restore();
      }
    });
  }
});

test('sin ninguna de las tres, el fixture no saltea la siembra', async () => {
  const restore = snapshot();
  try {
    for (const name of names) delete process.env[name];
    const error = await seedBranchFunds(funds()).then(() => null, cause => cause);
    assert.ok(error instanceof MissingFixtureVariable);
    assert.match(error.message, new RegExp(fixtureVariables.container));
  } finally {
    restore();
  }
});
