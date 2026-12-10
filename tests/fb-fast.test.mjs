// Partilhas → Fast: que grupos servem a cada anúncio (carro só em carros, mota
// só em motas), os lotes de cada execução, o histórico guardado no browser e a
// extensão Fast (só obedece a sites autorizados e só abre o Facebook).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createLoader } from './support/load-ts.mjs';

const load = createLoader();
const ff = load('src/lib/fb-fast.ts');

const g = (name, key = name) => ({ key, name, url: null });
const groups = [
  g('Carros usados Porto', 'c1'),
  g('Motas e Scooters Norte', 'm1'),
  g('Marketplace Portugal, Compra & Venda', 'v1'),
  g('Auto - Compra & Vendas ou Troca de carros e motas', 'b1'),
  g('Amigos de Braga', 's1'),
  g('Peças auto usadas', 'p1'),
  g('Clássicos portugueses', 'k1'),
  g('Venda de Bilhetes Lisboa', 'o1'),
  g('AUTOMÓVEIS SANTO TIRSO', 'c2'),
  g('MOTOS PORTUGAL', 'm2'),
];

test('tipo do grupo pelo nome', () => {
  assert.equal(ff.fastGroupKind('Carros usados Porto'), 'car');
  assert.equal(ff.fastGroupKind('MOTOS PORTUGAL'), 'moto');
  assert.equal(ff.fastGroupKind('Auto - Compra & Vendas ou Troca de carros e motas'), 'both');
  assert.equal(ff.fastGroupKind('Marketplace Portugal'), 'general');
  assert.equal(ff.fastGroupKind('Amigos de Braga'), 'untyped');
  assert.equal(ff.fastGroupKind('Venda de Bilhetes Lisboa'), 'other');
});

test('carro nunca em grupos de motas, mota nunca em grupos de carros', () => {
  const all = { dedicated: true, general: true, untyped: true, classic: true, parts: true };
  const car = ff.eligibleGroups(groups, 'car', all, new Set()).map((x) => x.key);
  const moto = ff.eligibleGroups(groups, 'motorcycle', all, new Set()).map((x) => x.key);
  assert.ok(!car.includes('m1') && !car.includes('m2'));
  assert.ok(!moto.includes('c1') && !moto.includes('c2'));
  assert.ok(car.includes('b1') && moto.includes('b1'), 'carros e motas serve aos dois');
  assert.ok(!car.includes('o1') && !moto.includes('o1'), 'outros artigos nunca');
});

test('filtros por omissão: dedicados + gerais', () => {
  const car = ff.eligibleGroups(groups, 'car', ff.DEFAULT_FAST_FILTERS, new Set()).map((x) => x.key);
  assert.deepEqual(car, ['c1', 'v1', 'b1', 'c2']);
  const moto = ff.eligibleGroups(groups, 'motorcycle', ff.DEFAULT_FAST_FILTERS, new Set()).map((x) => x.key);
  assert.deepEqual(moto, ['m1', 'v1', 'b1', 'm2']);
  const onlyGeneral = { ...ff.DEFAULT_FAST_FILTERS, dedicated: false };
  assert.deepEqual(ff.eligibleGroups(groups, 'car', onlyGeneral, new Set()).map((x) => x.key), ['v1']);
  assert.deepEqual(ff.eligibleGroups(groups, 'car', ff.DEFAULT_FAST_FILTERS, new Set(['v1'])).map((x) => x.key), ['c1', 'b1', 'c2']);
});

test('lotes: o seguinte salta os já tratados; limite e atenção voltam a ser tentados', () => {
  const run = { entries: [] };
  assert.deepEqual(ff.nextBatch(groups, 'car', ff.DEFAULT_FAST_FILTERS, new Set(), run, 2).map((x) => x.key), ['c1', 'v1']);
  run.entries.push({ groupKey: 'c1', status: 'confirmed' }, { groupKey: 'v1', status: 'rate_limited' });
  assert.deepEqual(ff.nextBatch(groups, 'car', ff.DEFAULT_FAST_FILTERS, new Set(), run, 2).map((x) => x.key), ['v1', 'b1']);
  run.entries.push({ groupKey: 'v1', status: 'failed' }, { groupKey: 'b1', status: 'pending' }, { groupKey: 'c2', status: 'uncertain' });
  assert.deepEqual(ff.nextBatch(groups, 'car', ff.DEFAULT_FAST_FILTERS, new Set(), run, 5), []);
});

test('pára com limite/erro e com dois «por confirmar» seguidos', () => {
  assert.equal(ff.shouldStop({ status: 'uncertain', stop: true }, null), false);
  assert.equal(ff.shouldStop({ status: 'uncertain', stop: true }, 'uncertain'), true);
  assert.equal(ff.shouldStop({ status: 'rate_limited', stop: true }, 'confirmed'), true);
  assert.equal(ff.shouldStop({ status: 'confirmed', stop: false }, null), false);
});

test('valor escrito à mão', () => {
  assert.equal(ff.parsePrice('12.500 €'), 12500);
  assert.equal(ff.parsePrice(''), null);
  assert.equal(ff.parsePrice('abc'), null);
});

test('estado guardado: limpa o inválido e o histórico recebe a execução', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(ff.parseFastState('{lixo'))), JSON.parse(JSON.stringify(ff.EMPTY_FAST_STATE)));
  const ad = { id: 'a1', url: 'https://www.facebook.com/marketplace/item/1', name: 'BMW', price: 1000, type: 'car', createdAt: '2026-12-10T10:00:00Z' };
  const bad = { id: 'a2', url: 'https://evil.example/x', name: 'X', type: 'car' };
  const run = {
    id: 'r1', number: 1, adId: 'a1', adName: 'BMW', adUrl: ad.url, adType: 'car', startedAt: '2026-12-10T10:00:00Z', endedAt: null,
    entries: [{ groupKey: 'c1', groupName: 'Carros', groupUrl: null, status: 'confirmed', reason: '', at: '2026-12-10T10:01:00Z' }, { groupKey: 'x', groupName: 'X', status: 'nope' }],
  };
  const s = ff.parseFastState(JSON.stringify({ ads: [ad, bad], selectedAdId: 'a1', current: run, batchSize: 999 }));
  assert.equal(s.ads.length, 1);
  assert.equal(s.batchSize, ff.MAX_BATCH);
  assert.equal(s.current.entries.length, 1);
  assert.equal(ff.nextRunNumber(s), 2);

  const archived = ff.archiveCurrent(s, new Date('2026-12-10T11:00:00Z'));
  assert.equal(archived.current, null);
  assert.equal(archived.history.length, 1);
  assert.equal(archived.history[0].endedAt, '2026-12-10T11:00:00.000Z');
  assert.equal(ff.nextRunNumber(archived), 2);
  // Uma execução vazia não vai para o histórico.
  const empty = ff.archiveCurrent({ ...archived, current: { ...run, id: 'r2', number: 2, entries: [] } }, new Date());
  assert.equal(empty.history.length, 1);
});

// ---------------------------------------------------------------------------
// Extensão Fast
// ---------------------------------------------------------------------------

async function bootFast({ origins = [] } = {}) {
  const listeners = [];
  const windows = [];
  const store = { origins };
  const event = () => ({ addListener() {}, removeListener() {} });
  const chrome = {
    runtime: { id: 'ext', getManifest: () => ({ version: '0.1.0' }), onMessage: { addListener: (fn) => listeners.push(fn) } },
    storage: { local: { get: async (k) => (k in store ? { [k]: store[k] } : {}), set: async (v) => Object.assign(store, v) } },
    cookies: { get: async ({ name }) => (name === 'c_user' ? { value: '123' } : null) },
    windows: { create: async (o) => { windows.push(o.url); throw new Error('stop'); } },
    tabs: { onUpdated: event(), onRemoved: event(), get: async () => ({}), update: async () => {} },
    scripting: { executeScript: async () => [] },
  };
  vm.runInNewContext(await readFile('extension-fast/background.js', 'utf8'), { chrome, URL, setTimeout, clearTimeout, console });
  const send = (msg, origin) =>
    new Promise((resolve) => listeners[0](msg, { id: 'ext', tab: { id: 1 }, origin, url: `${origin}/admin/partilhas/fast` }, (r) => resolve(JSON.parse(JSON.stringify(r)))));
  return { send, windows };
}

await test('extensão Fast: só sites autorizados e só links do Facebook', async () => {
  const site = 'https://coremotors.example';
  const off = await bootFast();
  assert.deepEqual(await off.send({ type: 'hello' }, site), { ok: true, result: { version: '0.1.0', paired: false, fbUserId: null } });
  assert.equal((await off.send({ type: 'share', payload: {} }, site)).code, 'not_paired');

  const on = await bootFast({ origins: [site] });
  assert.equal((await on.send({ type: 'hello' }, site)).result.fbUserId, '123');
  const r = await on.send({ type: 'share', payload: { adUrl: 'https://evil.example/x', groupName: 'G' } }, site);
  assert.equal(r.result.status, 'failed');
  assert.equal(on.windows.length, 0);
  assert.equal((await on.send({ type: 'setSchedules', payload: {} }, site)).error, 'Pedido desconhecido.');
});

test('a ponte Fast usa mensagens próprias (não colide com a extensão Low)', async () => {
  const fast = await readFile('extension-fast/bridge.js', 'utf8');
  assert.match(fast, /coremotors-fast-page/);
  assert.doesNotMatch(fast, /coremotors-partilhas-page/);
  const manifest = JSON.parse(await readFile('extension-fast/manifest.json', 'utf8'));
  assert.equal(manifest.name, 'CoreMotors Partilhas Fast');
});
