// Administradores com os separadores que o dono lhes der, e as permissões
// «aquisicao» e «margem» (migração 0062). Base de dados a sério (PGlite) e as
// regras do código (permissions.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootDatabase, addUser, asUserFactory } from './support/pglite.mjs';
import { createLoader } from './support/load-ts.mjs';
const load = createLoader();

const db = await bootDatabase();
const asUser = asUserFactory(db);
const one = async (sql, params) => (await db.query(sql, params)).rows[0];

const dono = '00000000-0000-4000-8000-0000000006a1';
const adminTudo = '00000000-0000-4000-8000-0000000006a2';
const adminLeads = '00000000-0000-4000-8000-0000000006a3';
const adminCompra = '00000000-0000-4000-8000-0000000006a4';
await addUser(db, dono, 'admin', 'Dono');
await addUser(db, adminTudo, 'admin', 'Admin Antigo');
await addUser(db, adminLeads, 'admin', 'Admin Leads');
await addUser(db, adminCompra, 'admin', 'Admin Compras');
await db.query('update profiles set is_owner=true where id=$1', [dono]);
await db.query("update profiles set allowed_sections=array['dashboard','leads'] where id=$1", [adminLeads]);
await db.query("update profiles set allowed_sections=array['dashboard','financeiro','aquisicao'] where id=$1", [adminCompra]);

const car = (await one(
  `insert into cars(slug,make,model,year,fuel,transmission,body,status,price,vehicle_type,doors,seats)
   values('perm-1','BMW','X',2020,'Gasolina','Manual','Berlina','draft',9000,'car',5,5) returning id`)).id;
await db.query('insert into vehicle_financials(car_id,purchase_price) values($1,5000)', [car]);

const section = (uid, s) => asUser(uid, async () => (await one('select public.has_section($1) as ok', [s])).ok);
const perk = (uid, p) => asUser(uid, async () => (await one('select public.has_perk($1) as ok', [p])).ok);

test('0062: o dono vê tudo; um admin sem escolha feita também; um admin com escolha só o que lhe deram', async () => {
  for (const s of ['financeiro', 'utilizadores', 'definicoes']) {
    assert.equal(await section(dono, s), true, `dono: ${s}`);
    assert.equal(await section(adminTudo, s), true, `admin antigo: ${s}`);
  }
  assert.equal(await section(adminLeads, 'leads'), true);
  assert.equal(await section(adminLeads, 'dashboard'), true);
  for (const s of ['financeiro', 'utilizadores', 'definicoes', 'carros'])
    assert.equal(await section(adminLeads, s), false, `admin só de leads: ${s}`);
});

test('0062: aquisição e margens desligadas por defeito, mesmo para administradores; o dono tem-nas sempre', async () => {
  assert.equal(await perk(dono, 'aquisicao'), true);
  assert.equal(await perk(dono, 'margem'), true);
  assert.equal(await perk(adminTudo, 'aquisicao'), false);
  assert.equal(await perk(adminTudo, 'margem'), false);
  assert.equal(await perk(adminCompra, 'aquisicao'), true);
  assert.equal(await perk(adminCompra, 'margem'), false);
});

test('0062: sem «aquisicao» ninguém muda o preço de compra; o resto das finanças continua', async () => {
  await assert.rejects(
    asUser(adminTudo, () => db.query('update vehicle_financials set purchase_price=1 where car_id=$1', [car])),
    /Sem permissão para o valor de aquisição/,
  );
  // O preço de venda não é o de compra: muda-se sem a permissão.
  await asUser(adminTudo, () => db.query('update vehicle_financials set sale_price=9000 where car_id=$1', [car]));
  await asUser(adminCompra, () => db.query('update vehicle_financials set purchase_price=4800 where car_id=$1', [car]));
  await asUser(dono, () => db.query('update vehicle_financials set purchase_price=4900 where car_id=$1', [car]));
  const row = await one('select purchase_price, sale_price from vehicle_financials where car_id=$1', [car]);
  assert.equal(Number(row.purchase_price), 4900);
  assert.equal(Number(row.sale_price), 9000);
});

test('permissions.ts: as mesmas regras no código', () => {
  const { effectiveSections, canAccess, hasPerk } = load('src/lib/permissions.ts');
  assert.ok(canAccess('admin', null, 'utilizadores'), 'admin antigo, sem escolha: tudo');
  assert.deepEqual(effectiveSections('admin', ['dashboard', 'leads']).sort(), ['dashboard', 'horas', 'leads']);
  assert.equal(canAccess('admin', ['dashboard', 'leads'], 'definicoes'), false);
  assert.equal(canAccess('admin', ['dashboard', 'utilizadores'], 'utilizadores'), true);
  // As permissões não são separadores (não aparecem no menu).
  assert.ok(!effectiveSections('admin', ['dashboard', 'aquisicao']).includes('aquisicao'));
  assert.equal(hasPerk({ allowed_sections: null, is_owner: false }, 'aquisicao'), false);
  assert.equal(hasPerk({ allowed_sections: ['margem'], is_owner: false }, 'margem'), true);
  assert.equal(hasPerk({ allowed_sections: null, is_owner: true }, 'aquisicao'), true);
});
