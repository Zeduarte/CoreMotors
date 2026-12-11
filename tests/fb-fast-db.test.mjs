// Partilhas Fast no servidor: estado ↔ linhas e só as diferenças a gravar.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLoader } from './support/load-ts.mjs';

const load = createLoader();
const ff = load('src/lib/fb-fast.ts');
const db = load('src/lib/fb-fast-db.ts');

const A = '88888888-8888-4888-8888-888888888888';
const B = '99999999-9999-4999-8999-999999999999';
const AD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RUN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SCH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const JOIN = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const prefs = { selectedProfileId: A, selectedAdId: AD, lastFbUserId: '111' };
const entry = (n) => ({ groupKey: `nome:g${n}`, groupName: `G${n}`, groupUrl: null, status: 'confirmed', reason: '', at: `2026-12-10T10:0${n}:00.000Z` });

function sample() {
  return ff.parseFastState(JSON.stringify({
    profiles: [
      { id: A, label: 'Stand', email: '', fbName: 'Core Mjd', fbUserId: '111', createdAt: '2026-12-01T00:00:00.000Z', joinKeywords: 'carros', joinMax: 4 },
      { id: B, label: 'Pessoal', email: 'p@x.pt', fbName: '', fbUserId: null, createdAt: '2026-12-02T00:00:00.000Z' },
    ],
    selectedProfileId: A,
    ads: [{ id: AD, url: 'https://www.facebook.com/marketplace/item/1', name: 'BMW', price: 18500, type: 'car', createdAt: '2026-12-03T00:00:00.000Z', profileId: A, batchSize: 3 }],
    selectedAdId: AD,
    accounts: { 111: { groups: [{ name: 'G1' }, { name: 'G2', kind: 'general' }, { name: 'G3' }], excluded: ['nome:g3'], readAt: '2026-12-04T00:00:00.000Z' } },
    lastFbUserId: '111',
    runs: { [AD]: { id: RUN, number: 1, adId: AD, adName: 'BMW', adUrl: 'https://www.facebook.com/marketplace/item/1', adType: 'car', fbUserId: '111', startedAt: '2026-12-10T10:00:00.000Z', endedAt: null, entries: [entry(1)] } },
    joins: [{ id: JOIN, key: 'g9', name: 'G9', url: 'https://www.facebook.com/groups/9', query: 'carros', status: 'joined', reason: '', at: '2026-12-09T00:00:00.000Z', fbUserId: '111' }],
    schedules: [{ id: SCH, kind: 'share', adId: AD, at: '12:00', weekdays: [1, 2], enabled: true, lastRunAt: null, limit: 5, profileId: A }],
  }));
}

test('estado → linhas → estado fica igual', () => {
  const s = sample();
  const rows = db.rowsFromState(s);
  assert.equal(rows.accounts.length, 2);
  assert.deepEqual(rows.groups.map((g) => [g.key, g.position, g.excluded, g.kind]), [['nome:g1', 1, false, null], ['nome:g2', 2, false, 'general'], ['nome:g3', 3, true, null]]);
  assert.equal(rows.runs[0].account_id, A);
  assert.equal(rows.joins[0].account_id, A);
  // O Postgres devolve as datas com «+00:00» e o preço como texto.
  const fromDb = JSON.parse(JSON.stringify(rows));
  fromDb.ads[0].price = '18500.00';
  fromDb.accounts[0].created_at = '2026-12-01 00:00:00+00';
  const back = db.stateFromRows(fromDb, prefs);
  assert.deepEqual(back, s);
  assert.deepEqual(db.diffRows(rows, db.rowsFromState(back)), [], 'nada a gravar');
});

test('servidor vazio: sem contas (não inventa a «Conta principal»)', () => {
  const s = db.stateFromRows(db.EMPTY_ROWS, { selectedProfileId: null, selectedAdId: null, lastFbUserId: '5' });
  assert.deepEqual(s.profiles, []);
  assert.equal(s.lastFbUserId, '5');
});

test('grupos tratados acrescentam-se à execução sem a reescrever', () => {
  const s = sample();
  const before = db.rowsFromState(s);
  const run = s.runs[AD];
  const after = db.rowsFromState({ ...s, runs: { [AD]: { ...run, entries: [...run.entries, entry(2), entry(3)] } } });
  assert.deepEqual(JSON.parse(JSON.stringify(db.diffRows(before, after))), [{ kind: 'append', runId: RUN, entries: [entry(2), entry(3)] }]);

  // Fechar a execução muda só o fim (sem tocar na lista).
  const closed = db.rowsFromState(ff.archiveRun(s, AD, new Date('2026-12-10T12:00:00Z')));
  assert.deepEqual(JSON.parse(JSON.stringify(db.diffRows(before, closed))), [{ kind: 'update', table: 'fb_fast_runs', id: RUN, patch: { ended_at: '2026-12-10T12:00:00.000Z' } }]);
});

test('só as linhas que mudaram; o que se apaga vem no fim, ao contrário das chaves', () => {
  const s = sample();
  const before = db.rowsFromState(s);
  let next = ff.updateAccount(s, '111', (a) => ({ ...a, groups: a.groups.map((g) => (g.key === 'nome:g1' ? { ...g, kind: 'car' } : g)) }));
  let ops = JSON.parse(JSON.stringify(db.diffRows(before, db.rowsFromState(next))));
  assert.equal(ops.length, 1);
  assert.equal(ops[0].table, 'fb_fast_groups');
  assert.deepEqual(ops[0].rows.map((r) => r.key), ['nome:g1']);

  next = ff.removeProfile(s, A);
  ops = db.diffRows(before, db.rowsFromState(next)).map((o) => `${o.kind}:${o.table ?? ''}`);
  assert.deepEqual(ops, ['upsert:fb_fast_accounts', 'delete:fb_fast_schedules', 'delete:fb_fast_runs', 'deleteGroups:', 'delete:fb_fast_ads', 'delete:fb_fast_accounts']);
  // As adesões não se apagam (o servidor guarda o histórico todo).
  assert.deepEqual(db.diffRows(before, db.rowsFromState({ ...s, joins: [] })), []);
});

test('importar do browser: a «Conta principal» e ids antigos ganham ids novos, com as referências certas', () => {
  const old = ff.parseFastState(JSON.stringify({
    ads: [{ id: 'antigo-1', url: 'https://www.facebook.com/marketplace/item/1', name: 'BMW', type: 'car' }],
    lastFbUserId: '111',
    runs: { 'antigo-1': { id: 'run-x', number: 1, adId: 'antigo-1', adName: 'BMW', adUrl: 'https://www.facebook.com/marketplace/item/1', startedAt: '2026-12-10T10:00:00Z', entries: [] } },
    joins: [{ key: 'g', name: 'G', url: 'https://www.facebook.com/groups/1', status: 'joined', at: '2026-12-09T00:00:00Z' }],
  }));
  assert.equal(old.profiles[0].id, ff.DEFAULT_PROFILE_ID);
  let n = 100;
  const fresh = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const s = db.prepareImport(old, fresh);
  const pid = s.profiles[0].id;
  assert.notEqual(pid, ff.DEFAULT_PROFILE_ID);
  assert.ok(db.isUuid(s.ads[0].id));
  assert.equal(s.ads[0].profileId, pid);
  assert.equal(s.selectedProfileId, pid);
  const run = Object.values(s.runs)[0];
  assert.equal(run.adId, s.ads[0].id);
  assert.ok(db.isUuid(run.id));
  assert.ok(db.isUuid(s.joins[0].id));
  const rows = db.rowsFromState(s);
  assert.equal(rows.ads.length, 1);
  assert.equal(rows.runs.length, 1);
  assert.equal(rows.joins.length, 1);
});

test('trabalhador: livre ao fim de 3 minutos sem sinal de vida', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  assert.equal(db.activeWorker({ chrome: 'x', at: '2026-12-10T11:58:30Z' }, now)?.chrome, 'x');
  assert.equal(db.activeWorker({ chrome: 'x', at: '2026-12-10T11:56:00Z' }, now), null);
  assert.equal(db.activeWorker(null, now), null);
});
