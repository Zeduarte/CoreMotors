// O servidor MCP do backoffice (src/lib/mcp), a correr contra as migrações
// verdadeiras em PGlite, com o RLS de cada utilizador: um cliente MCP oficial
// liga-se em memória e chama TODAS as ferramentas, como o Claude faria.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { bootDatabase, addUser } from './support/pglite.mjs';
import { createRestClient } from './support/pglite-rest.mjs';
import { createLoader } from './support/load-ts.mjs';

const require = createRequire(import.meta.url);
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');

process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'https://placeholder.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'placeholder-anon-key';

const db = await bootDatabase();
const admin = '00000000-0000-4000-8000-0000000000a1';
const seller = '00000000-0000-4000-8000-0000000000b1';
const mech = '00000000-0000-4000-8000-0000000000d1';
await addUser(db, admin, 'admin', 'Ana Admin');
await addUser(db, seller, 'vendedor', 'Vasco Vendedor');
await addUser(db, mech, 'mecanico', 'Mário Mecânico');
await db.query('update profiles set is_owner = true, username = $2 where id = $1', [admin, 'ana']);
await db.query('insert into site_settings(id) values (1) on conflict (id) do nothing');
await db.query('update site_settings set workshop_hourly_rate = 30 where id = 1');

let current = null;
const serviceClient = createRestClient(db, null, { role: 'service_role' });
const as = (id) => { current = createRestClient(db, id); };
const olxQueued = [];
const load = createLoader({
  '@/lib/supabase/server': { createClient: async () => current },
  '@/lib/supabase/admin': { createAdminClient: () => serviceClient },
  'next/cache': { revalidatePath() {}, revalidateTag() {}, unstable_cache: (fn) => fn },
  'next/server': { after() {} },
  'next/navigation': {
    redirect(to) { const e = new Error(`NEXT_REDIRECT ${to}`); e.digest = `NEXT_REDIRECT;replace;${to};307;`; throw e; },
    notFound() { const e = new Error('NEXT_NOT_FOUND'); e.digest = 'NEXT_NOT_FOUND'; throw e; },
  },
  '@/lib/notifications-kick': { deliverNotificationsSoon() {} },
  '@/lib/site-types-query': { getSiteVehicleTypes: async () => ['car', 'motorcycle'] },
  '@/lib/olx/queue': {
    queueOlxSync: async (ids) => { olxQueued.push(...ids); },
    olxAdvertIds: async () => [],
    retireOlxAdverts: async () => {},
    carsWithExpiredReservations: async () => [],
  },
});

const { createMcpServer } = load('src/lib/mcp/server.ts');

async function connect() {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer();
  await server.connect(serverT);
  const client = new Client({ name: 'teste', version: '1.0.0' });
  await client.connect(clientT);
  return client;
}
const client = await connect();
const called = new Set();

/** Chama uma ferramenta como `who`; devolve { error, data }. */
async function call(who, name, args = {}) {
  as(who);
  called.add(name);
  const res = await client.callTool({ name, arguments: args });
  const text = res.content?.[0]?.text ?? '';
  if (res.isError) return { error: text };
  return { data: JSON.parse(text) };
}
async function ok(who, name, args) {
  const r = await call(who, name, args);
  assert.equal(r.error, undefined, `${name}: ${r.error}`);
  return r.data;
}

const { tools } = await client.listTools();
const byName = new Map(tools.map((t) => [t.name, t]));

await test('mcp: lista as ferramentas com descrição, esquema e anotações coerentes', () => {
  assert.ok(tools.length >= 90, `só ${tools.length} ferramentas`);
  for (const t of tools) {
    assert.ok(t.description && t.description.length > 10, `${t.name} sem descrição`);
    assert.equal(t.inputSchema.type, 'object', t.name);
    assert.equal(typeof t.annotations?.readOnlyHint, 'boolean', t.name);
    if (/^(listar|obter|resumo|estatisticas|margem|viaturas_paradas|vendas|erros)_?/.test(t.name)) {
      assert.equal(t.annotations.readOnlyHint, true, `${t.name} devia ser só de leitura`);
    }
    if (/^apagar_|^remover_|^mudar_estado|^concluir_venda|^cancelar_reserva|^despublicar|^editar_acessos/.test(t.name)) {
      assert.equal(t.annotations.destructiveHint, true, `${t.name} devia ser destrutiva`);
    }
    if (t.annotations.readOnlyHint) assert.equal(t.annotations.destructiveHint, false, t.name);
  }
  // Todas as listagens são paginadas.
  for (const t of tools.filter((x) => x.name.startsWith('listar_') && !['listar_integracoes', 'listar_equipa', 'listar_fotos_viatura'].includes(x.name))) {
    assert.ok(t.inputSchema.properties.limite && t.inputSchema.properties.pagina, `${t.name} sem paginação`);
    assert.equal(t.inputSchema.properties.limite.maximum, 100, t.name);
  }
});

await test('mcp: recursos de referência e prompts', async () => {
  const { resources } = await client.listResources();
  assert.deepEqual(resources.map((r) => r.uri).sort(), [
    'backoffice://referencia/categorias-gastos', 'backoffice://referencia/estados-lead', 'backoffice://referencia/estados-viatura',
    'backoffice://referencia/marcas-modelos', 'backoffice://referencia/opcoes-viatura',
  ]);
  for (const r of resources) {
    const { contents } = await client.readResource({ uri: r.uri });
    assert.ok(JSON.parse(contents[0].text), r.uri);
  }
  const gastos = JSON.parse((await client.readResource({ uri: 'backoffice://referencia/categorias-gastos' })).contents[0].text);
  assert.equal(gastos.categorias.parts, 'Peças');
  const { prompts } = await client.listPrompts();
  assert.deepEqual(prompts.map((p) => p.name).sort(), ['analisar_stock_parado', 'descricao_anuncio', 'responder_lead', 'resumo_do_dia']);
  const p = await client.getPrompt({ name: 'descricao_anuncio', arguments: { viatura: 'AA-00-AA' } });
  assert.match(p.messages[0].content.text, /AA-00-AA/);
});

await test('mcp: parâmetros validados com erro legível', async () => {
  const r = await call(admin, 'obter_lead', { id: 'não-é-uuid' });
  assert.match(r.error, /id inválido/);
  const big = await call(admin, 'listar_viaturas', { limite: 1000 });
  assert.match(big.error, /limite/);
});

let carId;
let carId2;
await test('mcp viaturas: criar, listar com filtros, obter, editar, destacar, duplicar, estados', async () => {
  const created = await ok(admin, 'criar_viatura', {
    make: 'bmw', model: '320d', variant: 'Pack M', year: 2019, mileage: 85000, fuel: 'Diesel', transmission: 'Automática',
    body: 'Berlina', price: 24900, license_plate: 'AA-11-BB', extras: ['GPS', 'Bancos aquecidos'],
  });
  carId = created.id;
  assert.ok(carId);
  const c2 = await ok(admin, 'criar_viatura', { make: 'Renault', model: 'Clio', year: 2021, mileage: 30000, fuel: 'Gasolina', transmission: 'Manual', body: 'Citadino', price: 13500 });
  carId2 = c2.id;
  // Obrigatórios em falta → erro com o campo.
  const bad = await call(admin, 'criar_viatura', { make: 'X', model: 'Y', year: 2020, mileage: 1, fuel: 'Diesel', transmission: 'Manual', body: 'SUV' });
  assert.match(bad.error, /preço|price/i);

  let list = await ok(admin, 'listar_viaturas', { marca: 'BMW' });
  assert.equal(list.total, 1);
  assert.equal(list.resultados[0].viatura, 'BMW 320d Pack M', 'marca canónica');
  list = await ok(admin, 'listar_viaturas', { preco_max: 20000, combustivel: 'Gasolina' });
  assert.deepEqual(list.resultados.map((c) => c.id), [carId2]);
  list = await ok(admin, 'listar_viaturas', { limite: 1, pagina: 2, ordenar: 'preco_desc' });
  assert.equal(list.total, 2);
  assert.equal(list.resultados[0].id, carId2);
  assert.equal(list.tem_mais, false);

  const car = await ok(admin, 'obter_viatura', { viatura: 'AA-11-BB' });
  assert.equal(car.id, carId);
  assert.equal(car.estado_label, 'Rascunho');
  assert.ok(car.financeiro, 'o admin vê os custos');

  await ok(admin, 'editar_viatura', { viatura: carId, price: 23900, tagline: 'Muito estimado' });
  const after = await ok(admin, 'obter_viatura', { viatura: carId });
  assert.equal(after.price, 23900);
  assert.equal(after.tagline, 'Muito estimado');
  assert.deepEqual(after.extras, ['GPS', 'Bancos aquecidos'], 'os outros campos ficam');

  await ok(admin, 'destacar_viatura', { viatura: carId, destaque: true });
  assert.equal((await ok(admin, 'obter_viatura', { viatura: carId })).featured, true);

  const dup = await ok(admin, 'duplicar_viatura', { viatura: carId2 });
  assert.ok(dup.id);

  await ok(admin, 'mudar_estado_viatura', { viatura: carId, estado: 'published' });
  assert.equal((await ok(admin, 'obter_viatura', { viatura: carId })).status, 'published');
  assert.ok(olxQueued.includes(carId), 'o OLX acompanha a mudança');
  const sold = await call(admin, 'mudar_estado_viatura', { viatura: carId2, estado: 'sold' });
  assert.match(sold.error, /preco_venda/);

  const lote = await ok(admin, 'mudar_estado_viaturas_lote', { ids: [carId2, dup.id], estado: 'published' });
  assert.equal(lote.ok, true);
  await ok(admin, 'mudar_estado_viatura', { viatura: dup.id, estado: 'draft' });
  await ok(admin, 'apagar_viatura', { viatura: dup.id, confirmar: true });
  assert.match((await call(admin, 'obter_viatura', { viatura: dup.id })).error, /não encontrada/);
});

await test('mcp fotos: listar, recusar endereços inseguros, e o resto com ids válidos', async () => {
  const fotos = await ok(admin, 'listar_fotos_viatura', { viatura: carId });
  assert.equal(fotos.total, 0);
  const media = (await db.query(`insert into car_media(car_id, storage_path, position, is_cover) values ($1, $2, 0, true), ($1, $3, 1, false) returning id`,
    [carId, `${carId}/11111111-1111-4111-8111-111111111111.jpg`, `${carId}/22222222-2222-4222-8222-222222222222.jpg`])).rows.map((r) => r.id);
  const bad = await call(admin, 'adicionar_fotos_viatura', { viatura: carId, urls: ['http://127.0.0.1/x.jpg'] });
  assert.match(bad.error, /https|permitido/);
  const local = await call(admin, 'adicionar_fotos_viatura', { viatura: carId, urls: ['https://localhost/x.jpg'] });
  assert.match(local.error, /não permitido/);
  await ok(admin, 'reordenar_fotos_viatura', { viatura: carId, ids: [media[1], media[0]] });
  await ok(admin, 'definir_capa_viatura', { viatura: carId, foto_id: media[1] });
  await ok(admin, 'editar_texto_foto', { foto_id: media[1], alt: 'Frente' });
  const listed = await ok(admin, 'listar_fotos_viatura', { viatura: carId });
  assert.equal(listed.fotos.find((f) => f.capa).id, media[1]);
  await ok(admin, 'remover_foto_viatura', { viatura: carId, foto_id: media[0] });
  assert.equal((await ok(admin, 'listar_fotos_viatura', { viatura: carId })).total, 1);
});

await test('mcp anúncios: site e portais, estatísticas, registos e OLX', async () => {
  let list = await ok(admin, 'listar_anuncios', { plataforma: 'site', estado: 'ativos' });
  assert.ok(list.resultados.some((a) => a.viatura_id === carId));
  const anuncio = await ok(admin, 'obter_anuncio', { viatura: carId });
  assert.equal(anuncio.site.visivel, true);
  await ok(admin, 'publicar_anuncio', { viatura: carId, plataformas: ['olx'] });
  assert.deepEqual((await ok(admin, 'obter_viatura', { viatura: carId })).channels, ['olx']);
  const soon = await call(admin, 'publicar_anuncio', { viatura: carId, plataformas: ['standvirtual'] });
  assert.match(soon.error, /brevemente/i);
  await ok(admin, 'despublicar_anuncio', { viatura: carId, plataformas: ['olx'] });
  assert.deepEqual((await ok(admin, 'obter_viatura', { viatura: carId })).channels, []);
  await ok(admin, 'despublicar_anuncio', { viatura: carId2 });
  assert.equal((await ok(admin, 'obter_viatura', { viatura: carId2 })).status, 'draft');
  await ok(admin, 'publicar_anuncio', { viatura: carId2 });
  assert.equal((await ok(admin, 'obter_viatura', { viatura: carId2 })).status, 'published');

  await db.query('insert into car_views(car_id, slug) values ($1, $2), ($1, $2)', [carId, 'x']);
  const stats = await ok(admin, 'estatisticas_anuncio', { viatura: carId });
  assert.equal(stats.site.visualizacoes_total, 2);

  await ok(admin, 'registar_anuncio_portal', { viatura: carId, plataforma: 'custojusto', url: 'https://www.custojusto.pt/x' });
  list = await ok(admin, 'listar_anuncios', { plataforma: 'custojusto', estado: 'ativos' });
  assert.equal(list.total, 1);
  await ok(admin, 'apagar_registo_anuncio_portal', { registo_id: list.resultados[0].id });
  assert.equal((await ok(admin, 'listar_anuncios', { plataforma: 'custojusto', estado: 'todos' })).total, 0);

  assert.equal((await ok(admin, 'listar_anuncios_olx', {})).total, 0);
  // Sem OLX configurado: erros legíveis, nunca uma exceção.
  for (const [name, args] of [
    ['repetir_sincronizacao_olx', { viatura: carId }],
    ['importar_anuncios_olx', {}],
    ['associar_anuncio_olx', { anuncio_olx_id: 1, viatura: carId }],
    ['confirmar_sugestoes_olx', {}],
    ['criar_viatura_de_anuncio_olx', { anuncio_olx_id: 1 }],
    ['ativar_anuncio_olx', { anuncio_olx_id: 1, ativo: false }],
  ]) {
    const r = await call(admin, name, args);
    assert.ok(r.error === undefined || !/Erro inesperado/.test(r.error), `${name}: ${r.error}`);
  }
});

let leadId;
await test('mcp contactos: criar, filtrar, seguir, reservar, vender', async () => {
  const lead = await ok(admin, 'criar_lead', { nome: 'João Cliente', telefone: '912345678', mensagem: 'Ainda está disponível?', viatura: carId, origem: 'contact' });
  leadId = lead.id;
  assert.match((await call(admin, 'criar_lead', { nome: 'Sem contacto' })).error, /telefone ou o email/);

  let list = await ok(admin, 'listar_leads', { prioridade: 'sem_resposta' });
  assert.ok(list.resultados.some((l) => l.id === leadId));
  list = await ok(admin, 'listar_leads', { viatura: 'AA-11-BB', pesquisa: 'joão' });
  assert.equal(list.total, 1);
  list = await ok(admin, 'listar_leads', { origem: 'finance' });
  assert.equal(list.total, 0);

  await ok(admin, 'adicionar_nota_lead', { id: leadId, tipo: 'call', texto: 'Ligou a pedir fotos.' });
  await ok(admin, 'marcar_lead_contactado', { id: leadId });
  await ok(admin, 'atribuir_lead', { id: leadId, responsavel: seller });
  await ok(admin, 'definir_proxima_acao_lead', { id: leadId, acao: 'Enviar proposta', quando: new Date(Date.now() + 86400000).toISOString() });
  await ok(admin, 'definir_proxima_acao_lead', { id: leadId, adiar: 'tomorrow' });
  await ok(admin, 'guardar_notas_lead', { id: leadId, notas: 'Quer retoma de um Golf.' });
  await ok(admin, 'atualizar_estado_lead', { id: leadId, estado: 'proposal' });
  assert.match((await call(admin, 'atualizar_estado_lead', { id: leadId, estado: 'lost' })).error, /motivo/);
  await ok(admin, 'associar_lead_viatura', { id: leadId, viatura: carId });
  const full = await ok(admin, 'obter_lead', { id: leadId });
  assert.equal(full.estado_id, 'proposal');
  assert.equal(full.responsavel, 'Vasco Vendedor');
  assert.equal(full.notas, 'Quer retoma de um Golf.');
  assert.ok(full.atividades.length >= 2);
  assert.ok((await ok(admin, 'listar_equipa', {})).some((p) => p.id === seller));

  const expiry = new Date(Date.now() + 3 * 86400000).toISOString();
  await ok(admin, 'reservar_viatura', { lead_id: leadId, expira_em: expiry, sinal: 500 });
  assert.equal((await ok(admin, 'obter_viatura', { viatura: carId })).status, 'reserved');
  const reservas = (await ok(admin, 'obter_lead', { id: leadId })).reservas;
  await ok(admin, 'confirmar_sinal_reserva', { reserva_id: reservas[0].id });
  await ok(admin, 'cancelar_reserva', { reserva_id: reservas[0].id });
  assert.equal((await ok(admin, 'obter_viatura', { viatura: carId })).status, 'published');

  await ok(admin, 'definir_compra_viatura', { viatura: carId, data_aquisicao: '2026-01-10', preco_compra: 18000 });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(new Date());
  await ok(admin, 'concluir_venda', { lead_id: leadId, preco: 23500, data: today });
  assert.equal((await ok(admin, 'obter_viatura', { viatura: carId })).status, 'sold');
  assert.equal((await ok(admin, 'obter_lead', { id: leadId })).estado_id, 'won');
});

await test('mcp visitas: agendar (contacto novo e existente), listar, confirmar, resultado', async () => {
  const when = new Date(Date.now() + 2 * 86400000).toISOString();
  await ok(admin, 'agendar_visita', { quando: when, nome: 'Maria Visita', telefone: '913333333', viatura: carId2 });
  const visitas = await ok(admin, 'listar_visitas', {});
  const v = visitas.resultados.find((x) => x.name === 'Maria Visita');
  assert.ok(v);
  await ok(admin, 'agendar_visita', { quando: new Date(Date.now() + 3 * 86400000).toISOString(), lead_id: v.id });
  const conf = await call(admin, 'confirmar_visita', { lead_id: v.id });
  assert.ok(!conf.error || !/Erro inesperado/.test(conf.error), conf.error);
  await ok(admin, 'resultado_visita', { lead_id: v.id, resultado: 'done' });
  const past = await call(admin, 'agendar_visita', { quando: '2020-01-01T10:00:00Z', lead_id: v.id });
  assert.ok(past.error);
});

await test('mcp gastos: registar, listar, obter, editar, resumo, apagar, valor/hora', async () => {
  const g = await ok(admin, 'registar_gasto', { viatura: carId2, categoria: 'transport', descricao: 'Reboque', valor: 120, data: '2026-03-02' });
  assert.equal(g.ok, true);
  await ok(admin, 'registar_gasto', { viatura: carId2, categoria: 'parts', descricao: 'Pneus', valor: 400, data: '2026-03-05' });
  let list = await ok(admin, 'listar_gastos', { viatura: carId2 });
  assert.equal(list.total, 2);
  list = await ok(admin, 'listar_gastos', { categoria: 'parts', pesquisa: 'pneu' });
  assert.equal(list.total, 1);
  const id = list.resultados[0].id;
  assert.equal((await ok(admin, 'obter_gasto', { id })).valor, 400);
  await ok(admin, 'editar_gasto', { id, valor: 380, viatura: carId });
  assert.equal((await ok(admin, 'obter_gasto', { id })).viatura_id, carId);
  const resumo = await ok(admin, 'resumo_gastos', { de: '2026-01-01', ate: '2026-12-31' });
  assert.equal(resumo.total, 500);
  assert.equal(resumo.por_categoria['Transporte'], 120);
  assert.equal(resumo.por_mes['2026-03'], 500);
  await ok(admin, 'apagar_gasto', { id });
  assert.equal((await ok(admin, 'listar_gastos', {})).total, 1);
  await ok(admin, 'definir_valor_hora_viatura', { viatura: carId2, valor_hora: 40 });
  await ok(admin, 'definir_valor_hora_viatura', { viatura: carId2, valor_hora: null });
  // O vendedor não tem Custos e margens.
  assert.match((await call(seller, 'listar_gastos', {})).error, /não tem acesso/);
});

let workshopCar;
await test('mcp oficina: entrada, horas (abrir, terminar, editar, apagar), material, resumo, tarefas, preparada', async () => {
  const w = await ok(mech, 'criar_viatura_oficina', { nome: 'Peugeot 208', matricula: '11-zz-22', tipo: 'car' });
  workshopCar = w.id;
  assert.ok(workshopCar);
  const naOficina = await ok(mech, 'listar_viaturas_oficina', {});
  assert.ok(naOficina.resultados.some((v) => v.id === workshopCar));
  await ok(mech, 'registar_horas_oficina', { viatura: workshopCar, data: '2026-03-10', inicio: '09:00', fim: '11:30', descricao: 'Revisão' });
  await ok(mech, 'registar_horas_oficina', { viatura: workshopCar, data: '2026-03-10', inicio: '14:00' });
  assert.match((await call(mech, 'registar_horas_oficina', { viatura: workshopCar, inicio: '10:00', fim: '09:00' })).error, /antes do início/);
  const abertos = await ok(mech, 'listar_horas_oficina', { em_aberto: true });
  assert.equal(abertos.total, 1);
  await ok(mech, 'terminar_horas_oficina', { id: abertos.resultados[0].id, fim: '16:00' });
  const all = await ok(mech, 'listar_horas_oficina', { viatura: workshopCar, pessoa: 'eu' });
  assert.equal(all.total, 2);
  const edited = await ok(mech, 'editar_horas_oficina', { id: all.resultados[0].id, fim: '17:00' });
  assert.equal(edited.horas, 3);
  await ok(mech, 'registar_material_oficina', { viatura: workshopCar, descricao: 'Óleo', valor: 45, data: '2026-03-10' });
  const resumo = await ok(admin, 'resumo_oficina', { de: '2026-03-01', ate: '2026-03-31' });
  assert.equal(resumo.horas_total, 5.5);
  assert.equal(resumo.custo_mao_de_obra, 165, '5,5 h × 30 €');
  const mechResumo = await ok(mech, 'resumo_oficina', { de: '2026-03-01', ate: '2026-03-31' });
  assert.match(String(mechResumo.custo_mao_de_obra), /sem acesso/, 'o mecânico não vê custos');
  const custos = await db.query('select id from vehicle_costs where car_id = $1', [workshopCar]);
  await ok(mech, 'apagar_material_oficina', { id: custos.rows[0].id });
  await ok(mech, 'apagar_horas_oficina', { id: all.resultados[1].id });

  await ok(admin, 'guardar_tarefa_preparacao', { viatura: workshopCar, titulo: 'Polimento', prazo: '2026-03-20' });
  const tarefas = await ok(admin, 'listar_tarefas_preparacao', { viatura: workshopCar });
  assert.equal(tarefas.total, 1);
  await ok(admin, 'guardar_tarefa_preparacao', { id: tarefas.resultados[0].id, viatura: workshopCar, titulo: 'Polimento', estado: 'done' });
  assert.equal((await ok(admin, 'listar_tarefas_preparacao', { estado: ['done'] })).total, 1);

  await ok(mech, 'marcar_viatura_preparada', { viatura: workshopCar });
  assert.equal((await ok(admin, 'obter_viatura', { viatura: workshopCar })).status, 'prepared');
  await ok(admin, 'devolver_viatura_oficina', { viatura: workshopCar });
  assert.equal((await ok(admin, 'listar_viaturas', { estado: ['workshop'] })).total, 1);
  // O mecânico não vê viaturas nem contactos.
  assert.match((await call(mech, 'listar_viaturas', {})).error, /não tem acesso/);
  assert.match((await call(mech, 'listar_leads', {})).error, /não tem acesso/);
});

await test('mcp horas da equipa: registar, listar com total, editar, apagar', async () => {
  await ok(seller, 'registar_horas', { data: '2026-03-11', inicio: '09:00', fim: '12:00', descricao: 'Feira automóvel' });
  let list = await ok(seller, 'listar_horas', { de: '2026-03-01', ate: '2026-03-31' });
  assert.equal(list.total, 1);
  assert.equal(list.horas_total, 3);
  const e = await ok(seller, 'editar_horas', { id: list.resultados[0].id, fim: '13:00' });
  assert.equal(e.horas, 4);
  list = await ok(seller, 'listar_horas', { de: '2026-03-01', ate: '2026-03-31' });
  assert.equal(list.horas_total, 4);
  // Outra pessoa não mexe nas horas do vendedor (RLS).
  assert.ok((await call(mech, 'editar_horas', { id: list.resultados[0].id, fim: '18:00' })).error);
  await ok(seller, 'apagar_horas', { id: list.resultados[0].id });
  assert.equal((await ok(seller, 'listar_horas', { de: '2026-03-01', ate: '2026-03-31' })).total, 0);
});

await test('mcp relatórios: resumo diário, margem, paradas, vendas, painel', async () => {
  const dia = await ok(admin, 'resumo_diario', {});
  assert.ok(dia.contactos && dia.viaturas && dia.oficina);
  const mechDia = await ok(mech, 'resumo_diario', {});
  assert.equal(mechDia.contactos, undefined, 'só as áreas com acesso');
  assert.ok(mechDia.oficina);

  const margens = await ok(admin, 'margem_por_viatura', { viatura: carId });
  assert.equal(margens.resultados[0].preco_compra, 18000);
  assert.equal(margens.resultados[0].preco_venda, 23500);
  assert.equal(margens.resultados[0].margem_realizada, 5500);
  assert.match((await call(seller, 'margem_por_viatura', {})).error, /não tem acesso/);

  await db.query("update cars set created_at = now() - interval '120 days' where id = $1", [carId2]);
  const paradas = await ok(admin, 'viaturas_paradas', { dias: 90 });
  assert.deepEqual(paradas.resultados.map((p) => p.viatura_id), [carId2]);

  const vendas = await ok(admin, 'vendas_por_periodo', {});
  assert.equal(vendas.vendidas, 1);
  assert.equal(vendas.faturacao, 23500);
  assert.equal(vendas.margem_total, 5500);
  const vendasVendedor = await ok(seller, 'vendas_por_periodo', {});
  assert.equal(vendasVendedor.vendidas, 1);
  assert.match(String(vendasVendedor.faturacao), /sem acesso/);

  const painel = await call(admin, 'estatisticas_painel', {});
  assert.ok(!painel.error || !/Erro inesperado/.test(painel.error), painel.error);
});

await test('mcp integrações: estado sem segredos, erros, sincronizar', async () => {
  await db.query("insert into integration_secrets(id, data) values (1, '{\"olx_client_secret\":\"super-secreto\"}') on conflict (id) do update set data = excluded.data");
  const estado = await ok(admin, 'listar_integracoes', {});
  assert.equal(estado.olx.ligado, false);
  assert.doesNotMatch(JSON.stringify(estado), /super-secreto/);
  assert.deepEqual(estado.segredos, [{ chave: 'olx_client_secret', configurada: true }]);
  assert.equal((await ok(admin, 'erros_sincronizacao', { tipo: 'anuncios' })).total, 0);
  assert.equal((await ok(admin, 'erros_sincronizacao', { tipo: 'avisos' })).total, 0);
  for (const integracao of ['olx', 'estatisticas_olx', 'anuncios_olx', 'avisos', 'reservas']) {
    const r = await call(admin, 'sincronizar_integracao', { integracao });
    assert.ok(!r.error || !/Erro inesperado/.test(r.error), `${integracao}: ${r.error}`);
  }
  const re = await call(admin, 'reenviar_aviso', { id: '00000000-0000-4000-8000-000000000000' });
  assert.ok(re.error);
  assert.match((await call(seller, 'reenviar_aviso', { id: '00000000-0000-4000-8000-000000000000' })).error, /administradores/);
});

await test('mcp outros: utilizadores, testemunhos, definições, férias', async () => {
  const users = await ok(admin, 'listar_utilizadores', {});
  assert.equal(users.total, 3);
  assert.match((await call(seller, 'listar_utilizadores', {})).error, /Sem permissão/);
  const novo = await call(admin, 'criar_utilizador', { utilizador: 'novo.vendedor' });
  assert.ok(novo.data || !/Erro inesperado/.test(novo.error), novo.error);
  const conv = await call(admin, 'gerar_convite_utilizador', { id: seller });
  assert.ok(conv.data || !/Erro inesperado/.test(conv.error), conv.error);
  await ok(admin, 'editar_acessos_utilizador', { id: seller, papel: 'vendedor', separadores: ['carros', 'leads'] });
  await ok(admin, 'editar_dados_utilizador', { id: seller, nome: 'Vasco V.' });
  assert.equal((await db.query('select full_name from profiles where id = $1', [seller])).rows[0].full_name, 'Vasco V.');

  await ok(admin, 'criar_testemunho', { nome: 'Rui', texto: 'Excelente atendimento.', estrelas: 5 });
  let t = await ok(admin, 'listar_testemunhos', { publicados: true });
  assert.equal(t.total, 1, 'fica publicado, como no backoffice');
  await ok(admin, 'publicar_testemunho', { id: t.resultados[0].id, publicado: false });
  assert.equal((await ok(admin, 'listar_testemunhos', { publicados: false })).total, 1);
  await ok(admin, 'apagar_testemunho', { id: t.resultados[0].id });
  t = await ok(admin, 'listar_testemunhos', {});
  assert.equal(t.total, 0);

  const def = await ok(admin, 'obter_definicoes', {});
  assert.equal(Number(def.workshop_hourly_rate), 30);
  await ok(admin, 'editar_definicoes', { seccao: 'valor_hora_oficina', valores: { workshop_hourly_rate: 35 } });
  assert.equal(Number((await ok(admin, 'obter_definicoes', {})).workshop_hourly_rate), 35);
  await ok(admin, 'editar_definicoes', { seccao: 'marketing', valores: { ga4_id: 'G-TEST123' } });
  assert.equal((await ok(admin, 'obter_definicoes', {})).ga4_id, 'G-TEST123');
  assert.match((await call(seller, 'editar_definicoes', { seccao: 'marketing', valores: { ga4_id: '' } })).error, /administradores/);

  await db.query("insert into leave_days(profile_id, day, half, status, note) values ($1, '2026-08-03', false, 'approved', '')", [seller]);
  const ferias = await ok(admin, 'listar_ferias', { de: '2026-08-01', ate: '2026-08-31' });
  assert.equal(ferias.total, 1);
  assert.equal(ferias.resultados[0].pessoa, 'Vasco V.');
});

await test('mcp: o RGPD e a limpeza, e todas as ferramentas foram chamadas', async () => {
  await ok(admin, 'apagar_dados_pessoais_lead', { id: leadId, confirmar: true });
  const lead = await call(admin, 'obter_lead', { id: leadId });
  assert.ok(lead.error || lead.data.nome !== 'João Cliente', 'anonimizado ou apagado');
  // Vendida com venda registada: fica no histórico, não se apaga.
  assert.match((await call(admin, 'apagar_viatura', { viatura: carId, confirmar: true })).error, /histórico|vendida/);
  const missing = tools.map((x) => x.name).filter((n) => !called.has(n));
  assert.deepEqual(missing, [], `ferramentas sem teste: ${missing.join(', ')}`);
  assert.ok(byName.size === tools.length);
});
