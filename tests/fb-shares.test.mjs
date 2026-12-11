// Partilhas no Facebook (modo Fast): regras comuns (tipo de grupo, chaves,
// links, versão da extensão), o separador no menu e nas permissões, e que o
// modo antigo («Low») já não existe.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, access } from 'node:fs/promises';
import { createLoader } from './support/load-ts.mjs';
import { bootDatabase, addUser } from './support/pglite.mjs';

const load = createLoader();
const fb = load('src/lib/fb-shares.ts');
const perms = load('src/lib/permissions.ts');

test('tipo de grupo pelo nome: carros, motas, vendas em geral, peças, outros artigos', () => {
  assert.equal(fb.groupCategory('AUTOMÓVEIS SANTO TIRSO'), 'carros');
  assert.equal(fb.groupCategory('Carros usados Porto'), 'carros');
  assert.equal(fb.groupCategory('Motas e Scooters Norte'), 'motas');
  assert.equal(fb.groupCategory('Compra e venda de carros e motas'), 'carros_motas');
  assert.equal(fb.groupCategory('Marketplace Portugal, Compra & Venda ✔️'), 'vendas');
  assert.equal(fb.groupCategory('Vendas e Trocas Braga'), 'vendas');
  assert.equal(fb.groupCategory('Peças auto usadas'), 'pecas');
  assert.equal(fb.groupCategory('Clássicos de Portugal'), 'classicos');
  assert.equal(fb.groupCategory('Venda de Bilhetes Concertos'), 'outros');
  assert.equal(fb.groupCategory('Amigos de Fafe'), 'sem_tipo');
});

test('chaves dos grupos e links do Facebook', () => {
  assert.equal(fb.groupKeyFromUrl('https://www.facebook.com/groups/1617975431796410/permalink/1/'), '1617975431796410');
  assert.equal(fb.groupKeyFromUrl('https://web.facebook.com/groups/carros.norte/'), 'carros.norte');
  assert.equal(fb.groupKeyFromUrl('https://www.facebook.com/groups/joins/'), null);
  assert.equal(fb.groupKeyFromUrl('https://evil.example/groups/1/'), null);
  assert.equal(fb.manualGroupKey('  Carros   Usados Pórto '), 'nome:carros usados porto');
  assert.equal(fb.normalizeName('ÁUTO  Pórto'), 'auto porto');
  assert.equal(fb.isFacebookUrl('https://www.facebook.com/marketplace/item/1/'), true);
  assert.equal(fb.isFacebookUrl('http://www.facebook.com/x'), false);
  assert.equal(fb.isFacebookUrl('https://facebook.com.evil.example/'), false);
});

test('aviso de extensão desatualizada', () => {
  assert.equal(fb.isOlderVersion('1.0.0', '1.0.4'), true);
  assert.equal(fb.isOlderVersion('1.0.9', '1.1'), true);
  assert.equal(fb.isOlderVersion('1.0.10', '1.0.9'), false);
  assert.equal(fb.isOlderVersion('1.0.4', '1.0.4'), false);
  assert.equal(fb.isOlderVersion('2.0.0', '1.9.9'), false);
  assert.equal(fb.isOlderVersion('lixo', '1.0.4'), false);
});

test('o separador Partilhas existe no menu e nas permissões', () => {
  const nav = load('src/components/admin/admin-nav.ts');
  assert.ok(perms.ALL_SECTIONS.includes('partilhas'));
  assert.ok(nav.ADMIN_NAV.some((i) => i.href === '/admin/partilhas' && i.section === 'partilhas'));
  assert.ok(nav.ADMIN_NAV_GROUPS.some((g) => g.hrefs.includes('/admin/partilhas')));
  assert.equal(perms.canAccess('vendedor', [], 'partilhas'), true);
  assert.equal(perms.canAccess('vendedor', ['dashboard', 'carros'], 'partilhas'), false);
  assert.equal(perms.canAccess('mecanico', [], 'partilhas'), false);
});

test('só há o modo Fast: /admin/partilhas leva lá (com o horário) e o modo antigo foi apagado', async () => {
  const page = await readFile('src/app/admin/(dashboard)/partilhas/page.tsx', 'utf8');
  assert.match(page, /redirect\(/);
  assert.match(page, /\/admin\/partilhas\/fast\?auto=/, 'um horário aberto em /admin/partilhas?auto= continua a correr');
  const layout = await readFile('src/app/admin/(dashboard)/partilhas/layout.tsx', 'utf8');
  assert.doesNotMatch(layout, /SharesTabs/);
  for (const gone of [
    'extension/manifest.json',
    'src/components/admin/SharesPanel.tsx',
    'src/components/admin/SharesTabs.tsx',
    'src/lib/fb-shares-queries.ts',
    'src/lib/actions/fb-shares.ts',
    'src/lib/actions/fb-discovery.ts',
    'src/lib/fb-extension.ts',
  ])
    await assert.rejects(access(gone), `${gone} já não existe`);
  // O script da página do Facebook vive na extensão Fast (não é uma cópia gerada).
  const gitignore = await readFile('.gitignore', 'utf8');
  assert.doesNotMatch(gitignore, /extension-fast\/fb-page\.js/);
  await access('extension-fast/fb-page.js');
  const build = await readFile('scripts/build-extension.mjs', 'utf8');
  assert.doesNotMatch(build, /"extension"/);
});

test('has_section_for na BD bate certo com os acessos por defeito do TypeScript', async () => {
  const db = await bootDatabase();
  const chefe = '00000000-0000-4000-8000-0000000000a5';
  const ana = '00000000-0000-4000-8000-0000000000a2';
  const mecanico = '00000000-0000-4000-8000-0000000000a6';
  const semAcesso = '00000000-0000-4000-8000-0000000000a4';
  await addUser(db, chefe, 'chefe');
  await addUser(db, ana, 'vendedor', 'Ana');
  await addUser(db, mecanico, 'mecanico');
  await addUser(db, semAcesso, 'vendedor', 'Sem acesso');
  await db.query("update public.profiles set allowed_sections=array['dashboard','carros'] where id=$1", [semAcesso]);
  const one = async (sql, params) => (await db.query(sql, params)).rows[0];
  for (const [id, role] of [[chefe, 'chefe'], [ana, 'vendedor']]) {
    for (const s of perms.ALL_SECTIONS) {
      if (s === 'dashboard' || s === 'horas') continue; // sempre/pessoais, tratados à parte
      const { ok } = await one('select public.has_section_for($1,$2) ok', [id, s]);
      assert.equal(ok, perms.DEFAULT_SECTIONS[role].includes(s), `${role} → ${s}`);
    }
  }
  assert.equal((await one("select public.has_section_for($1,'partilhas') ok", [mecanico])).ok, false);
  assert.equal((await one("select public.has_section_for($1,'partilhas') ok", [semAcesso])).ok, false);
});
