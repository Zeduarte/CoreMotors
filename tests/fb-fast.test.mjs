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

const F = (o = {}) => ({ ...JSON.parse(JSON.stringify(ff.DEFAULT_FAST_FILTERS)), ...o });
const adCar = { id: 'a1', url: 'https://www.facebook.com/marketplace/item/1', name: 'BMW', price: 1000, type: 'car', createdAt: '2026-12-10T10:00:00Z', filters: F(), batchSize: 3 };

test('estado antigo (uma execução, filtros gerais) passa para um separador por anúncio', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(ff.parseFastState('{lixo'))), JSON.parse(JSON.stringify(ff.EMPTY_FAST_STATE)));
  const old = {
    ads: [{ id: 'a1', url: adCar.url, name: 'BMW', price: 1000, type: 'car' }, { id: 'a2', url: 'https://evil.example/x', name: 'X', type: 'car' }],
    selectedAdId: 'a1',
    filters: { general: false },
    batchSize: 999,
    current: {
      id: 'r1', number: 1, adId: 'a1', adName: 'BMW', adUrl: adCar.url, adType: 'car', startedAt: '2026-12-10T10:00:00Z', endedAt: null,
      entries: [{ groupKey: 'c1', groupName: 'Carros', groupUrl: null, status: 'confirmed', reason: '', at: '2026-12-10T10:01:00Z' }, { groupKey: 'x', groupName: 'X', status: 'nope' }],
    },
  };
  const s = ff.parseFastState(JSON.stringify(old));
  assert.equal(s.ads.length, 1);
  assert.equal(s.ads[0].batchSize, ff.MAX_BATCH);
  assert.equal(s.ads[0].filters.general, false);
  assert.equal(s.ads[0].filters.dedicated, true);
  assert.equal(s.runs.a1.entries.length, 1);
  assert.equal(ff.nextRunNumber(s, 'a1'), 2);
  assert.equal(ff.nextRunNumber(s, 'outro'), 1, 'cada anúncio conta as suas execuções');
});

test('começar de novo: a execução do anúncio vai para o histórico; vazia só se apaga', () => {
  const run = { id: 'r1', number: 1, adId: 'a1', adName: 'BMW', adUrl: adCar.url, adType: 'car', startedAt: '2026-12-10T10:00:00Z', endedAt: null,
    entries: [{ groupKey: 'c1', groupName: 'Carros', groupUrl: null, status: 'confirmed', reason: '', at: '2026-12-10T10:01:00Z' }] };
  const s = { ...ff.EMPTY_FAST_STATE, ads: [adCar], runs: { a1: run } };
  const archived = ff.archiveRun(s, 'a1', new Date('2026-12-10T11:00:00Z'));
  assert.equal(archived.runs.a1, undefined);
  assert.equal(archived.history[0].endedAt, '2026-12-10T11:00:00.000Z');
  assert.equal(ff.nextRunNumber(archived, 'a1'), 2);
  const empty = ff.archiveRun({ ...archived, runs: { a1: { ...run, id: 'r2', number: 2, entries: [] } } }, 'a1', new Date());
  assert.equal(empty.history.length, 1);
  assert.equal(empty.runs.a1, undefined);
});

test('apagar uma execução do histórico: só essa sai; a execução em curso fica', () => {
  const mk = (id, number) => ({ id, number, adId: 'a1', adName: 'BMW', adUrl: adCar.url, adType: 'car', startedAt: '2026-12-10T10:00:00Z', endedAt: '2026-12-10T11:00:00Z',
    entries: [{ groupKey: 'c1', groupName: 'Carros', groupUrl: null, status: 'confirmed', reason: '', at: '2026-12-10T10:01:00Z' }] });
  const cur = { ...mk('r3', 3), endedAt: null };
  const s = { ...ff.EMPTY_FAST_STATE, ads: [adCar], runs: { a1: cur }, history: [mk('r2', 2), mk('r1', 1)] };
  const out = ff.deleteHistoryRun(s, 'r2');
  assert.deepEqual(out.history.map((r) => r.id), ['r1']);
  assert.equal(out.runs.a1.id, 'r3');
  assert.equal(ff.deleteHistoryRun(s, 'r3').history.length, 2, 'a execução em curso não está no histórico');
});

test('análise: por anúncio e geral (publicadas, hoje, sucesso, por dia)', () => {
  const at = '2026-12-10T10:01:00Z';
  const e = (groupKey, status, when = at) => ({ groupKey, groupName: groupKey, groupUrl: null, status, reason: '', at: when });
  const run = (id, entries) => ({ id, number: 1, adId: 'a1', adName: 'BMW', adUrl: adCar.url, adType: 'car', startedAt: at, endedAt: null, entries });
  const account = { id: '123', groups, excluded: [], readAt: null };
  const s = {
    ...ff.EMPTY_FAST_STATE,
    ads: [adCar],
    accounts: { 123: account },
    runs: { a1: run('r2', [e('c1', 'confirmed'), e('v1', 'failed')]) },
    history: [run('r1', [e('c1', 'confirmed', '2026-12-08T10:00:00Z'), e('b1', 'pending', '2026-12-08T10:05:00Z')])],
    joins: [{ key: 'g', name: 'G', url: 'https://www.facebook.com/groups/g/', query: 'carros', status: 'joined', reason: '', at }],
  };
  const st = ff.adStats(s, adCar, account);
  assert.equal(st.published, 3);
  assert.equal(st.reached, 2, 'c1 conta uma vez');
  assert.equal(st.eligible, 4);
  assert.equal(st.failed, 1);
  const ov = ff.overview(s, account, new Date('2026-12-10T20:00:00Z'));
  assert.equal(ov.groups, groups.length);
  assert.equal(ov.published, 3);
  assert.equal(ov.today, 1);
  assert.equal(ov.successRate, 75);
  assert.equal(ov.joined, 1);
  assert.equal(ov.perDay.length, 14);
  assert.equal(ov.perDay.at(-1).published, 1);
  assert.equal(ov.perDay.at(-3).published, 2);
});

test('aderir: um grupo onde entrou passa para o fim da lista da conta', () => {
  const list = ff.mergePickerGroups([], [{ name: 'Carros usados Porto' }], new Date()).groups;
  const after = ff.addJoinedGroup(list, { key: 'n1', name: 'Carros usados Lisboa', url: 'https://www.facebook.com/groups/n1/', status: 'joined' });
  assert.deepEqual(after.map((g) => g.name), ['Carros usados Porto', 'Carros usados Lisboa'], 'vai para o fim');
  assert.equal(ff.addJoinedGroup(list, { key: 'n9', name: 'X', url: 'https://www.facebook.com/groups/n9/', status: 'requested' }).length, 1);
});

test('lista da janela de partilha: os novos vão para o fim, a ordem nunca muda', () => {
  const t = new Date('2026-12-11T10:00:00Z');
  const first = ff.mergePickerGroups([], [{ name: 'Feira de Vendas', privacy: 'public' }, { name: 'Auto PT Vendas' }, { name: 'auto pt vendas' }, { name: 'x' }], t);
  assert.deepEqual(first.groups.map((g) => g.name), ['Feira de Vendas', 'Auto PT Vendas']);
  assert.equal(first.added, 2);
  // O Facebook reordenou a janela (grupos usados há pouco sobem): a lista guardada não muda.
  const again = ff.mergePickerGroups(first.groups, [{ name: 'Compra e venda' }, { name: 'Auto PT Vendas', url: 'https://www.facebook.com/groups/77/' }, { name: 'Feira de Vendas' }], t);
  assert.deepEqual(again.groups.map((g) => g.name), ['Feira de Vendas', 'Auto PT Vendas', 'Compra e venda']);
  assert.equal(again.added, 1);
  assert.equal(again.groups[1].url, 'https://www.facebook.com/groups/77/');
});

test('categoria à mão manda sobre a do nome', () => {
  const [g] = ff.mergePickerGroups([], [{ name: 'Vendas do Aço' }], new Date()).groups;
  assert.equal(ff.effectiveKind(g), 'general');
  assert.equal(ff.effectiveKind({ ...g, kind: 'moto' }), 'moto');
  assert.deepEqual(ff.eligibleGroups([{ ...g, kind: 'moto' }], 'car', ff.DEFAULT_FAST_FILTERS, new Set()), []);
});

test('continuar e horários: segue depois do último; no fim recomeça do início', () => {
  const list = ff.mergePickerGroups([], ['Carros 1', 'Carros 2', 'Carros 3', 'Carros 4', 'Motas 5'].map((name) => ({ name })), new Date()).groups;
  const account = { id: '1', groups: list, excluded: [], readAt: null };
  const ad = { ...adCar, filters: F() };
  const run = { entries: [] };
  const take = (n) => {
    const b = ff.nextBatch(account.groups, 'car', ad.filters, new Set(), run, n);
    for (const g of b) run.entries.push({ groupKey: g.key, status: 'confirmed' });
    return b.map((g) => g.name);
  };
  assert.deepEqual(take(2), ['Carros 1', 'Carros 2'], '12:00');
  assert.deepEqual(take(2), ['Carros 3', 'Carros 4'], '12:10: os seguintes, nunca os anteriores');
  assert.equal(ff.cycleFinished(account, ad, run), true, 'a mota nunca entra; acabou a lista');
  assert.deepEqual(ff.nextBatch(account.groups, 'car', ad.filters, new Set(), null, 2).map((g) => g.name), ['Carros 1', 'Carros 2'], 'execução nova: do início');
});

test('horários: só os válidos; partilhar exige um anúncio que exista', () => {
  const id = '33333333-3333-4333-8333-333333333333';
  const s = ff.parseFastState(JSON.stringify({
    ads: [adCar],
    schedules: [
      { id, kind: 'share', adId: 'a1', at: '21:00', weekdays: [1, 3], enabled: true, limit: 7 },
      { id: '44444444-4444-4444-8444-444444444444', kind: 'share', adId: 'nao-existe', at: '21:00', weekdays: [1] },
      { id: '55555555-5555-4555-8555-555555555555', kind: 'join', at: '25:00', weekdays: [1] },
      { id: 'curto', kind: 'join', at: '09:00', weekdays: [1] },
    ],
  }));
  assert.deepEqual(s.schedules.map((x) => x.id), [id]);
  assert.equal(s.schedules[0].limit, 7);
  assert.deepEqual(JSON.parse(JSON.stringify(ff.schedulesForExtension(s.schedules))), [{ id, at: '21:00', weekdays: [1, 3], enabled: true }]);
});

test('contas: os dados de antes ficam numa «Conta principal» com a conta do Facebook vista', () => {
  const s = ff.parseFastState(JSON.stringify({
    ads: [adCar],
    lastFbUserId: '123',
    accounts: { 123: { groups: [{ name: 'Carros usados Porto' }] } },
    joins: [{ key: 'j1', name: 'G', url: 'https://www.facebook.com/groups/1', status: 'joined', at: '2026-12-10T10:00:00Z' }],
    schedules: [
      { id: '33333333-3333-4333-8333-333333333333', kind: 'share', adId: 'a1', at: '12:00', weekdays: [1] },
      { id: '77777777-7777-4777-8777-777777777777', kind: 'join', at: '13:00', weekdays: [1] },
    ],
  }));
  assert.equal(s.profiles.length, 1);
  const p = s.profiles[0];
  assert.equal(p.id, ff.DEFAULT_PROFILE_ID);
  assert.equal(p.fbUserId, '123');
  assert.equal(s.selectedProfileId, p.id);
  assert.equal(s.ads[0].profileId, p.id);
  assert.deepEqual(s.schedules.map((x) => x.profileId), [p.id, p.id]);
  assert.equal(s.joins[0].fbUserId, '123');
  assert.deepEqual(ff.parseFastState(JSON.stringify(s)), s, 'lido de novo fica igual');
  assert.deepEqual(ff.parseFastState('{}').profiles, [], 'sem dados não cria conta');
});

test('contas: cada uma vê só os seus anúncios, horários e adesões; apagar uma não toca nas outras', () => {
  const A = '88888888-8888-4888-8888-888888888888';
  const B = '99999999-9999-4999-8999-999999999999';
  const prof = (id, fb) => ({ id, label: id.slice(0, 1), email: '', fbUserId: fb, createdAt: '2026-12-01T00:00:00Z' });
  const run = (id, adId, fb) => ({ id, number: 1, adId, adName: 'x', adUrl: adCar.url, adType: 'car', fbUserId: fb, startedAt: '2026-12-10T10:00:00Z', endedAt: null,
    entries: [{ groupKey: 'c1', groupName: 'Carros', groupUrl: null, status: 'confirmed', reason: '', at: '2026-12-10T10:01:00Z' }] });
  let s = {
    ...ff.EMPTY_FAST_STATE,
    profiles: [prof(A, '111'), prof(B, null)],
    selectedProfileId: A,
    ads: [{ ...adCar, id: 'a1', profileId: A }, { ...adCar, id: 'b1', profileId: B }],
    selectedAdId: 'b1',
    runs: { a1: run('r1', 'a1', '111'), b1: run('r2', 'b1', null) },
    joins: [{ key: 'j', name: 'G', url: 'https://www.facebook.com/groups/1', query: '', status: 'joined', reason: '', at: '2026-12-10T10:00:00Z', fbUserId: '111' }],
    schedules: [
      { id: '33333333-3333-4333-8333-333333333333', kind: 'share', adId: 'a1', at: '12:00', weekdays: [1], enabled: true, lastRunAt: null, limit: 5, profileId: A },
      { id: '44444444-4444-4444-8444-444444444444', kind: 'join', adId: null, at: '13:00', weekdays: [1], enabled: true, lastRunAt: null, limit: 5, profileId: B },
    ],
  };
  const a = ff.scopeToProfile(s, A);
  assert.deepEqual(a.ads.map((x) => x.id), ['a1']);
  assert.equal(a.selectedAdId, 'a1', 'o anúncio aberto de outra conta passa para o primeiro desta');
  assert.deepEqual(Object.keys(a.runs), ['a1']);
  assert.equal(a.schedules.length, 1);
  assert.equal(a.joins.length, 1);
  const b = ff.scopeToProfile(s, B);
  assert.deepEqual(b.ads.map((x) => x.id), ['b1']);
  assert.equal(b.joins.length, 0);

  assert.equal(ff.bindProfile(s, B, '111'), s, 'uma conta do Facebook não fica em dois perfis');
  s = ff.bindProfile(s, B, '222');
  assert.equal(ff.profileOf(s, B).fbUserId, '222');

  const gone = ff.removeProfile(s, A);
  assert.deepEqual(gone.profiles.map((p) => p.id), [B]);
  assert.equal(gone.selectedProfileId, B);
  assert.deepEqual(gone.ads.map((x) => x.id), ['b1']);
  assert.deepEqual(Object.keys(gone.runs), ['b1']);
  assert.deepEqual(gone.schedules.map((x) => x.profileId), [B]);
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
    storage: {
      local: {
        get: async (keys) => {
          const out = {};
          for (const k of Array.isArray(keys) ? keys : [keys]) if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
          return out;
        },
        set: async (v) => Object.assign(store, JSON.parse(JSON.stringify(v))),
      },
    },
    cookies: { get: async ({ name }) => (name === 'c_user' ? { value: '123' } : null) },
    windows: { create: async (o) => { windows.push(o.url); throw new Error('stop'); } },
    tabs: { onUpdated: event(), onRemoved: event(), get: async () => ({}), update: async () => {} },
    scripting: { executeScript: async () => [] },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  const ctx = { chrome, URL, setTimeout, clearTimeout, console, Intl, Date };
  vm.runInNewContext(await readFile('extension-fast/background.js', 'utf8'), ctx);
  const send = (msg, origin) =>
    new Promise((resolve) => listeners[0](msg, { id: 'ext', tab: { id: 1 }, origin, url: `${origin}/admin/partilhas/fast` }, (r) => resolve(JSON.parse(JSON.stringify(r)))));
  return { send, windows, store, ctx };
}

await test('extensão Fast: só sites autorizados e só links do Facebook', async () => {
  const site = 'https://coremotors.example';
  const off = await bootFast();
  assert.deepEqual(await off.send({ type: 'hello' }, site), { ok: true, result: { version: '0.1.0', paired: false, fbUserId: null, logins: [], sessions: [] } });
  assert.equal((await off.send({ type: 'share', payload: {} }, site)).code, 'not_paired');

  const on = await bootFast({ origins: [site] });
  assert.equal((await on.send({ type: 'hello' }, site)).result.fbUserId, '123');
  const r = await on.send({ type: 'share', payload: { adUrl: 'https://evil.example/x', groupName: 'G' } }, site);
  assert.equal(r.result.status, 'failed');
  assert.equal(on.windows.length, 0);
  assert.equal((await on.send({ type: 'outro' }, site)).error, 'Pedido desconhecido.');
  assert.equal((await on.send({ type: 'joinFirst', payload: { query: 'x' } }, site)).ok, false, 'palavra-chave inválida');
  // Os pedidos do modo antigo já não existem.
  for (const type of ['joinGroup', 'searchGroups', 'readGroups'])
    assert.equal((await on.send({ type }, site)).error, 'Pedido desconhecido.');
});

await test('extensão Fast: guarda os horários e abre a página Fast à hora certa', async () => {
  const site = 'https://coremotors.example';
  const sid = '22222222-2222-4222-8222-222222222222';
  const opened = [];
  const ext = await bootFast({ origins: [site] });
  ext.ctx.chrome.tabs.create = async (o) => opened.push(o.url);
  const r = await ext.send({ type: 'setSchedules', payload: { items: [{ id: sid, at: '18:00', weekdays: [0, 1, 2, 3, 4, 5, 6], enabled: true }, { id: 'lixo', at: '99:00', weekdays: [] }] } }, site);
  assert.equal(r.result.saved, 1);
  ext.ctx.lisbonNow = () => ({ weekday: 3, minutes: 18 * 60 + 5, day: '2026-12-10' });
  vm.runInNewContext('lisbonNow = globalThis.lisbonNow', ext.ctx);
  await vm.runInNewContext('tick()', ext.ctx);
  assert.deepEqual(opened, [`${site}/admin/partilhas/fast?auto=${sid}`]);
  await vm.runInNewContext('tick()', ext.ctx);
  assert.equal(opened.length, 1, 'uma vez por dia');
});

await test('extensão Fast: o login fica só na extensão; a página só vê que existe', async () => {
  const site = 'https://coremotors.example';
  const pid = '66666666-6666-4666-8666-666666666666';
  const off = await bootFast();
  assert.equal((await off.send({ type: 'saveLogin', payload: { profileId: pid, email: 'a@b.pt', password: 'x' } }, site)).code, 'not_paired');
  assert.equal(off.store.logins, undefined);

  const ext = await bootFast({ origins: [site] });
  assert.equal((await ext.send({ type: 'saveLogin', payload: { profileId: 'curto', email: 'a@b.pt', password: 'x' } }, site)).ok, false);
  assert.equal((await ext.send({ type: 'saveLogin', payload: { profileId: pid, email: 'a@b.pt', password: 'segredo' } }, site)).ok, true);
  assert.equal(ext.store.logins[pid].password, 'segredo');
  const hello = await ext.send({ type: 'hello' }, site);
  assert.deepEqual(hello.result.logins, [pid]);
  assert.doesNotMatch(JSON.stringify(hello), /segredo|a@b\.pt/);
  await ext.send({ type: 'forgetLogin', payload: { profileId: pid, fbUserId: null } }, site);
  assert.deepEqual(ext.store.logins, {});
});

await test('extensão Fast: mudar de conta repõe a sessão guardada e guarda a da conta que sai', async () => {
  const site = 'https://coremotors.example';
  const pid = '66666666-6666-4666-8666-666666666666';
  const ext = await bootFast({ origins: [site] });
  const jar = new Map([
    ['c_user', { name: 'c_user', value: '111', domain: '.facebook.com', path: '/', hostOnly: false }],
    ['xs', { name: 'xs', value: 'sessaoA', domain: '.facebook.com', path: '/', hostOnly: false }],
    ['datr', { name: 'datr', value: 'aparelho', domain: '.facebook.com', path: '/', hostOnly: false }],
  ]);
  const c = ext.ctx.chrome;
  c.cookies.get = async ({ name }) => jar.get(name) ?? null;
  c.cookies.getAll = async () => [...jar.values()];
  c.cookies.remove = async ({ name }) => jar.delete(name);
  c.cookies.set = async (d) => jar.set(d.name, { ...d, domain: d.domain ?? 'www.facebook.com' });
  c.windows.create = async () => ({ id: 1, tabs: [{ id: 7 }] });
  c.tabs.get = async () => ({ id: 7, status: 'complete', url: 'https://www.facebook.com/' });
  ext.store.sessions = { 222: [
    { name: 'c_user', value: '222', domain: '.facebook.com', path: '/', hostOnly: false },
    { name: 'xs', value: 'sessaoB', domain: '.facebook.com', path: '/', hostOnly: false },
  ] };

  // Já na conta certa: nada muda.
  assert.deepEqual((await ext.send({ type: 'switchAccount', payload: { profileId: pid, fbUserId: '111', known: ['111'] } }, site)).result, { fbUserId: '111', how: 'already' });
  // Sem login nem sessão da conta pedida: recusa, sem sair da atual.
  const none = await ext.send({ type: 'switchAccount', payload: { profileId: pid, fbUserId: '333', known: [] } }, site);
  assert.match(none.error, /login guardado/);
  assert.equal(jar.get('c_user').value, '111');

  const r = await ext.send({ type: 'switchAccount', payload: { profileId: pid, fbUserId: '222', known: ['111', '222'] } }, site);
  assert.deepEqual(r.result, { fbUserId: '222', how: 'session' });
  assert.equal(jar.get('c_user').value, '222');
  assert.equal(jar.get('datr').value, 'aparelho', 'o cookie do aparelho fica');
  assert.deepEqual(ext.store.sessions['111'].map((x) => x.value).sort(), ['111', 'sessaoA']);
});

// --- Partilhar remotamente ---------------------------------------------------

const KEY = '77777777-7777-4777-8777-777777777777';
const REQ = '12121212-1212-4212-8212-121212121212';

/** A extensão com a base de dados de cada site imitada: `pending[url]` = o pedido à espera. */
async function bootRemote(origins) {
  const ext = await bootFast({ origins });
  const calls = [];
  const opened = [];
  const closed = [];
  const pending = {};
  const session = {};
  const tabs = new Set();
  const c = ext.ctx.chrome;
  c.storage.session = {
    get: async (k) => (k in session ? { [k]: JSON.parse(JSON.stringify(session[k])) } : {}),
    set: async (v) => Object.assign(session, JSON.parse(JSON.stringify(v))),
  };
  c.storage.local.remove = async (k) => delete ext.store[k];
  c.tabs.create = async (o) => { opened.push(o); const id = 100 + opened.length; tabs.add(id); return { id }; };
  c.tabs.get = async (id) => { if (!tabs.has(id)) throw new Error('no tab'); return { id }; };
  c.tabs.remove = async (id) => { closed.push(id); tabs.delete(id); };
  ext.ctx.AbortSignal = AbortSignal;
  ext.ctx.fetch = async (url, init) => {
    calls.push({ url, init });
    const site = Object.keys(pending).find((u) => url.startsWith(u));
    return { ok: true, json: async () => (site ? pending[site] : null) };
  };
  const tick = () => vm.runInNewContext('tick()', ext.ctx);
  return { ...ext, calls, opened, closed, pending, tabs, tick };
}

await test('extensão Fast: pergunta se há pedidos do telemóvel e abre a página em segundo plano', async () => {
  const site = 'https://coremotors.example';
  const url = 'https://a.supabase.co';
  const ext = await bootRemote([site]);
  await ext.tick();
  assert.equal(ext.calls.length, 0, 'sem chave não pergunta a ninguém');
  assert.equal((await ext.send({ type: 'setRemote', payload: { url, anonKey: 'publica', key: KEY } }, site)).ok, true);
  await ext.tick();
  assert.equal(ext.calls[0].url, `${url}/rest/v1/rpc/fb_fast_remote_ping`);
  assert.equal(ext.calls[0].init.headers.apikey, 'publica');
  assert.deepEqual(JSON.parse(ext.calls[0].init.body), { p_key: KEY });
  assert.equal(ext.opened.length, 0, 'nada pedido');

  ext.pending[url] = REQ;
  await ext.tick();
  assert.deepEqual(JSON.parse(JSON.stringify(ext.opened)), [{ url: `${site}/admin/partilhas/fast?remoto=${REQ}`, active: false }]);
  await ext.tick();
  assert.equal(ext.opened.length, 1, 'com o separador ainda aberto (ex.: no login) não abre outro');
});

await test('extensão Fast: no fim fecha só o separador que abriu para o pedido', async () => {
  const site = 'https://coremotors.example';
  const url = 'https://a.supabase.co';
  const ext = await bootRemote([site]);
  await ext.send({ type: 'setRemote', payload: { url, anonKey: 'publica', key: KEY } }, site);
  assert.equal((await ext.send({ type: 'autoDone' }, site)).result.closed, false, 'o separador do utilizador fica');
  ext.pending[url] = REQ;
  await ext.tick();
  // bootFast manda as mensagens do separador 1: passa a ser esse o que foi aberto.
  const tabs = await ext.ctx.chrome.storage.session.get('remoteTabs');
  tabs.remoteTabs[site].tabId = 1;
  await ext.ctx.chrome.storage.session.set(tabs);
  assert.equal((await ext.send({ type: 'autoDone' }, site)).result.closed, true);
});

await test('extensão Fast: os pedidos de cada site ficam à parte; um site desautorizado deixa de contar', async () => {
  const a = 'https://coremotors.example';
  const b = 'https://supermotas.example';
  const ext = await bootRemote([a, b]);
  await ext.send({ type: 'setRemote', payload: { url: 'https://a.supabase.co', anonKey: 'x', key: KEY } }, a);
  await ext.send({ type: 'setRemote', payload: { url: 'https://b.supabase.co', anonKey: 'y', key: KEY } }, b);
  ext.pending['https://b.supabase.co'] = REQ;
  await ext.tick();
  assert.equal(ext.calls.length, 2, 'dá sinal de vida nos dois');
  assert.equal(ext.opened[0].url, `${b}/admin/partilhas/fast?remoto=${REQ}`);
  ext.store.origins = [a];
  ext.calls.length = 0;
  await ext.tick();
  assert.deepEqual(ext.calls.map((c) => c.url.slice(0, 21)), ['https://a.supabase.co']);
});

await test('extensão Fast: recusa chaves e endereços inválidos, e sem rede não faz nada', async () => {
  const site = 'https://coremotors.example';
  const ext = await bootRemote([site]);
  for (const payload of [
    { url: 'http://evil.example', anonKey: 'x', key: KEY },
    { url: 'https://a.supabase.co', anonKey: 'x', key: 'curta' },
    { url: 'lixo', anonKey: 'x', key: KEY },
    { url: 'https://a.supabase.co', anonKey: '', key: KEY },
  ])
    assert.equal((await ext.send({ type: 'setRemote', payload }, site)).ok, false, JSON.stringify(payload));
  await ext.send({ type: 'setRemote', payload: { url: 'https://a.supabase.co', anonKey: 'x', key: KEY } }, site);
  ext.ctx.fetch = async () => { throw new Error('offline'); };
  await ext.tick();
  assert.equal(ext.opened.length, 0);
});

await test('extensão Fast: entre dois grupos de uma partilha o Chrome continua ocupado', async () => {
  const site = 'https://coremotors.example';
  const url = 'https://a.supabase.co';
  const ext = await bootRemote([site]);
  await ext.send({ type: 'setRemote', payload: { url, anonKey: 'x', key: KEY } }, site);
  assert.equal((await ext.send({ type: 'hello' }, site)).result.busy, false);
  await ext.send({ type: 'share', payload: { adUrl: 'https://evil.example/x', groupName: 'G' } }, site);
  assert.equal((await ext.send({ type: 'hello' }, site)).result.busy, true);
  ext.pending[url] = REQ;
  await ext.tick();
  assert.equal(ext.opened.length, 0, 'espera que a outra partilha acabe');
});

test('a ponte Fast usa mensagens próprias', async () => {
  const fast = await readFile('extension-fast/bridge.js', 'utf8');
  assert.match(fast, /coremotors-fast-page/);
  assert.match(fast, /"setRemote"/);
  assert.doesNotMatch(fast, /coremotors-partilhas-page/);
  const manifest = JSON.parse(await readFile('extension-fast/manifest.json', 'utf8'));
  assert.equal(manifest.name, 'CoreMotors Partilhas Fast');
});
