// Oficina com motivo de entrada (venda, garantia, reparação externa),
// histórico, parceiros e material (migração 0063). Base de dados a sério (PGlite).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootDatabase, addUser, asUserFactory } from './support/pglite.mjs';
import { createLoader } from './support/load-ts.mjs';
const load = createLoader();

const db = await bootDatabase();
const asUser = asUserFactory(db);
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const all = async (sql, params) => (await db.query(sql, params)).rows;

const mec = '00000000-0000-4000-8000-0000000063a1';
const mec2 = '00000000-0000-4000-8000-0000000063a2';
const vend = '00000000-0000-4000-8000-0000000063a3';
await addUser(db, mec, 'mecanico', 'Mecânico');
await addUser(db, mec2, 'mecanico', 'Outro Mecânico');
await addUser(db, vend, 'vendedor', 'Vendedor');

const sold = (await one(
  `insert into cars(slug,make,model,year,fuel,transmission,body,status,price,vehicle_type,doors,seats)
   values('oficina-vendida','Yamaha','MT-07',2021,'Gasolina','Manual','Naked','sold',7000,'motorcycle',0,2) returning id`)).id;
await db.query("update cars set sold_at = '2026-01-10T10:00:00Z' where id=$1", [sold]);

const openVisit = (car) => one('select purpose, previous_status from workshop_visits where car_id=$1 and left_at is null', [car]);

test('0063: viatura nova na oficina com o motivo; para venda sai ao ser dada como preparada', async () => {
  const id = await asUser(mec, async () =>
    (await one("select public.workshop_intake_new('Honda CB500','11-AA-11','motorcycle','sale') as id")).id);
  assert.deepEqual(await openVisit(id), { purpose: 'sale', previous_status: null });
  await asUser(mec, () => db.query('select public.mark_vehicle_prepared($1)', [id]));
  assert.equal((await one('select status from cars where id=$1', [id])).status, 'prepared');
  assert.equal(await openVisit(id), undefined, 'a entrada fechou');
  // Volta à oficina: abre-se outra entrada (para venda).
  await asUser(mec, () => db.query('select public.return_vehicle_to_workshop($1)', [id]));
  assert.equal((await openVisit(id)).purpose, 'sale');
});

test('0063: reparação externa fica só na oficina e, entregue, vai para o histórico', async () => {
  const id = await asUser(mec, async () =>
    (await one("select public.workshop_intake_new('Vespa GTS','22-BB-22','motorcycle','external') as id")).id);
  assert.equal((await openVisit(id)).purpose, 'external');
  await assert.rejects(
    asUser(mec, () => db.query('select public.mark_vehicle_prepared($1)', [id])),
    /garantia ou reparação externa/,
  );
  await asUser(mec, () => db.query('select public.workshop_deliver($1)', [id]));
  assert.equal(await openVisit(id), undefined);
  // Continua fora de Viaturas e do site (estado «Na oficina»), mas no histórico.
  assert.equal((await one('select status from cars where id=$1', [id])).status, 'workshop');
  assert.equal((await all('select 1 from workshop_visits where car_id=$1 and left_at is not null', [id])).length, 1);
  // Volta outra vez: nova entrada.
  await asUser(mec, () => db.query("select public.workshop_intake_existing($1,'external')", [id]));
  assert.equal((await openVisit(id)).purpose, 'external');
});

test('0063: garantia de uma vendida — continua «Vendida», sem mexer na data da venda', async () => {
  await assert.rejects(
    asUser(mec, () => db.query("select public.workshop_intake_existing($1,'sale')", [sold])),
    /vendida entra na oficina em garantia/,
  );
  await asUser(mec, () => db.query("select public.workshop_intake_existing($1,'warranty')", [sold]));
  assert.deepEqual(await openVisit(sold), { purpose: 'warranty', previous_status: 'sold' });
  await assert.rejects(
    asUser(mec, () => db.query("select public.workshop_intake_existing($1,'warranty')", [sold])),
    /já está na oficina/,
  );
  await asUser(mec, () => db.query('select public.workshop_deliver($1)', [sold]));
  const c = await one('select status, sold_at from cars where id=$1', [sold]);
  assert.equal(c.status, 'sold');
  assert.equal(new Date(c.sold_at).toISOString(), '2026-01-10T10:00:00.000Z');
});

test('0063: só quem tem a Oficina mexe nas entradas', async () => {
  await assert.rejects(
    asUser(vend, () => db.query("select public.workshop_intake_new('X','33-CC-33','car','sale')")),
    /Sem permissão/,
  );
});

test('0063: material com parceiro; o de uma viatura entra nos custos e acompanha as correções', async () => {
  const car = (await one("select id from cars where license_plate='11AA11' or license_plate='11-AA-11'")).id;
  const partner = await asUser(mec, async () => (await one("insert into partners(name) values('Peças Lda') returning id")).id);
  const mat = await asUser(mec, async () =>
    (await one(
      `insert into workshop_materials(car_id,partner_id,description,amount,created_by)
       values($1,$2,'Pastilhas',45,$3) returning id`, [car, partner, mec])).id);
  let cost = await one('select car_id, category, description, amount from vehicle_costs where material_id=$1', [mat]);
  assert.equal(cost.car_id, car);
  assert.equal(cost.category, 'parts');
  assert.equal(cost.description, 'Pastilhas — Peças Lda');
  assert.equal(Number(cost.amount), 45);

  await asUser(mec, () => db.query('update workshop_materials set amount=50 where id=$1', [mat]));
  assert.equal(Number((await one('select amount from vehicle_costs where material_id=$1', [mat])).amount), 50);

  // Passa a material da oficina: sai dos custos da viatura.
  await asUser(mec, () => db.query('update workshop_materials set car_id=null where id=$1', [mat]));
  assert.equal(await one('select 1 from vehicle_costs where material_id=$1', [mat]), undefined);

  // Outro mecânico (mesmo nível) não corrige nem apaga o material dele.
  const r = await asUser(mec2, () => db.query('delete from workshop_materials where id=$1 returning id', [mat]));
  assert.equal(r.rows.length, 0);
  // Sem a Oficina, nem o vê.
  const seen = await asUser(vend, () => db.query('select id from workshop_materials'));
  assert.equal(seen.rows.length, 0);

  // Volta a uma viatura e apaga-se: o custo vai junto.
  await asUser(mec, () => db.query('update workshop_materials set car_id=$2 where id=$1', [mat, car]));
  assert.ok(await one('select 1 from vehicle_costs where material_id=$1', [mat]));
  await asUser(mec, () => db.query('delete from workshop_materials where id=$1', [mat]));
  assert.equal(await one('select 1 from vehicle_costs where material_id=$1', [mat]), undefined);
});

test('0063: o material exige parceiro', async () => {
  await assert.rejects(
    asUser(mec, () => db.query("insert into workshop_materials(description,amount,created_by) values('Detergente',10,$1)", [mec])),
    /partner_id/,
  );
});

test('workshop-purpose.ts: a venda leva o nome do stand', () => {
  const { purposeLabel, isWorkshopPurpose } = load('src/lib/workshop-purpose.ts');
  assert.equal(purposeLabel('sale', 'Supermotas'), 'Venda no Supermotas');
  assert.equal(purposeLabel('warranty', 'Supermotas'), 'Garantia');
  assert.equal(purposeLabel('external', 'Supermotas'), 'Reparação externa');
  assert.equal(isWorkshopPurpose('nada'), false);
});
