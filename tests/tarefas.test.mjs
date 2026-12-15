// Tarefas à maneira do Google Tasks (migração 0064): listas partilhadas ou
// privadas, responsável, e as contas de datas do quadro. PGlite.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootDatabase, addUser, asUserFactory } from './support/pglite.mjs';
import { createLoader } from './support/load-ts.mjs';
const load = createLoader();

const db = await bootDatabase();
const asUser = asUserFactory(db);
const one = async (sql, params) => (await db.query(sql, params)).rows[0];

const ana = '00000000-0000-4000-8000-0000000064a1';
const rui = '00000000-0000-4000-8000-0000000064a2';
const adm = '00000000-0000-4000-8000-0000000064a3';
await addUser(db, ana, 'vendedor', 'Ana');
await addUser(db, rui, 'mecanico', 'Rui');
await addUser(db, adm, 'admin', 'Admin');

const newList = (who, name, shared) =>
  asUser(who, async () => (await one('insert into task_lists(name, shared) values($1,$2) returning id', [name, shared])).id);
const visible = (who, sql, p) => asUser(who, async () => (await db.query(sql, p)).rows);

test('0064: lista partilhada é da equipa; privada só do dono', async () => {
  const team = await newList(ana, 'Stand', true);
  const mine = await newList(ana, 'As minhas tarefas', false);
  await asUser(ana, () => db.query("insert into tasks(list_id,title) values($1,'Portão'),($2,'Ligar banco')", [team, mine]));

  const ruiLists = (await visible(rui, 'select id from task_lists')).map((r) => r.id);
  assert.ok(ruiLists.includes(team));
  assert.ok(!ruiLists.includes(mine));
  assert.deepEqual((await visible(rui, 'select title from tasks')).map((r) => r.title), ['Portão']);

  // O Rui escreve na partilhada, mas não na privada.
  await asUser(rui, () => db.query("insert into tasks(list_id,title) values($1,'Baratas')", [team]));
  await assert.rejects(asUser(rui, () => db.query("insert into tasks(list_id,title) values($1,'x')", [mine])), /row-level security/);

  // Muda o nome da partilhada, mas não a torna privada nem a apaga.
  await asUser(rui, () => db.query("update task_lists set name='Stand / Instalações' where id=$1", [team]));
  await assert.rejects(asUser(rui, () => db.query('update task_lists set shared=false where id=$1', [team])), /Só o dono/);
  const del = await asUser(rui, () => db.query('delete from task_lists where id=$1 returning id', [team]));
  assert.equal(del.rows.length, 0);
  // O administrador apaga (e as tarefas vão junto).
  await asUser(adm, () => db.query('delete from task_lists where id=$1', [team]));
  assert.equal((await one('select count(*)::int n from tasks where list_id=$1', [team])).n, 0);
});

test('0064: o responsável vê a tarefa numa lista privada de outro', async () => {
  const priv = await newList(ana, 'Privada da Ana', false);
  const id = await asUser(ana, async () =>
    (await one("insert into tasks(list_id,title,assignee_id) values($1,'Limpar carrinha',$2) returning id", [priv, rui])).id);
  assert.deepEqual((await visible(rui, 'select id from tasks where id=$1', [id])).map((r) => r.id), [id]);
  await asUser(rui, () => db.query('update tasks set completed_at=now() where id=$1', [id]));
  assert.ok((await one('select completed_at from tasks where id=$1', [id])).completed_at);
  // Não a apaga.
  assert.equal((await asUser(rui, () => db.query('delete from tasks where id=$1 returning id', [id]))).rows.length, 0);
});

test('tasks-shared.ts: prazos e repetições', () => {
  const { dueLabel, nextDue, addDays } = load('src/lib/tasks-shared.ts');
  const today = '2026-12-15';
  assert.deepEqual(dueLabel('2026-12-12', today), { text: 'Há 3 dias', overdue: true });
  assert.deepEqual(dueLabel('2026-12-08', today), { text: 'Há 1 semana', overdue: true });
  assert.deepEqual(dueLabel('2026-12-14', today), { text: 'Ontem', overdue: true });
  assert.equal(dueLabel('2026-12-15', today).text, 'Hoje');
  assert.equal(dueLabel('2026-12-16', today).text, 'Amanhã');
  assert.equal(dueLabel('2026-12-18', today).text, 'Sex, 18 dez');
  assert.equal(dueLabel('2026-12-30', today).text, '30 dez');
  assert.equal(dueLabel('2027-01-30', today).text, '30 jan 2027');
  assert.equal(nextDue('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(nextDue('2026-12-15', 'weekly'), '2026-12-22');
  assert.equal(nextDue('2024-02-29', 'yearly'), '2025-02-28');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});
