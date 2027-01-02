// «Partilhar remotamente» (migração 0065): o telemóvel deixa um pedido e o
// Chrome de um computador com a extensão Fast faz as partilhas. PGlite.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootDatabase, addUser, asUserFactory } from './support/pglite.mjs';
import { createLoader } from './support/load-ts.mjs';

const load = createLoader();
const db = await bootDatabase();
const asUser = asUserFactory(db);
const one = async (sql, params) => (await db.query(sql, params)).rows[0];

const ana = '00000000-0000-4000-8000-0000000065a1';
const rui = '00000000-0000-4000-8000-0000000065a2';
const mec = '00000000-0000-4000-8000-0000000065a3';
await addUser(db, ana, 'vendedor', 'Ana');
await addUser(db, rui, 'vendedor', 'Rui');
await addUser(db, mec, 'mecanico', 'Mecânico');

const URL_AD = 'https://www.facebook.com/marketplace/item/1';
const as = (who, sql, params) => asUser(who, () => one(sql, params));
const newAccount = async (who, label) => (await as(who, 'insert into fb_fast_accounts(label) values($1) returning id', [label])).id;
const newAd = async (who, account, name) =>
  (await as(who, 'insert into fb_fast_ads(account_id,url,name) values($1,$2,$3) returning id', [account, URL_AD, name])).id;
const register = async (who, chrome, account = null) =>
  (await as(who, 'select fb_fast_device_register($1,$2) k', [chrome, account])).k;
const send = async (who, ad) => (await as(who, 'select fb_fast_remote_send($1) id', [ad])).id;
const ping = async (key) => (await asUser(null, () => one('select fb_fast_remote_ping($1) id', [key]), 'anon')).id;
const claim = async (who, id, chrome) => (await as(who, 'select fb_fast_remote_claim($1,$2) ad', [id, chrome])).ad;
const beat = async (who, id) => (await as(who, 'select fb_fast_remote_beat($1) s', [id])).s;
const row = (id) => one('select * from fb_fast_remote where id=$1', [id]);
const clean = () => db.exec('delete from fb_fast_remote; delete from fb_fast_devices; update fb_fast_accounts set worker=null');

const stand = await newAccount(ana, 'Stand');
const pessoal = await newAccount(ana, 'Pessoal');
const bmw = await newAd(ana, stand, 'BMW');
const audi = await newAd(ana, pessoal, 'Audi');

test('0065: o telemóvel pede, o computador vê, fica com o pedido e termina-o', async () => {
  await clean();
  const key = await register(ana, 'pc');
  assert.equal(await ping(key), null, 'nada pedido ainda');
  const id = await send(ana, bmw);
  assert.equal(await send(ana, bmw), id, 'carregar duas vezes não partilha a dobrar');
  assert.equal(await ping(key), id);
  assert.equal(await claim(ana, id, 'pc'), bmw);
  assert.equal(await claim(ana, id, 'outro'), null, 'só um computador fica com o pedido');
  assert.equal(await ping(key), null, 'já está a ser feito');
  assert.equal(await beat(ana, id), 'running');
  await as(ana, 'select fb_fast_remote_finish($1,$2,$3)', [id, true, '3 publicados.']);
  const r = await row(id);
  assert.equal(r.status, 'done');
  assert.equal(r.message, '3 publicados.');
  assert.ok(r.finished_at);
  assert.notEqual(await send(ana, bmw), id, 'depois de terminar, um pedido novo');
});

test('0065: registar outra vez o mesmo Chrome mantém a chave; a chave só serve para os pedidos do dono', async () => {
  await clean();
  const key = await register(ana, 'pc');
  assert.equal(await register(ana, 'pc'), key);
  const ruiKey = await register(rui, 'pc');
  assert.notEqual(ruiKey, key);
  await send(ana, bmw);
  assert.equal(await ping(ruiKey), null);
  assert.equal(await ping('00000000-0000-4000-8000-00000000dead'), null, 'chave inventada');
});

test('0065: cada um só vê e mexe nos seus; sem o separador Partilhas, nada', async () => {
  await clean();
  await register(ana, 'pc');
  const id = await send(ana, bmw);
  assert.equal((await asUser(rui, () => db.query('select id from fb_fast_remote'))).rows.length, 0);
  assert.equal((await asUser(rui, () => db.query('select id from fb_fast_devices'))).rows.length, 0);
  assert.equal(await claim(rui, id, 'pc'), null);
  await assert.rejects(send(rui, bmw), /anúncio/i);
  await assert.rejects(send(mec, bmw), /anúncio/i);
  await assert.rejects(asUser(null, () => db.query('select * from fb_fast_remote'), 'anon'), /permission denied/);
  await assert.rejects(asUser(null, () => db.query('select * from fb_fast_devices'), 'anon'), /permission denied/);
  for (const sql of [`select fb_fast_remote_send('${bmw}')`, `select fb_fast_remote_claim('${id}','x')`, `select fb_fast_remote_cancel('${id}')`, `select fb_fast_device_register('x',null)`])
    await assert.rejects(asUser(null, () => db.query(sql), 'anon'), /permission denied/, sql);
  assert.equal((await row(id)).status, 'pending');
});

test('0065: um Chrome dedicado a uma conta só recebe os pedidos dela', async () => {
  await clean();
  const only = await register(ana, 'pc-pessoal', pessoal);
  const any = await register(ana, 'pc');
  const id = await send(ana, bmw);
  assert.equal(await ping(only), null);
  assert.equal(await ping(any), id);
  const id2 = await send(ana, audi);
  assert.equal(await ping(only), id2);
});

test('0065: espera se a conta, ou o Chrome, estiver a meio de outro trabalho', async () => {
  await clean();
  const key = await register(ana, 'pc');
  const id = await send(ana, bmw);
  // A conta do anúncio está a ser usada noutro Chrome.
  await as(ana, `select fb_fast_claim($1,'outro','{}'::jsonb)`, [stand]);
  assert.equal(await ping(key), null);
  assert.equal(await claim(ana, id, 'pc'), null);
  await as(ana, `select fb_fast_release($1,'outro')`, [stand]);
  // Este Chrome está a partilhar com outra conta: só faz uma coisa de cada vez.
  await as(ana, `select fb_fast_claim($1,'pc','{}'::jsonb)`, [pessoal]);
  assert.equal(await ping(key), null);
  assert.equal(await claim(ana, id, 'pc'), null);
  await as(ana, `select fb_fast_release($1,'pc')`, [pessoal]);
  assert.equal(await ping(key), id);
  // Um trabalho abandonado há mais de 3 minutos não conta.
  await db.query(`update fb_fast_accounts set worker=jsonb_build_object('chrome','outro','at',now()-interval '4 minutes') where id=$1`, [stand]);
  assert.equal(await claim(ana, id, 'pc'), bmw);
});

test('0065: um pedido com mais de 1 hora já não corre, e não impede um novo', async () => {
  await clean();
  const key = await register(ana, 'pc');
  const old = await send(ana, bmw);
  await db.query(`update fb_fast_remote set created_at=now()-interval '61 minutes' where id=$1`, [old]);
  assert.equal(await ping(key), null);
  assert.equal(await claim(ana, old, 'pc'), null);
  const fresh = await send(ana, bmw);
  assert.notEqual(fresh, old);
  assert.equal((await row(old)).status, 'failed');
  // O computador desligou-se a meio: ao fim de 3 minutos pode-se pedir de novo.
  await claim(ana, fresh, 'pc');
  await db.query(`update fb_fast_remote set beat_at=now()-interval '4 minutes' where id=$1`, [fresh]);
  assert.notEqual(await send(ana, bmw), fresh);
});

test('0065: cancelar antes de começar, ou parar a meio', async () => {
  await clean();
  const key = await register(ana, 'pc');
  const a = await send(ana, bmw);
  await as(ana, 'select fb_fast_remote_cancel($1)', [a]);
  assert.equal(await ping(key), null);
  assert.equal(await claim(ana, a, 'pc'), null);
  const b = await send(ana, bmw);
  await claim(ana, b, 'pc');
  await as(ana, 'select fb_fast_remote_cancel($1)', [b]);
  assert.equal(await beat(ana, b), 'cancelled', 'o computador fica a saber que é para parar');
  await as(ana, 'select fb_fast_remote_finish($1,$2,$3)', [b, true, '1 publicado.']);
  const r = await row(b);
  assert.equal(r.status, 'cancelled', 'parado continua parado');
  assert.equal(r.message, '1 publicado.', 'mas diz quantos já tinham ido');
});

test('0065: o sinal do computador fica registado', async () => {
  await clean();
  const key = await register(ana, 'pc');
  await db.exec(`update fb_fast_devices set last_seen_at=now()-interval '1 day'`);
  await ping(key);
  assert.ok((await one(`select last_seen_at > now()-interval '1 minute' ok from fb_fast_devices`)).ok);
});

test('0065: pode correr-se mais do que uma vez', async () => {
  const { readFile } = await import('node:fs/promises');
  await db.exec(await readFile('supabase/migrations/0065_partilhar_remotamente.sql', 'utf8'));
});

// ---------------------------------------------------------------------------
// O que o telemóvel mostra
// ---------------------------------------------------------------------------
const NOW = Date.parse('2027-01-02T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const request = (over = {}) => ({
  id: 'r', ad_id: 'ad', account_id: 'c', status: 'pending', message: '',
  beat_at: null, created_at: ago(0.5), finished_at: null, ...over,
});
const pc = (over = {}) => ({ id: 'd', account_id: null, last_seen_at: ago(0.5), ...over });

test('remoto: um computador conta como ligado até 3 minutos sem sinal, e só para as contas dele', () => {
  const { onlineDevice } = load('src/lib/fb-fast-remote.ts');
  assert.ok(onlineDevice([pc()], 'c', NOW));
  assert.ok(onlineDevice([pc({ account_id: 'c' })], 'c', NOW));
  assert.equal(onlineDevice([pc({ account_id: 'x' })], 'c', NOW), null);
  assert.equal(onlineDevice([pc({ last_seen_at: ago(4) })], 'c', NOW), null);
  assert.equal(onlineDevice([], 'c', NOW), null);
});

test('remoto: o aviso diz o que se passa em cada fase', () => {
  const { remoteNotice } = load('src/lib/fb-fast-remote.ts');
  const say = (r, devices = [pc()], worker = null) => remoteNotice(r, devices, worker, NOW);

  assert.equal(say(request()).open, true);
  assert.match(say(request()).text, /começa dentro de/);
  assert.match(say(request({ created_at: ago(5) })).text, /ligado, mas ainda não começou/);
  assert.match(say(request(), [pc({ last_seen_at: ago(30) })]).text, /Nenhum computador ligado/);
  assert.match(say(request(), []).text, /Ainda não há nenhum computador preparado/);

  const running = request({ status: 'running', beat_at: ago(0.2) });
  assert.match(say(running, [pc()], { chrome: 'pc', done: 2, total: 5, at: ago(0.1) }).text, /2 de 5/);
  assert.equal(say(running).open, true);
  // Sem sinal de vida há mais de 3 minutos: pode-se pedir outra vez.
  const lost = say(request({ status: 'running', beat_at: ago(4) }));
  assert.equal(lost.open, false);
  assert.match(lost.text, /deixou de responder/);

  const late = say(request({ created_at: ago(61) }));
  assert.equal(late.open, false);
  assert.match(late.text, /Nenhum computador foi buscar/);

  assert.match(say(request({ status: 'done', message: '3 de 3 publicados.', finished_at: ago(1) })).text, /3 de 3 publicados/);
  const bad = say(request({ status: 'failed', message: 'Sem sessão no Facebook.', finished_at: ago(1) }));
  assert.equal(bad.tone, 'bad');
  assert.match(bad.text, /Sem sessão no Facebook/);
  assert.match(say(request({ status: 'cancelled', message: '1 de 3 publicados.', finished_at: ago(1) })).text, /1 de 3 publicados/);
});

test('remoto: o resultado que volta para o telemóvel', () => {
  const { remoteResult } = load('src/lib/fb-fast-remote.ts');
  const r = (...a) => JSON.parse(JSON.stringify(remoteResult(...a)));
  assert.deepEqual(r({ published: 3, tried: 3 }, null), { ok: true, message: '3 de 3 publicados.' });
  assert.deepEqual(r({ published: 1, tried: 1 }, null), { ok: true, message: '1 de 1 publicado.' });
  assert.deepEqual(r({ published: 2, tried: 3 }, 'Limite do Facebook.'), { ok: false, message: '2 de 3 publicados. Limite do Facebook.' });
  assert.deepEqual(r(null, 'Sem login guardado.'), { ok: false, message: 'Sem login guardado.' });
  assert.equal(r(null, null).ok, false);
});
