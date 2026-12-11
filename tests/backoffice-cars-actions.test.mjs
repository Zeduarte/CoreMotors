// Estes testes simulam o Supabase Storage (db.storage): as fotos ficam lá, não no R2 (o padrão do site).
process.env.NEXT_PUBLIC_MEDIA_STORAGE = "supabase";
// Ações do backoffice (viaturas, vendas e reservas, manutenção) com a base de
// dados e o OLX simulados: o que muda o estado de uma viatura avisa o OLX, o que
// não se pode apagar não toca no OLX, e o tipo de viatura de cada utilizador
// vale nas gravações.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// ---- Base de dados simulada ---------------------------------------------------
let t; let rpcCalls; let deleteHook;
function reset() {
  t = { cars: [], car_media: [], leads: [], reservations: [], vehicle_financials: [], channel_listings: [], profiles: [], notification_settings: [] };
  rpcCalls = [];
  deleteHook = () => null;
}
function from(table) {
  const f = []; let op = 'select', patch = null, wantRows = false, single = false;
  const api = {
    select() { wantRows = true; return api; },
    eq(c, v) { f.push((r) => r[c] === v); return api; },
    neq(c, v) { f.push((r) => r[c] !== v); return api; },
    in(c, v) { f.push((r) => v.includes(r[c])); return api; },
    is(c, v) { f.push((r) => (r[c] ?? null) === v); return api; },
    not(c, _o, v) { f.push((r) => (r[c] ?? null) !== v); return api; },
    lte(c, v) { f.push((r) => r[c] <= v); return api; },
    lt(c, v) { f.push((r) => r[c] < v); return api; },
    gte(c, v) { f.push((r) => r[c] >= v); return api; },
    order() { return api; }, limit() { return api; }, range() { return api; },
    update(p) { op = 'update'; patch = p; return api; },
    delete() { op = 'delete'; return api; },
    insert(row) { op = 'insert'; patch = row; return api; },
    upsert(row) { op = 'upsert'; patch = row; return api; },
    maybeSingle() { single = true; return api; },
    single() { single = true; return api; },
    then(res, rej) {
      const rows = t[table].filter((r) => f.every((fn) => fn(r)));
      let data = rows, error = null;
      if (op === 'update') rows.forEach((r) => Object.assign(r, patch));
      if (op === 'insert') { const row = { id: `id-${Math.random().toString(16).slice(2)}`, ...patch }; t[table].push(row); data = [row]; }
      if (op === 'upsert') { const hit = t[table].find((r) => r.car_id === patch.car_id); if (hit) Object.assign(hit, patch); else t[table].push({ ...patch }); data = [patch]; }
      if (op === 'delete') {
        for (const r of rows) { error = deleteHook(table, r); if (error) break; }
        if (error) data = null;
        else t[table] = t[table].filter((r) => !rows.includes(r));
      }
      return Promise.resolve({ data: single ? (data?.[0] ?? null) : data, error }).then(res, rej);
    },
  };
  return api;
}
const db = {
  from: (table) => from(table),
  rpc: async (name, args) => { rpcCalls.push([name, args]); return rpcResult(name, args); },
  storage: { from: () => ({ remove: async (paths) => { removed.push(...paths); return { error: null }; } }) },
};
let rpcResult = () => ({ data: null, error: null });
let removed = [];

// ---- Módulos substituídos -----------------------------------------------------
let me = { id: 'u1', role: 'admin', allowed_vehicle_types: null, allowed_sections: null };
const olx = { queued: [], collected: [], retired: [], marked: [] };
const STUBS = {
  'server-only': {},
  'next/cache': { revalidatePath() {}, revalidateTag() {}, unstable_cache: (fn) => fn },
  'next/server': require('next/server'),
  '@/lib/supabase/server': { createClient: async () => db },
  '@/lib/supabase/admin': { createAdminClient: () => db },
  '@/lib/guard': { requireSection: async () => me },
  '@/lib/notifications-kick': { deliverNotificationsSoon() {} },
  '@/lib/olx/queue': {
    queueOlxSync: async (ids) => { olx.queued.push(...ids); },
    olxAdvertIds: async (ids) => { const out = t.channel_listings.filter((l) => ids.includes(l.car_id) && l.external_id).map((l) => l.external_id); olx.collected.push(...out); return out; },
    retireOlxAdverts: async (ids) => { olx.retired.push(...ids); },
    carsWithExpiredReservations: async () => [...new Set(t.reservations.filter((r) => r.status === 'active' && r.expires_at <= new Date().toISOString()).map((r) => r.car_id))],
  },
  '@/lib/olx/client': { olxConfigured: () => true, refreshIfNeeded: async () => {} },
  '@/lib/olx/sync': { markPending: async (_db, id) => { olx.marked.push(id); }, syncPending: async () => 0, refreshStats: async () => ({}) },
  '@/lib/olx/import': { importAdverts: async () => ({ ok: true, read: 0, removed: 0, cleared: 0, stats: 0 }) },
  '@/lib/notifications': { processNotificationJobs: async () => ({ ok: true }) },
  '@/lib/whatsapp/photos': { pruneWaMedia: async () => {} },
  '@/lib/stock-alert-run': { runStockAlerts: async () => {} },
  '@/lib/visit-run': { runVisitReminders: async () => {} },
  '@/lib/site-types-query': { getSiteVehicleTypes: async () => ['car', 'motorcycle'] },
};
const cache = new Map();
function withExt(base) { for (const ext of ['.ts', '.tsx', '/index.ts']) if (existsSync(base + ext)) return base + ext; throw new Error(`não resolvido: ${base}`); }
function load(path) {
  if (cache.has(path)) return cache.get(path);
  const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } });
  const mod = { exports: {} }; cache.set(path, mod.exports);
  const r = (id) => id in STUBS ? STUBS[id] : id.startsWith('@/') ? load(withExt(`src/${id.slice(2)}`)) : id.startsWith('.') ? load(withExt(new URL(id, new URL(path, 'file:///')).pathname.slice(1))) : require(id);
  new Function('module', 'exports', 'require', outputText)(mod, mod.exports, r);
  cache.set(path, mod.exports); return mod.exports;
}
const ops = load('src/lib/actions/operations.ts');
const cars = load('src/lib/actions/cars.ts');
const { manualStatusError, manualStatusOptions } = load('src/lib/car-status.ts');

const CAR = '11111111-1111-4111-8111-111111111111';
const BIKE = '22222222-2222-4222-8222-222222222222';
const LEAD = '33333333-3333-4333-8333-333333333333';
const RES = '44444444-4444-4444-8444-444444444444';
function seed() {
  reset(); removed = []; olx.queued = []; olx.collected = []; olx.retired = []; olx.marked = [];
  me = { id: 'u1', role: 'admin', allowed_vehicle_types: null, allowed_sections: null };
  rpcResult = () => ({ data: null, error: null });
  t.cars.push({ id: CAR, make: 'BMW', model: '320d', status: 'published', vehicle_type: 'car', slug: 'bmw-320d' });
  t.cars.push({ id: BIKE, make: 'Yamaha', model: 'MT-07', status: 'published', vehicle_type: 'motorcycle', slug: 'yamaha-mt-07' });
  t.leads.push({ id: LEAD, car_id: CAR, vehicle_type: 'car', status: 'proposal' });
  t.channel_listings.push({ car_id: CAR, channel: 'olx', external_id: '901' });
  t.car_media.push({ car_id: CAR, storage_path: 'bmw/1.jpg' });
}
const form = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };

// ---- 1. OLX acompanha vendas e reservas -----------------------------------------
await test('closing a sale, reserving and releasing queue the OLX sync of that car', async () => {
  seed();
  assert.equal((await ops.closeSale(form({ lead: LEAD, amount: '19000', sale_date: '2026-10-01' }))).ok, true);
  assert.deepEqual(rpcCalls.map((c) => c[0]), ['close_vehicle_sale']);
  assert.deepEqual(olx.queued, [CAR], 'vendida → o OLX é avisado');

  seed();
  assert.equal((await ops.reserveVehicle(form({ lead: LEAD, expiry: new Date(Date.now() + 86400e3).toISOString(), deposit: '0' }))).ok, true);
  assert.deepEqual(olx.queued, [CAR]);

  seed();
  t.reservations.push({ id: RES, car_id: CAR, lead_id: LEAD, status: 'active' });
  assert.equal((await ops.releaseReservation(form({ id: RES }))).ok, true);
  assert.deepEqual(olx.queued, [CAR]);

  // A base de dados recusa: nada vai ao OLX.
  seed();
  rpcResult = () => ({ data: null, error: { message: 'Viatura indisponível' } });
  assert.equal((await ops.closeSale(form({ lead: LEAD, amount: '19000', sale_date: '2026-10-01' }))).ok, false);
  assert.deepEqual(olx.queued, []);
});

await test('expiring reservations (button and scheduled maintenance) queue the OLX sync of the released cars', async () => {
  seed();
  t.reservations.push({ id: RES, car_id: CAR, lead_id: LEAD, status: 'active', expires_at: new Date(Date.now() - 60e3).toISOString() });
  t.reservations.push({ id: 'r2', car_id: BIKE, lead_id: LEAD, status: 'active', expires_at: new Date(Date.now() + 3600e3).toISOString() });
  rpcResult = (name) => ({ data: name === 'expire_reservations' ? 1 : null, error: null });
  assert.equal((await ops.expireReservationsNow()).ok, true);
  assert.deepEqual(olx.queued, [CAR], 'só a que expirou');

  olx.marked = [];
  process.env.MAINTENANCE_SECRET = 'segredo';
  const { POST } = load('src/app/api/maintenance/route.ts');
  const res = await POST(new Request('https://example.test/api/maintenance', { method: 'POST', headers: { authorization: 'Bearer segredo' } }));
  assert.equal(res.status, 200);
  assert.deepEqual(olx.marked, [CAR], 'a manutenção marca o anúncio antes de sincronizar os pendentes');
});

// ---- 2. Apagar viaturas ----------------------------------------------------------
await test('a car with sales or reservation history is not deleted and its OLX advert is left alone', async () => {
  seed();
  t.reservations.push({ id: RES, car_id: CAR, lead_id: LEAD, status: 'cancelled' });
  const r = await cars.deleteCar(CAR);
  assert.equal(r.ok, false);
  assert.match(r.error, /reservas ou uma venda registadas.*passe-a a rascunho/);
  assert.ok(t.cars.some((c) => c.id === CAR), 'continua no site');
  assert.deepEqual(olx.retired, [], 'e no OLX');

  // Vendida com venda registada: outra mensagem (não há rascunho para ela).
  t.reservations = [];
  t.cars[0].status = 'sold';
  t.vehicle_financials.push({ car_id: CAR, sale_lead_id: LEAD });
  assert.match((await cars.deleteCar(CAR)).error, /vendida.*histórico de vendas/);
});

await test('when the database refuses the delete, the OLX advert is not retired', async () => {
  seed();
  // Sem a 0047 nem acesso às reservas: só a base de dados sabe.
  deleteHook = (table) => table === 'cars' ? { message: 'update or delete on table "cars" violates foreign key constraint "reservations_car_id_fkey"' } : null;
  const r = await cars.deleteCar(CAR);
  assert.equal(r.ok, false);
  assert.match(r.error, /reservas ou uma venda registadas/);
  assert.deepEqual(olx.retired, []);
  assert.deepEqual(removed, [], 'as fotografias ficam');
});

await test('a car without history is deleted, then its OLX advert retired and its media removed', async () => {
  seed();
  const r = await cars.deleteCar(CAR);
  assert.equal(r.ok, true, r.error);
  assert.ok(!t.cars.some((c) => c.id === CAR));
  assert.deepEqual(olx.retired, ['901']);
  assert.deepEqual(removed, ['bmw/1.jpg']);
});

await test('bulk delete handles a mixed selection one by one and says what stayed', async () => {
  seed();
  t.reservations.push({ id: RES, car_id: CAR, lead_id: LEAD, status: 'expired' });
  const r = await cars.bulkDelete([CAR, BIKE]);
  assert.equal(r.ok, false);
  assert.match(r.error, /^1 viatura apagada\. Não apagadas: BMW 320d tem reservas/);
  assert.deepEqual(t.cars.map((c) => c.id), [CAR]);
  assert.deepEqual(olx.retired, [], 'o BMW (com anúncio) ficou, o anúncio também');
});

// ---- 4. Tipo de viatura -----------------------------------------------------------
await test('a car-only seller cannot create, change or delete motorcycles, nor work their leads', async () => {
  seed();
  me = { id: 'u2', role: 'vendedor', allowed_vehicle_types: ['car'], allowed_sections: null };
  const bike = { vehicle_type: 'motorcycle', make: 'Yamaha', model: 'MT-07', year: 2020, mileage: 1000, fuel: 'Gasolina', transmission: 'Manual', body: 'Naked', doors: 0, seats: 2, price: 7000, status: 'draft' };
  const created = await cars.createCar(bike);
  assert.equal(created.ok, false);
  assert.match(created.error, /tipo de viatura/);
  assert.equal(t.cars.length, 2);
  assert.match((await cars.setCarStatus(BIKE, 'draft')).error, /tipo de viatura/);
  assert.match((await cars.toggleFeatured(BIKE, true)).error, /tipo de viatura/);
  assert.match((await cars.deleteCar(BIKE)).error, /tipo de viatura/);
  assert.ok(t.cars.some((c) => c.id === BIKE));
  t.leads[0].vehicle_type = 'motorcycle';
  assert.match((await ops.saveLeadNotesForm(form({ id: LEAD, notes: 'x' }))).error, /tipo de viatura/);
  assert.match((await ops.closeSale(form({ lead: LEAD, amount: '1', sale_date: '2026-10-01' }))).error, /tipo de viatura/);
  assert.deepEqual(rpcCalls, []);
  // O seu tipo continua a funcionar.
  assert.equal((await cars.setCarStatus(CAR, 'draft')).ok, true);
});

// ---- 8. Vendida com preço e data; reservada à mão ou pelo contacto ---------------------
await test('sold is never a plain status change; reserved can be picked by hand; reverting a sale is admin-only and never for a recorded sale', async () => {
  assert.match(manualStatusError('published', 'sold', { isAdmin: true }), /Concluir venda/);
  assert.equal(manualStatusError('published', 'reserved', { isAdmin: false }), null, 'reserva sem contacto: escolhe-se à mão');
  assert.match(manualStatusError('reserved', 'draft', { isAdmin: true, activeReservation: true }), /reserva ativa/);
  assert.equal(manualStatusError('reserved', 'published', { isAdmin: false, activeReservation: false }), null, 'reservada sem reserva (antiga): corrige-se');
  assert.match(manualStatusError('sold', 'draft', { isAdmin: false }), /administrador/);
  assert.match(manualStatusError('sold', 'published', { isAdmin: true, saleRecorded: true }), /contacto/);
  assert.equal(manualStatusError('sold', 'published', { isAdmin: true, saleRecorded: false }), null);
  assert.deepEqual(manualStatusOptions('published', false), ['draft', 'prepared', 'published', 'reserved']);
  assert.deepEqual(manualStatusOptions('reserved', false), ['draft', 'prepared', 'published', 'reserved']);
  assert.deepEqual(manualStatusOptions('sold', false), ['sold']);
  assert.deepEqual(manualStatusOptions('sold', true), ['sold', 'draft', 'prepared', 'published', 'reserved']);

  seed();
  me = { id: 'u2', role: 'vendedor', allowed_vehicle_types: null, allowed_sections: null };
  assert.match((await cars.setCarStatus(CAR, 'sold')).error, /Concluir venda/);
  assert.equal(t.cars[0].status, 'published');
  // Em lote: muda o que pode, explica o resto.
  t.cars[1].status = 'sold';
  const bulk = await cars.bulkSetStatus([CAR, BIKE], 'draft');
  assert.equal(bulk.ok, false);
  assert.match(bulk.error, /^1 viatura atualizada\. Ficaram como estavam — Yamaha MT-07: Só um administrador/);
  assert.deepEqual(t.cars.map((c) => c.status), ['draft', 'sold']);
  assert.deepEqual(olx.queued, [CAR]);
  // «Reservada» à mão (reserva sem contacto): o servidor aceita.
  assert.equal((await cars.setCarStatus(CAR, 'reserved')).ok, true);
  assert.equal(t.cars[0].status, 'reserved');
});

await test('em lote, nem o administrador tira uma viatura de «Vendida» (só uma a uma, com confirmação)', async () => {
  seed();
  t.cars[1].status = 'sold';
  const bulk = await cars.bulkSetStatus([CAR, BIKE], 'draft');
  assert.match(bulk.error, /Yamaha MT-07: está vendida: tira-se de «Vendida» uma a uma/);
  assert.deepEqual(t.cars.map((c) => c.status), ['draft', 'sold']);
  // Na linha (com a confirmação no browser), o administrador continua a poder.
  assert.equal((await cars.setCarStatus(BIKE, 'published')).ok, true);
});

// ---- 13. Um só backoffice: sem troca carros/motas ------------------------------------
await test('the backoffice no longer has an /admin/vehicle-context switch', () => {
  const fs = require('node:fs');
  assert.equal(fs.existsSync('src/app/admin/vehicle-context/route.ts'), false);
});

// ---- Venda sem contacto («Vendida» com preço e data) -------------------------
await test('selling without a contact asks for price and date, needs Custos, and records the sale', async () => {
  // O seletor só oferece «Vendida» a quem tem acesso a Custos.
  assert.deepEqual(manualStatusOptions('published', false, true), ['draft', 'prepared', 'published', 'reserved', 'sold']);
  assert.deepEqual(manualStatusOptions('reserved', false, true), ['draft', 'prepared', 'published', 'reserved', 'sold']);
  assert.deepEqual(manualStatusOptions('published', false, false), ['draft', 'prepared', 'published', 'reserved']);
  assert.ok(!manualStatusOptions('workshop', true, true).includes('sold'), 'na oficina não se vende');
  // Uma simples mudança de estado para «Vendida» continua recusada (sem preço nem data).
  seed();
  assert.match((await cars.setCarStatus(CAR, 'sold')).error, /preço e a data/);

  // Sem acesso a Custos: não regista.
  seed();
  me = { id: 'u2', role: 'vendedor', allowed_vehicle_types: null, allowed_sections: ['carros'] };
  assert.match((await cars.markCarSold(CAR, 20000, '2026-01-10')).error, /Custos/);
  assert.equal(rpcCalls.length, 0);

  // Validação: preço e data.
  seed();
  assert.match((await cars.markCarSold(CAR, 0, '2026-01-10')).error, /preço/);
  assert.match((await cars.markCarSold(CAR, 100, 'ontem')).error, /data/);
  assert.match((await cars.markCarSold(CAR, 100, '2999-01-01')).error, /futuro/);
  t.cars[0].status = 'sold';
  assert.match((await cars.markCarSold(CAR, 100, '2026-01-10')).error, /já está vendida/);

  // Com a migração 0054: tudo numa só função da base de dados.
  seed();
  const ok = await cars.markCarSold(CAR, 23500, '2026-01-10');
  assert.equal(ok.ok, true);
  assert.deepEqual(rpcCalls.at(-1), ['mark_vehicle_sold', { vehicle: CAR, amount: 23500, sale_date: '2026-01-10' }]);
  assert.deepEqual(olx.queued, [CAR], 'sai do OLX e dos portais');
  rpcResult = () => ({ data: null, error: { message: 'Viatura com reserva ativa: conclua a venda no contacto do cliente' } });
  assert.match((await cars.markCarSold(CAR, 23500, '2026-01-10')).error, /reserva ativa/);

  // Sem a migração 0054: os mesmos passos no servidor.
  seed();
  rpcResult = () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.mark_vehicle_sold' } });
  assert.equal((await cars.markCarSold(CAR, 23500, '2026-01-10')).ok, true);
  assert.equal(t.cars[0].status, 'sold');
  assert.equal(t.cars[0].sold_at, '2026-01-10');
  assert.deepEqual(t.vehicle_financials.find((f) => f.car_id === CAR), { car_id: CAR, sale_price: 23500, sold_on: '2026-01-10' });
  seed();
  rpcResult = () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.mark_vehicle_sold' } });
  t.reservations.push({ id: RES, car_id: CAR, lead_id: LEAD, status: 'active' });
  assert.match((await cars.markCarSold(CAR, 23500, '2026-01-10')).error, /reserva ativa/);
  assert.equal(t.cars[0].status, 'published');

  // O administrador corrige um engano: tirar de «Vendida» uma venda sem
  // contacto limpa o preço e a data dos Custos.
  seed();
  t.cars[0].status = 'sold';
  t.vehicle_financials.push({ car_id: CAR, sale_price: 23500, sold_on: '2026-01-10', sale_lead_id: null });
  assert.equal((await cars.setCarStatus(CAR, 'published')).ok, true);
  assert.equal(t.vehicle_financials[0].sale_price, null);
  assert.equal(t.vehicle_financials[0].sold_on, null);
});

// ---- IUC e inspeção (0061) -------------------------------------------------------
const deadlines = load('src/lib/actions/deadlines.ts');
const rules = load('src/lib/vehicle-deadlines.ts');
const thisYear = Number(rules.todayLisbon().slice(0, 4));

await test('IUC pago: avança um ano, um segundo clique não avança outro, e só nos tipos da pessoa', async () => {
  seed(); t.notification_settings = [{ id: 1, iuc_2027_month: 10 }];
  t.cars[0].iuc_due = `${thisYear}-12-31`;
  const first = await deadlines.markIucPaid([CAR]);
  assert.equal(first.ok, true, first.error);
  const next = rules.nextIucAfter(`${thisYear}-12-31`);
  assert.equal(first.iuc_due, next); assert.equal(t.cars[0].iuc_due, next);
  assert.equal(t.cars[0].iuc_paid_on, rules.todayLisbon());
  const again = await deadlines.markIucPaid([CAR]);
  assert.equal(again.ok, false); assert.match(again.error, /só se paga em/);
  assert.equal(t.cars[0].iuc_due, next);

  // Em lote: paga o que pode e diz o que ficou.
  seed(); t.notification_settings = [];
  t.cars[0].iuc_due = `${thisYear}-12-31`;
  const bulk = await deadlines.markIucPaid([CAR, BIKE]);
  assert.equal(bulk.ok, false);
  assert.match(bulk.error, /^IUC pago em 1 viatura\. Ficaram como estavam — Yamaha MT-07: sem data/);

  seed(); me = { id: 'u2', role: 'vendedor', allowed_vehicle_types: ['car'], allowed_sections: null };
  t.cars[1].iuc_due = `${thisYear}-12-31`;
  assert.match((await deadlines.markIucPaid([BIKE])).error, /tipo de viatura/);
  assert.equal(t.cars[1].iuc_due, `${thisYear}-12-31`);
});

await test('inspeção feita: hoje passa a última, e a próxima tem de ser no futuro (ou ficar em branco)', async () => {
  seed(); t.cars[0].next_inspection = rules.todayLisbon();
  assert.match((await deadlines.markInspectionDone(CAR, rules.todayLisbon())).error, /depois de hoje/);
  assert.match((await deadlines.markInspectionDone(CAR, '2099-02-31')).error, /depois de hoje/);
  assert.equal((await deadlines.markInspectionDone(CAR, '2099-04-20')).ok, true);
  assert.equal(t.cars[0].last_inspection, rules.todayLisbon()); assert.equal(t.cars[0].next_inspection, '2099-04-20');
  assert.equal((await deadlines.markInspectionDone(CAR, '')).ok, true);
  assert.equal(t.cars[0].next_inspection, null);
});

await test('gravar a ficha: guarda os prazos, não os apaga quando não vêm, e grava na mesma sem a migração 0061', async () => {
  seed();
  const values = { vehicle_type: 'car', make: 'BMW', model: '320d', year: 2020, mileage: 1000, fuel: 'Diesel', transmission: 'Manual', body: 'Berlina', doors: 5, seats: 5, price: 7000, status: 'published' };
  assert.equal((await cars.updateCar(CAR, { ...values, next_inspection: '2027-04-20', iuc_due: '2027-10-31' })).ok, true);
  assert.equal(t.cars[0].next_inspection, '2027-04-20'); assert.equal(t.cars[0].iuc_due, '2027-10-31');
  assert.equal((await cars.updateCar(CAR, values)).ok, true);
  assert.equal(t.cars[0].iuc_due, '2027-10-31', 'sem o campo no pedido, a data fica');
  assert.equal((await cars.updateCar(CAR, { ...values, next_inspection: '', iuc_due: '' })).ok, true);
  assert.equal(t.cars[0].iuc_due, null, 'apagada de propósito');
  assert.equal((await cars.updateCar(CAR, { ...values, iuc_due: '2027-02-31' })).ok, false);

  // O Supabase queixa-se de uma coluna de cada vez.
  seed(); const real = db.from; let tries = 0;
  db.from = (table) => {
    const api = real(table); const update = api.update;
    if (table === 'cars') api.update = (p) => {
      tries++;
      const missing = ['badges', 'iuc_due'].find((c) => c in p);
      if (!missing) return update(p);
      const fail = { eq: () => fail, select: () => fail, single: async () => ({ data: null, error: { message: `Could not find the '${missing}' column of 'cars' in the schema cache` } }) };
      return fail;
    };
    return api;
  };
  try {
    const r = await cars.updateCar(CAR, { ...values, mileage: 2222, iuc_due: '2027-10-31' });
    assert.equal(r.ok, true, r.error); assert.equal(t.cars[0].mileage, 2222); assert.equal(tries, 3);
  } finally { db.from = real; }
});

await test('mudar o mês de 2027 é só do administrador e leva as viaturas que tinham a outra data', async () => {
  seed(); t.notification_settings = [{ id: 1, iuc_2027_month: 10 }];
  t.cars[0].iuc_due = '2027-10-31'; t.cars[1].iuc_due = '2028-04-30';
  me = { ...me, role: 'chefe' };
  assert.equal((await deadlines.saveIuc2027Month(form({ iuc_2027_month: '7' }))).ok, false);
  me = { ...me, role: 'admin' };
  assert.equal((await deadlines.saveIuc2027Month(form({ iuc_2027_month: '4' }))).ok, false);
  assert.equal((await deadlines.saveIuc2027Month(form({ iuc_2027_month: '7' }))).ok, true);
  assert.equal(t.notification_settings[0].iuc_2027_month, 7);
  assert.deepEqual(t.cars.map((c) => c.iuc_due), ['2027-07-31', '2028-04-30']);
});
