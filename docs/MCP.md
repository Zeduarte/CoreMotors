# Conector do Claude (servidor MCP)

O backoffice tem um servidor MCP em **`https://<domínio>/mcp`**. Adicionado ao Claude como
*custom connector*, o Claude faz tudo o que a pessoa faz no backoffice, com as **mesmas permissões**
(papel, separadores, carros/motas): listar e editar viaturas, fotos, anúncios, contactos, visitas,
gastos, oficina, horas, integrações e relatórios.

- 96 ferramentas (30 só de leitura, 20 destrutivas), 5 recursos de referência e 4 prompts.
- Tudo em português, com paginação (`limite` 1–100, por defeito 25; `pagina`) e filtros em todas as listagens.
- Anotações MCP em todas as ferramentas: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`.
- Parâmetros validados com Zod; os erros dizem o campo e o motivo («id inválido (UUID) at id»), sem segredos nem detalhes internos.

## Como funciona

```
Claude ──HTTPS──▶ /mcp (Next.js, Netlify Function) ──▶ as mesmas Server Actions do backoffice ──▶ Supabase (RLS)
```

- **Sem servidor à parte.** O `/mcp` é uma rota do próprio site (`src/app/mcp/route.ts`), no mesmo
  plano gratuito do Netlify. Cada pedido é independente (*stateless*, Streamable HTTP com resposta JSON).
- **Reutiliza o que já existe.** As ferramentas chamam as Server Actions de `src/lib/actions/*`
  (as mesmas validações, regras, avisos, sincronização com o OLX e `revalidatePath`). O único ficheiro
  existente alterado é `src/lib/supabase/server.ts`: durante um pedido MCP, `createClient()` devolve o
  cliente Supabase da pessoa que ligou o conector (via `AsyncLocalStorage`) em vez do das cookies.
  Fora do `/mcp` nada muda.
- **Permissões.** O Supabase recebe o token da própria pessoa, por isso o RLS e os `require*` do
  backoffice aplicam-se como no browser. Um vendedor não vê custos; um mecânico só vê a oficina.

### Autenticação (OAuth 2.1, compatível com o Claude)

| Endpoint | Função |
|---|---|
| `/.well-known/oauth-protected-resource/mcp` | Metadados do recurso (RFC 9728) |
| `/.well-known/oauth-authorization-server` | Metadados do servidor de autorização (RFC 8414) |
| `/mcp/oauth/register` | Registo dinâmico do cliente (RFC 7591) |
| `/mcp/oauth/authorize` | Página de entrada: utilizador e palavra-passe do backoffice |
| `/mcp/oauth/token` | Troca do código (PKCE S256 obrigatório) e renovação do token |

- Sem tabelas novas: o `client_id`, o código e os tokens são blobs cifrados com AES-256-GCM
  (chave derivada de `MCP_OAUTH_SECRET`). O token de acesso leva dentro o token Supabase da pessoa;
  o de renovação dura 60 dias e renova a sessão Supabase.
- Entrar no conector cria uma **sessão Supabase nova**; não mexe na sessão do browser.
- Só aceita endereços de retorno do Claude (`claude.ai`, `claude.com`), de `localhost`/`127.0.0.1`
  (MCP Inspector, Claude Code) e os que estiverem em `MCP_OAUTH_REDIRECT_URIS`.
- Para cortar o acesso a uma pessoa: tirar-lhe os acessos no backoffice ou terminar as sessões no
  Supabase (Authentication → Users → … → Sign out). Mudar o `MCP_OAUTH_SECRET` desliga todos.

## Configurar (Netlify)

1. Gere um segredo com 32 ou mais caracteres:
   ```bash
   openssl rand -base64 48
   ```
2. Netlify → *Site configuration* → *Environment variables* → **`MCP_OAUTH_SECRET`** = o valor gerado
   (marque *Contains secret values*). Faça um novo deploy.
3. Confirme: `https://<domínio>/.well-known/oauth-authorization-server` devolve JSON.
   Sem o segredo, o `/mcp` responde 503 («conector desligado») e o resto do site funciona como antes.

Opcionais: `MCP_OAUTH_REDIRECT_URIS` (outros clientes MCP, separados por vírgulas) e
`MCP_PUBLIC_URL` (força o domínio dos metadados, ex.: quando o site responde em vários domínios).
A `SUPABASE_SERVICE_ROLE_KEY` já existente é usada para o login por nome de utilizador e para as
leituras que o backoffice também faz com ela (anúncios OLX, utilizadores).

## Adicionar ao Claude

1. claude.ai → **Settings → Connectors → Add custom connector**
   (em contas Team/Enterprise, um administrador adiciona-o em *Organization settings → Connectors*).
2. Nome: o do stand. URL: **`https://<domínio>/mcp`**. Deixe *OAuth Client ID/Secret* vazios
   (o registo é automático). Guarde.
3. Carregue em **Connect**: abre a página de entrada do stand; use o utilizador e a palavra-passe do
   backoffice. Pronto: o conector aparece nas conversas (menu de ferramentas) e no Claude móvel/desktop.
4. Em cada conversa pode ligar/desligar ferramentas; as destrutivas pedem confirmação no Claude.

No Claude Code: `claude mcp add --transport http stand https://<domínio>/mcp` e depois `/mcp` para entrar.

## Testar

### Testes automáticos

```bash
node --test tests/mcp-server.test.mjs
```

Corre o servidor MCP real (cliente oficial do SDK, transporte em memória) sobre uma base de dados
PGlite com **todas as migrações e o RLS** e três pessoas (dono, vendedor, mecânico). Chama **todas as
96 ferramentas** (o último teste falha se alguma ficar por chamar), os recursos e os prompts, e verifica
permissões, filtros, paginação e erros legíveis. Está incluído em `npm test`.

### MCP Inspector

1. Local: ponha `MCP_OAUTH_SECRET` no `.env.local` e corra `npm run dev`
   (ou use o domínio do site em produção).
2. ```bash
   npx @modelcontextprotocol/inspector
   ```
3. No Inspector: *Transport Type* **Streamable HTTP**, URL `http://localhost:3000/mcp`
   (ou `https://<domínio>/mcp`) → **Open Auth Settings** → **Quick OAuth Flow** → entre com um
   utilizador do backoffice → **Connect**.
4. *Tools* → **List Tools** (devem aparecer 96) → escolha cada ferramenta e **Run Tool**. Sugestão de
   ordem para percorrer todas sem estragar dados reais: as de leitura primeiro (`resumo_diario`,
   `listar_viaturas`, `obter_viatura`…); as de escrita numa viatura de teste criada com `criar_viatura`;
   no fim `apagar_viatura` com `confirmar: true`.
5. *Resources* → **List Resources** e *Prompts* → **List Prompts** (5 e 4).

## Fora do âmbito

- **Partilha automática em grupos do Facebook**: fica de fora, como pedido.
- **Publicar na página do Facebook**: o backoffice fá-lo através da extensão do Chrome (no browser da
  pessoa), não pela API da Meta, por isso não há nada que o servidor possa chamar. Não é exposto.
- **Clientes, fornecedores e documentos** não existem como áreas no backoffice: os clientes são os
  contactos (leads) e os fornecedores aparecem como texto nos gastos.

## Inventário: ações do backoffice → ferramentas

Cada ferramenta chama uma ação ou consulta que já existe. Operações novas (não havia ação; seguem o
mesmo padrão de permissões e validação): `editar_gasto`, `editar_horas`, `editar_horas_oficina`,
`criar_lead` (contacto criado à mão) e os relatórios `margem_por_viatura`, `viaturas_paradas` e
`vendas_por_periodo` (o mesmo cálculo da página Financeiro).

**Viaturas**

| Ferramenta | Ação / consulta existente reutilizada |
|---|---|
| `listar_viaturas` | consulta direta (Supabase com RLS) |
| `obter_viatura` | consulta direta (Supabase com RLS) |
| `criar_viatura` | `createCar` (actions/cars) |
| `editar_viatura` | `updateCar` (actions/cars) |
| `mudar_estado_viatura` | `markCarSold` (actions/cars), `setCarStatus` (actions/cars) |
| `mudar_estado_viaturas_lote` | `bulkSetStatus` (actions/cars) |
| `destacar_viatura` | `toggleFeatured` (actions/cars) |
| `duplicar_viatura` | `duplicateCar` (actions/cars) |
| `apagar_viatura` | `deleteCar` (actions/cars) |
| `devolver_viatura_oficina` | `returnVehicleToWorkshop` (actions/workshop) |

**Fotos**

| Ferramenta | Ação / consulta existente reutilizada |
|---|---|
| `listar_fotos_viatura` | consulta direta (Supabase com RLS) |
| `adicionar_fotos_viatura` | `registerMedia` (actions/media) |
| `reordenar_fotos_viatura` | `reorderMedia` (actions/media) |
| `definir_capa_viatura` | `setCover` (actions/media) |
| `editar_texto_foto` | `updateMediaAlt` (actions/media) |
| `remover_foto_viatura` | `deleteMedia` (actions/media) |

**Anúncios e portais**

| Ferramenta | Ação / consulta existente reutilizada |
|---|---|
| `listar_anuncios` | consulta direta (Supabase com RLS) |
| `obter_anuncio` | consulta direta (Supabase com RLS) |
| `publicar_anuncio` | `setCarStatus` (actions/cars) |
| `despublicar_anuncio` | `setCarStatus` (actions/cars) |
| `estatisticas_anuncio` | `refreshOlxStats` (actions/olx) |
| `registar_anuncio_portal` | `saveListing` (actions/channels) |
| `apagar_registo_anuncio_portal` | `deleteListing` (actions/channels) |
| `repetir_sincronizacao_olx` | `retryOlxListing` (actions/olx) |
| `listar_anuncios_olx` | consulta direta (Supabase com RLS) |
| `importar_anuncios_olx` | `readOlxAdverts` (actions/olx-adverts) |
| `associar_anuncio_olx` | `linkOlxAdvert` (actions/olx-adverts), `unlinkOlxAdvert` (actions/olx-adverts) |
| `confirmar_sugestoes_olx` | `confirmOlxSuggestions` (actions/olx-adverts) |
| `criar_viatura_de_anuncio_olx` | `createCarFromOlxAdvert` (actions/olx-adverts) |
| `ativar_anuncio_olx` | `setOlxAdvertActive` (actions/olx-adverts) |

**Contactos (leads) e visitas**

| Ferramenta | Ação / consulta existente reutilizada |
|---|---|
| `listar_leads` | consulta direta (Supabase com RLS) |
| `obter_lead` | consulta direta (Supabase com RLS) |
| `criar_lead` | `quickAssign` (actions/lead-quick) |
| `atualizar_estado_lead` | consulta direta (Supabase com RLS) |
| `definir_proxima_acao_lead` | `quickSnooze` (actions/lead-quick) |
| `marcar_lead_contactado` | `quickContacted` (actions/lead-quick) |
| `atribuir_lead` | `quickAssign` (actions/lead-quick) |
| `adicionar_nota_lead` | `addLeadActivity` (actions/operations) |
| `guardar_notas_lead` | `saveLeadNotesForm` (actions/operations) |
| `associar_lead_viatura` | consulta direta (Supabase com RLS) |
| `reservar_viatura` | `reserveVehicle` (actions/operations) |
| `cancelar_reserva` | `releaseReservation` (actions/operations) |
| `confirmar_sinal_reserva` | `confirmDeposit` (actions/operations) |
| `concluir_venda` | `closeSale` (actions/operations) |
| `apagar_dados_pessoais_lead` | `eraseLeadPersonalData` (actions/operations) |
| `listar_equipa` | consulta direta (Supabase com RLS) |
| `listar_visitas` | consulta direta (Supabase com RLS) |
| `agendar_visita` | `createVisit` (actions/visits), `scheduleVisit` (actions/visits) |
| `confirmar_visita` | `confirmVisit` (actions/visits) |
| `resultado_visita` | `setVisitOutcome` (actions/visits) |

**Gastos**

| Ferramenta | Ação / consulta existente reutilizada |
|---|---|
| `listar_gastos` | consulta direta (Supabase com RLS) |
| `obter_gasto` | consulta direta (Supabase com RLS) |
| `registar_gasto` | `addVehicleCost` (actions/operations) |
| `editar_gasto` | consulta direta (Supabase com RLS) |
| `apagar_gasto` | `deleteVehicleCost` (actions/operations) |
| `resumo_gastos` | consulta direta (Supabase com RLS) |
| `definir_compra_viatura` | `saveFinancials` (actions/operations) |
| `definir_valor_hora_viatura` | `saveVehicleRate` (actions/operations) |

**Oficina e horas**

| Ferramenta | Ação / consulta existente reutilizada |
|---|---|
| `listar_viaturas_oficina` | consulta direta (Supabase com RLS) |
| `criar_viatura_oficina` | `createWorkshopVehicle` (actions/workshop) |
| `marcar_viatura_preparada` | `markVehiclePrepared` (actions/workshop) |
| `listar_horas_oficina` | consulta direta (Supabase com RLS) |
| `registar_horas_oficina` | `createWorklog` (actions/workshop) |
| `terminar_horas_oficina` | `finishWorklog` (actions/operations) |
| `editar_horas_oficina` | consulta direta (Supabase com RLS) |
| `apagar_horas_oficina` | `deleteWorklog` (actions/workshop) |
| `registar_material_oficina` | `addWorkshopCost` (actions/workshop) |
| `apagar_material_oficina` | `deleteWorkshopCost` (actions/workshop) |
| `resumo_oficina` | consulta direta (Supabase com RLS) |
| `listar_tarefas_preparacao` | consulta direta (Supabase com RLS) |
| `guardar_tarefa_preparacao` | `savePreparationTask` (actions/operations) |
| `listar_horas` | consulta direta (Supabase com RLS) |
| `registar_horas` | `createTimeEntry` (actions/hours) |
| `editar_horas` | consulta direta (Supabase com RLS) |
| `apagar_horas` | `deleteTimeEntry` (actions/hours) |

**Integrações**

| Ferramenta | Ação / consulta existente reutilizada |
|---|---|
| `listar_integracoes` | `olxConfigured` (olx/client) |
| `sincronizar_integracao` | `readOlxAdverts` (actions/olx-adverts), `refreshOlxStats` (actions/olx), `syncOlxNow` (actions/olx), `expireReservationsNow` (actions/operations), `retryNotifications` (actions/operations) |
| `erros_sincronizacao` | consulta direta (Supabase com RLS) |
| `reenviar_aviso` | `requeueNotification` (actions/operations) |

**Relatórios**

| Ferramenta | Ação / consulta existente reutilizada |
|---|---|
| `resumo_diario` | consulta direta (Supabase com RLS) |
| `margem_por_viatura` | consulta direta (Supabase com RLS) |
| `viaturas_paradas` | consulta direta (Supabase com RLS) |
| `vendas_por_periodo` | consulta direta (Supabase com RLS) |
| `estatisticas_painel` | consulta direta (Supabase com RLS) |

**Outros: utilizadores, testemunhos, definições, férias**

| Ferramenta | Ação / consulta existente reutilizada |
|---|---|
| `listar_utilizadores` | consulta direta (Supabase com RLS) |
| `criar_utilizador` | `createUser` (actions/users) |
| `gerar_convite_utilizador` | `createInviteLink` (actions/users) |
| `editar_acessos_utilizador` | `updateUserAccess` (actions/users) |
| `editar_dados_utilizador` | `updateUserDetails` (actions/users) |
| `listar_testemunhos` | consulta direta (Supabase com RLS) |
| `criar_testemunho` | `createTestimonial` (actions/testimonials) |
| `publicar_testemunho` | `setTestimonialPublished` (actions/testimonials) |
| `apagar_testemunho` | `deleteTestimonial` (actions/testimonials) |
| `obter_definicoes` | consulta direta (Supabase com RLS) |
| `editar_definicoes` | `saveSocial` (actions/settings) |
| `listar_ferias` | consulta direta (Supabase com RLS) |

## Referência das ferramentas

### Viaturas

| Ferramenta | Tipo | O que faz | Parâmetros (* obrigatório) |
|---|---|---|---|
| `listar_viaturas` | leitura | Lista as viaturas do stand com filtros (estado, tipo, marca, modelo, ano, preço, km, combustível, dias em stock) e paginação. As que estão na oficina só aparecem com incluir_oficina. | `estado` (lista de workshop \| draft \| prepared \| published \| reserved \| sold), `tipo` (car \| motorcycle), `marca` (texto), `modelo` (texto), `pesquisa` (texto), `ano_min` (inteiro), `ano_max` (inteiro), `preco_min` (número), `preco_max` (número), `km_min` (inteiro), `km_max` (inteiro), `combustivel` (Gasolina \| Diesel \| Híbrido \| Híbrido Plug-in \| Elétrico \| GPL), `caixa` (Manual \| Automática), `destaque` (sim/não), `dias_em_stock_min` (inteiro), `incluir_oficina` (sim/não), `ordenar` (recentes \| antigas \| preco_asc \| preco_desc \| km_asc \| ano_desc), paginação |
| `obter_viatura` | leitura | Ficha completa de uma viatura (por id, slug ou matrícula): dados, fotos, anúncios nos portais e, com acesso a Custos, a compra e os custos. | `viatura`* (texto) |
| `criar_viatura` | escrita | Cria uma viatura (fica em rascunho, salvo se indicar outro estado). Obrigatórios: marca, modelo, ano, km, combustível, caixa, segmento e preço (ou sob consulta). | `vehicle_type` (car \| motorcycle), `make`* (texto), `model`* (texto), `variant` (texto), `year`* (inteiro), `registration_month` (inteiro ou null), `license_plate` (texto), `mileage`* (inteiro), `fuel`* (Gasolina \| Diesel \| Híbrido \| Híbrido Plug-in \| Elétrico \| GPL), `transmission`* (Manual \| Automática), `body`* (Berlina \| SUV \| Coupé \| Carrinha \| Citadino \| Utilitário \| Descapotável \| Monovolume \| Scooter \| Naked \| Desportiva \| Trail \| Touring \| Chopper/Cruiser \| Enduro \| Moto 4), `power` (inteiro), `displacement` (inteiro), `color` (texto), `doors` (inteiro), `seats` (inteiro), `price` (inteiro ou null), `price_on_request` (sim/não), `previous_price` (inteiro ou null), `status` (draft \| prepared \| published \| reserved \| sold), `featured` (sim/não), `tagline` (texto), `description` (texto), `extras` (lista de texto), `location` (texto), `point_of_sale_id` (texto ou null), `national` (sim/não), `owners` (inteiro ou null), `first_owner` (sim/não), `service_book` (sim/não), `warranty_months` (inteiro ou null), `last_inspection` (texto), `channels` (lista de standvirtual \| olx \| autosapo \| custojusto \| piscapisca), `badges` (lista de texto), `olx_attributes` (objeto) |
| `editar_viatura` | escrita | Altera campos de uma viatura (só os que indicar; o resto fica como está). Serve também para editar o anúncio: título (tagline), descrição, preço, destaque, extras. | `viatura`* (texto), `vehicle_type` (car \| motorcycle), `make` (texto), `model` (texto), `variant` (texto), `year` (inteiro), `registration_month` (inteiro ou null), `license_plate` (texto), `mileage` (inteiro), `fuel` (Gasolina \| Diesel \| Híbrido \| Híbrido Plug-in \| Elétrico \| GPL), `transmission` (Manual \| Automática), `body` (Berlina \| SUV \| Coupé \| Carrinha \| Citadino \| Utilitário \| Descapotável \| Monovolume \| Scooter \| Naked \| Desportiva \| Trail \| Touring \| Chopper/Cruiser \| Enduro \| Moto 4), `power` (inteiro), `displacement` (inteiro), `color` (texto), `doors` (inteiro), `seats` (inteiro), `price` (inteiro ou null), `price_on_request` (sim/não), `previous_price` (inteiro ou null), `status` (draft \| prepared \| published \| reserved \| sold), `featured` (sim/não), `tagline` (texto), `description` (texto), `extras` (lista de texto), `location` (texto), `point_of_sale_id` (texto ou null), `national` (sim/não), `owners` (inteiro ou null), `first_owner` (sim/não), `service_book` (sim/não), `warranty_months` (inteiro ou null), `last_inspection` (texto), `channels` (lista de standvirtual \| olx \| autosapo \| custojusto \| piscapisca), `badges` (lista de texto), `olx_attributes` (objeto) |
| `mudar_estado_viatura` | **destrutiva** | Muda o estado: draft (rascunho), prepared (preparada), published (publicada no site), reserved (reservada), sold (vendida — pede preço e data). Segue as regras do backoffice (ex.: reservas com sinal cancelam-se no contacto). | `viatura`* (texto), `estado`* (draft \| prepared \| published \| reserved \| sold), `preco_venda` (número), `data_venda` (data) |
| `mudar_estado_viaturas_lote` | **destrutiva** | Publica ou passa a rascunho várias viaturas de uma vez. As que não podem mudar (vendidas, reservadas…) ficam como estavam e o resumo diz porquê. | `ids`* (lista de uuid), `estado`* (draft \| prepared \| published) |
| `destacar_viatura` | escrita | Liga ou desliga o destaque da viatura na página inicial. | `viatura`* (texto), `destaque`* (sim/não) |
| `duplicar_viatura` | escrita | Cria uma cópia da viatura em rascunho (sem fotos nem destaque), para anunciar uma parecida. | `viatura`* (texto) |
| `apagar_viatura` | **destrutiva** | Apaga a viatura, as fotos e o anúncio do OLX. Recusado se tiver reservas ou venda registadas (fica no histórico). Irreversível. | `viatura`* (texto), `confirmar`* (sim/não) |
| `devolver_viatura_oficina` | escrita | Uma viatura preparada ou em rascunho volta para a oficina (sai de Viaturas). | `viatura`* (texto) |

### Fotos

| Ferramenta | Tipo | O que faz | Parâmetros (* obrigatório) |
|---|---|---|---|
| `listar_fotos_viatura` | leitura | Fotos e vídeos de uma viatura, pela ordem do anúncio (a capa primeiro). | `viatura`* (texto) |
| `adicionar_fotos_viatura` | escrita | Descarrega fotos de endereços https:// e junta-as à viatura (reduzidas como no backoffice: máx. 2400 px, JPEG). Ficam no fim; a primeira de uma viatura sem capa passa a capa. | `viatura`* (texto), `urls`* (lista de texto), `alt` (texto) |
| `reordenar_fotos_viatura` | escrita | Define a ordem das fotos (lista completa dos ids, pela ordem desejada). | `viatura`* (texto), `ids`* (lista de uuid) |
| `definir_capa_viatura` | escrita | Escolhe a foto de capa do anúncio. | `viatura`* (texto), `foto_id`* (uuid) |
| `editar_texto_foto` | escrita | Muda a descrição (texto alternativo) de uma foto. | `foto_id`* (uuid), `alt`* (texto) |
| `remover_foto_viatura` | **destrutiva** | Apaga uma foto da viatura (e o ficheiro). Irreversível. | `viatura`* (texto), `foto_id`* (uuid) |

### Anúncios e portais

| Ferramenta | Tipo | O que faz | Parâmetros (* obrigatório) |
|---|---|---|---|
| `listar_anuncios` | leitura | Anúncios por plataforma: «site» (viaturas publicadas/reservadas = ativas; rascunho/preparada = pausadas) ou um portal (olx…), com o estado da publicação e da sincronização. | `plataforma` (site \| standvirtual \| olx \| autosapo \| custojusto \| piscapisca), `estado` (ativos \| pausados \| com_erro \| todos), `pesquisa` (texto), paginação |
| `obter_anuncio` | leitura | O anúncio de uma viatura em todas as plataformas: site, portais (estado, sincronização, erros) e o anúncio do OLX associado. | `viatura`* (texto) |
| `publicar_anuncio` | **destrutiva** | Publica a viatura no site (estado «publicada») e/ou num portal disponível (OLX), que fica a sincronizar. Para editar título, descrição ou preço use editar_viatura. | `viatura`* (texto), `plataformas` (lista de site \| standvirtual \| olx \| autosapo \| custojusto \| piscapisca) |
| `despublicar_anuncio` | **destrutiva** | Tira o anúncio do site (passa a rascunho) e/ou de um portal (o OLX retira o anúncio na sincronização). | `viatura`* (texto), `plataformas` (lista de site \| standvirtual \| olx \| autosapo \| custojusto \| piscapisca) |
| `estatisticas_anuncio` | leitura | Visualizações no site (total e últimos 30 dias), contactos recebidos e estatísticas do OLX (visualizações, telefone, favoritos). atualizar_olx pede valores novos ao OLX. | `viatura`* (texto), `atualizar_olx` (sim/não) |
| `registar_anuncio_portal` | escrita | Regista à mão o estado de um anúncio num portal (link, id externo, notas) — para portais sem publicação automática. | `viatura`* (texto), `plataforma`* (standvirtual \| olx \| autosapo \| custojusto \| piscapisca), `estado` (pending \| published \| removed \| error), `url` (texto), `id_externo` (texto), `notas` (texto) |
| `apagar_registo_anuncio_portal` | **destrutiva** | Apaga o registo de um anúncio num portal (não mexe no portal nem no feed). | `registo_id`* (uuid) |
| `repetir_sincronizacao_olx` | escrita | Volta a enviar o anúncio desta viatura para o OLX (depois de um erro). | `viatura`* (texto) |
| `listar_anuncios_olx` | leitura | Os anúncios da conta OLX (lidos do OLX): estado, preço, estatísticas e a viatura associada. Filtros: só sem viatura, estado. | `sem_viatura` (sim/não), `estado` (texto), paginação |
| `importar_anuncios_olx` | escrita | Lê agora todos os anúncios da conta OLX (e as estatísticas) para o backoffice. | — |
| `associar_anuncio_olx` | escrita | Liga um anúncio do OLX a uma viatura do stand (ou desliga, com viatura vazia). | `anuncio_olx_id`* (inteiro), `viatura` (texto) |
| `confirmar_sugestoes_olx` | escrita | Aceita todas as associações anúncio OLX ↔ viatura que o backoffice sugeriu. | — |
| `criar_viatura_de_anuncio_olx` | escrita | Cria a ficha de uma viatura com os dados de um anúncio que já existe no OLX. | `anuncio_olx_id`* (inteiro) |
| `ativar_anuncio_olx` | **destrutiva** | Ativa ou desativa um anúncio diretamente no OLX. | `anuncio_olx_id`* (inteiro), `ativo`* (sim/não) |

### Contactos (leads) e visitas

| Ferramenta | Tipo | O que faz | Parâmetros (* obrigatório) |
|---|---|---|---|
| `listar_leads` | leitura | Contactos/leads com filtros: estado, prioridade (sem_resposta, em_atraso, por_atribuir), viatura, origem (tipo de pedido), responsável, período e pesquisa. Os mais recentes primeiro. | `estado` (lista de new \| contacted \| proposal \| won \| lost \| closed), `prioridade` (sem_resposta \| em_atraso \| por_atribuir), `viatura` (texto), `origem` (contact \| test_drive \| finance \| trade_in \| order \| reservation \| offer \| alert \| visit), `responsavel` (texto), `de` (data), `ate` (data), `pesquisa` (texto), paginação |
| `obter_lead` | leitura | Contacto completo: dados, mensagem, seguimento, histórico de atividades, reservas e viatura. | `id`* (uuid) |
| `criar_lead` | escrita | Regista um contacto recebido por telefone, no stand ou noutro canal. Fica «Novo» (ou atribuído a quem indicar). | `nome`* (texto), `telefone` (texto), `email` (texto), `mensagem` (texto), `origem` (contact \| test_drive \| finance \| trade_in \| order \| reservation \| offer \| alert \| visit), `viatura` (texto), `atribuir_a` (texto) |
| `atualizar_estado_lead` | **destrutiva** | Muda o estado: contacted (em contacto), proposal (proposta), lost (perdido — pede motivo), closed (fechado), new. Para ganhar use concluir_venda. | `id`* (uuid), `estado`* (new \| contacted \| proposal \| lost \| closed), `motivo_perda` (texto) |
| `definir_proxima_acao_lead` | escrita | Define (ou limpa, com texto vazio) a próxima ação e quando. Ou adia: 1h, amanhã às 10:00, 3 dias. | `id`* (uuid), `acao` (texto), `quando` (texto), `adiar` (1h \| tomorrow \| 3d) |
| `marcar_lead_contactado` | escrita | «Já contactei»: um contacto novo passa a «Em contacto» e fica registado no histórico. | `id`* (uuid) |
| `atribuir_lead` | escrita | Atribui o contacto a alguém da equipa (avisado por WhatsApp, se ativo). Vazio tira o responsável. Ver listar_equipa. | `id`* (uuid), `responsavel`* (texto) |
| `adicionar_nota_lead` | escrita | Regista no histórico do contacto uma nota, chamada, mensagem, proposta ou visita. | `id`* (uuid), `tipo` (note \| call \| message \| proposal \| visit), `texto`* (texto) |
| `guardar_notas_lead` | escrita | Substitui as notas internas do contacto (campo «Notas»). | `id`* (uuid), `notas`* (texto) |
| `associar_lead_viatura` | escrita | Liga o contacto à viatura de interesse (ou desliga, com viatura vazia). | `id`* (uuid), `viatura`* (texto) |
| `reservar_viatura` | **destrutiva** | Cria a reserva da viatura do contacto, com prazo e sinal. A viatura passa a «Reservada» e expira sozinha no prazo. | `lead_id`* (uuid), `expira_em`* (texto), `sinal` (número) |
| `cancelar_reserva` | **destrutiva** | Cancela uma reserva: a viatura volta a estar disponível. | `reserva_id`* (uuid) |
| `confirmar_sinal_reserva` | escrita | Marca o sinal da reserva como recebido. | `reserva_id`* (uuid) |
| `concluir_venda` | **destrutiva** | Concluir a venda no contacto: a viatura passa a vendida, o contacto a ganho, e o preço e a data vão para Custos e margens (o OLX acompanha). | `lead_id`* (uuid), `preco`* (número), `data`* (data) |
| `apagar_dados_pessoais_lead` | **destrutiva** | Só administradores. Apaga o contacto ou, se tiver reservas/venda, anonimiza-o. Irreversível. | `id`* (uuid), `confirmar`* (sim/não) |
| `listar_equipa` | leitura | Pessoas da equipa (id, nome, papel) — para atribuir contactos e tarefas. | — |
| `listar_visitas` | leitura | Visitas ao stand num período (por defeito, os próximos 14 dias), com estado: requested (pedida), confirmed, done, no_show, cancelled. | `de` (data), `ate` (data), `estado` (lista de requested \| confirmed \| done \| no_show \| cancelled), paginação |
| `agendar_visita` | escrita | Marca (ou muda) a visita de um contacto existente (lead_id) ou de um cliente novo (nome + telefone). Fica confirmada e o cliente recebe a confirmação por WhatsApp, se ativo. | `quando`* (texto), `lead_id` (uuid), `nome` (texto), `telefone` (texto), `viatura` (texto), `whatsapp_autorizado` (sim/não) |
| `confirmar_visita` | escrita | Confirma uma visita pedida pelo cliente (avisa-o por WhatsApp, se ativo). | `lead_id`* (uuid) |
| `resultado_visita` | **destrutiva** | Fecha a visita: done (realizada), no_show (não veio) ou cancelled (cancelada/recusada — o cliente é avisado). | `lead_id`* (uuid), `resultado`* (done \| no_show \| cancelled) |

### Gastos

| Ferramenta | Tipo | O que faz | Parâmetros (* obrigatório) |
|---|---|---|---|
| `listar_gastos` | leitura | Gastos registados nas viaturas (transporte, peças, mão de obra, preparação, outros), com filtros por viatura, categoria, período e texto. | `viatura` (texto), `categoria` (transport \| parts \| labour \| preparation \| other), `de` (data), `ate` (data), `pesquisa` (texto), paginação |
| `obter_gasto` | leitura | Um gasto, com a viatura. | `id`* (uuid) |
| `registar_gasto` | escrita | Regista um gasto numa viatura (entra no custo e na margem). | `viatura`* (texto), `categoria`* (transport \| parts \| labour \| preparation \| other), `descricao`* (texto), `valor`* (número), `data`* (data) |
| `editar_gasto` | escrita | Corrige um gasto (só os campos indicados). Também serve para o passar para outra viatura. | `id`* (uuid), `viatura` (texto), `categoria` (transport \| parts \| labour \| preparation \| other), `descricao` (texto), `valor` (número), `data` (data) |
| `apagar_gasto` | **destrutiva** | Apaga um gasto. Irreversível. | `id`* (uuid) |
| `resumo_gastos` | leitura | Totais de gastos por categoria, por viatura e por mês num período (por defeito, o ano corrente). | `de` (data), `ate` (data), `viatura` (texto), `top_viaturas` (inteiro) |
| `definir_compra_viatura` | escrita | Guarda a data e o preço de aquisição da viatura (para a margem e os dias em stock). | `viatura`* (texto), `data_aquisicao` (data), `preco_compra` (número) |
| `definir_valor_hora_viatura` | escrita | Valor por hora da mão de obra só para esta viatura. Sem valor, volta ao valor por defeito. | `viatura`* (texto), `valor_hora`* (número ou null) |

### Oficina e horas

| Ferramenta | Tipo | O que faz | Parâmetros (* obrigatório) |
|---|---|---|---|
| `listar_viaturas_oficina` | leitura | Viaturas que estão na oficina (antes de serem dadas como preparadas), com as horas já registadas. | paginação |
| `criar_viatura_oficina` | escrita | Cria uma viatura mínima na oficina (nome + matrícula). Fica «Na oficina» até ser dada como preparada. | `nome`* (texto), `matricula`* (texto), `tipo` (car \| motorcycle) |
| `marcar_viatura_preparada` | escrita | A viatura sai da oficina e passa para Viaturas (para completar a ficha e publicar). | `viatura`* (texto) |
| `listar_horas_oficina` | leitura | Registos de horas de trabalho nas viaturas, com filtros por viatura, pessoa, período e turnos em aberto. | `viatura` (texto), `pessoa` (texto), `de` (data), `ate` (data), `em_aberto` (sim/não), paginação |
| `registar_horas_oficina` | escrita | Regista horas de trabalho numa viatura, em nome próprio. Sem hora de fim fica um turno em aberto (termine com terminar_horas_oficina). | `viatura`* (texto), `data` (data), `inicio`* (texto), `fim` (texto), `passou_meia_noite` (sim/não), `descricao` (texto) |
| `terminar_horas_oficina` | escrita | Fecha um registo de horas que ficou sem hora de fim. | `id`* (uuid), `fim`* (texto), `passou_meia_noite` (sim/não) |
| `editar_horas_oficina` | escrita | Corrige um registo de horas (os próprios, ou de quem está abaixo na hierarquia). As horas são recalculadas. | `id`* (uuid), `data` (data), `inicio` (texto), `fim` (texto ou null), `passou_meia_noite` (sim/não), `descricao` (texto) |
| `apagar_horas_oficina` | **destrutiva** | Apaga um registo de horas (os próprios, ou de quem está abaixo). Irreversível. | `id`* (uuid) |
| `registar_material_oficina` | escrita | Lança peças ou material gasto numa viatura (vai para Custos e margens). | `viatura`* (texto), `descricao`* (texto), `valor`* (número), `data` (data), `categoria` (parts \| other) |
| `apagar_material_oficina` | **destrutiva** | Apaga um custo lançado pela oficina (só os próprios). Irreversível. | `id`* (uuid) |
| `resumo_oficina` | leitura | Horas e custo de mão de obra por viatura e por pessoa num período (por defeito, o mês corrente). O custo usa o valor/hora (com acesso a Custos). | `de` (data), `ate` (data), `viatura` (texto) |
| `listar_tarefas_preparacao` | leitura | Tarefas de preparação/entrega das viaturas (pendente, em execução, a aguardar peças, concluído). | `viatura` (texto), `estado` (lista de pending \| in_progress \| waiting_parts \| done), paginação |
| `guardar_tarefa_preparacao` | escrita | Cria (sem id) ou atualiza (com id) uma tarefa de preparação ou entrega de uma viatura. | `id` (uuid), `viatura`* (texto), `titulo`* (texto), `fase` (preparation \| delivery), `estado` (pending \| in_progress \| waiting_parts \| done), `responsavel` (uuid), `pecas` (texto), `prazo` (data) |
| `listar_horas` | leitura | Horas registadas em tarefas que não são numa viatura. Cada pessoa vê as suas; o administrador vê as de todos. Inclui o total do período. | `de` (data), `ate` (data), `pessoa` (texto), paginação |
| `registar_horas` | escrita | Regista horas de uma tarefa que não é numa viatura, em nome próprio. | `data` (data), `inicio`* (texto), `fim` (texto), `passou_meia_noite` (sim/não), `descricao`* (texto) |
| `editar_horas` | escrita | Corrige um registo de horas (os próprios; o administrador, qualquer um). As horas são recalculadas. | `id`* (uuid), `data` (data), `inicio` (texto), `fim` (texto ou null), `passou_meia_noite` (sim/não), `descricao` (texto) |
| `apagar_horas` | **destrutiva** | Apaga um registo de horas (os próprios; o administrador, qualquer um). Irreversível. | `id`* (uuid) |

### Integrações

| Ferramenta | Tipo | O que faz | Parâmetros (* obrigatório) |
|---|---|---|---|
| `listar_integracoes` | leitura | Estado das integrações: OLX (ligação e sincronização), WhatsApp, armazenamento das fotos, avisos (notificações), Google Analytics/Meta Pixel e feeds dos portais. Nunca mostra chaves. | — |
| `sincronizar_integracao` | escrita | Força agora uma sincronização: olx (envia os anúncios pendentes), estatisticas_olx, anuncios_olx (lê os anúncios da conta), avisos (envia notificações por enviar — admin), reservas (expira as reservas vencidas — admin). | `integracao`* (olx \| estatisticas_olx \| anuncios_olx \| avisos \| reservas) |
| `erros_sincronizacao` | leitura | Registo de erros: anúncios dos portais com erro (com a mensagem) e avisos que não foram entregues. | `tipo` (anuncios \| avisos), paginação |
| `reenviar_aviso` | escrita | Volta a pôr na fila um aviso que falhou (só administradores). | `id`* (uuid) |

### Relatórios

| Ferramenta | Tipo | O que faz | Parâmetros (* obrigatório) |
|---|---|---|---|
| `resumo_diario` | leitura | O ponto da situação de hoje: contactos novos e sem resposta, ações em atraso, visitas, reservas (e as que expiram), publicações de hoje e trabalho da oficina. Só mostra as áreas a que a conta tem acesso. | — |
| `margem_por_viatura` | leitura | Preço de compra, gastos, horas e custo da oficina, preço anunciado/de venda e margem (prevista e realizada) de cada viatura. Pode filtrar por viatura e estado; ordena por margem. | `viatura` (texto), `estado` (lista de workshop \| draft \| prepared \| published \| reserved \| sold), `ordenar` (margem_desc \| margem_asc \| custo_desc \| dias_desc), paginação |
| `viaturas_paradas` | leitura | Viaturas por vender há mais de X dias (pela data de aquisição; sem ela, pela entrada no sistema), com preço, visualizações e contactos — para decidir baixar o preço ou promover. | `dias` (inteiro), paginação |
| `vendas_por_periodo` | leitura | Viaturas vendidas num período (por defeito, o ano corrente): número, faturação, margem e o detalhe por mês. Com acesso a Custos inclui preços e margens. | `de` (data), `ate` (data), `detalhe` (sim/não) |
| `estatisticas_painel` | leitura | Os números do Dashboard: stock por estado, valor do inventário, vendas por mês, visualizações, contactos, taxa de contacto, mais vistas e por combustível/marca/preço. | `tipo` (carros \| motas) |

### Outros: utilizadores, testemunhos, definições, férias

| Ferramenta | Tipo | O que faz | Parâmetros (* obrigatório) |
|---|---|---|---|
| `listar_utilizadores` | leitura | Utilizadores do backoffice (só administradores): nome, utilizador, papel, separadores e tipos de viatura. | paginação |
| `criar_utilizador` | escrita | Cria um utilizador (só administradores) e devolve o link de convite para definir a palavra-passe. Depois use editar_acessos_utilizador para o papel e os separadores. | `utilizador`* (texto) |
| `gerar_convite_utilizador` | escrita | Gera um novo link para o utilizador definir a palavra-passe (só administradores). | `id`* (uuid) |
| `editar_acessos_utilizador` | **destrutiva** | Muda o papel (admin, chefe, vendedor, mecanico), os separadores e os tipos de viatura de um utilizador (só administradores). | `id`* (uuid), `papel`* (admin \| chefe \| vendedor \| mecanico), `separadores` (lista de dashboard \| carros \| pagina-inicial \| leads \| testemunhos \| integracoes \| anuncios \| utilizadores \| definicoes \| oficina \| horas \| financeiro \| partilhas), `tipos_viatura` (lista de car \| motorcycle) |
| `editar_dados_utilizador` | escrita | Muda o nome e o telemóvel de outra pessoa (só o dono da conta). | `id`* (uuid), `nome`* (texto), `telemovel` (texto) |
| `listar_testemunhos` | leitura | Testemunhos de clientes (publicados e por aprovar). | `publicados` (sim/não), paginação |
| `criar_testemunho` | escrita | Acrescenta um testemunho de cliente (fica por publicar). | `nome`* (texto), `texto`* (texto), `estrelas` (inteiro), `papel` (texto) |
| `publicar_testemunho` | escrita | Mostra ou esconde um testemunho no site. | `id`* (uuid), `publicado`* (sim/não) |
| `apagar_testemunho` | **destrutiva** | Apaga um testemunho. Irreversível. | `id`* (uuid) |
| `obter_definicoes` | leitura | Definições do site: marca, contactos, dados legais, marketing, reservas online, valor/hora da oficina e redes sociais. Sem chaves nem tokens. | — |
| `editar_definicoes` | escrita | Altera uma secção das definições (só administradores). Indique só os campos a mudar; o resto mantém-se. Secções: marca (company_name, tagline, logo_url, accent, accent_soft), contactos (whatsapp, messenger, phone, email), legal (legal_name, nif, credit_intermediary_url), marketing (ga4_id, pixel_id, reservation_enabled, deposit_amount), redes_sociais (facebook, instagram), valor_hora_oficina (workshop_hourly_rate). | `seccao`* (marca \| contactos \| legal \| marketing \| redes_sociais \| valor_hora_oficina), `valores`* (objeto) |
| `listar_ferias` | leitura | Dias de férias marcados (os próprios e, para quem decide, os da equipa) num período, com o estado do pedido. | `de` (data), `ate` (data), paginação |

## Recursos

| URI | Conteúdo |
|---|---|
| `backoffice://referencia/estados-viatura` | Estados possíveis de uma viatura e o que significam. |
| `backoffice://referencia/estados-lead` | Estados dos contactos (leads), tipos de pedido (origem), estados de visita e tipos de atividade. |
| `backoffice://referencia/categorias-gastos` | Categorias dos gastos das viaturas e estados das tarefas de preparação. |
| `backoffice://referencia/marcas-modelos` | Marcas de carros e motas e os modelos conhecidos de cada marca de carro. |
| `backoffice://referencia/opcoes-viatura` | Combustíveis, caixas, segmentos (carros e motas), cores, extras comuns e portais. |

## Prompts

| Prompt | Para quê | Argumentos (* obrigatório) |
|---|---|---|
| `resumo_do_dia` | O ponto da situação do stand hoje, com prioridades. | — |
| `responder_lead` | Prepara a resposta a um contacto (lead) com base no pedido e na viatura. | `lead_id`*, `canal` |
| `descricao_anuncio` | Escreve o título curto e a descrição do anúncio a partir da ficha da viatura. | `viatura`*, `tom` |
| `analisar_stock_parado` | Analisa as viaturas paradas há muito tempo e sugere ações (preço, fotos, destaque). | `dias` |

## Código

| Ficheiro | Conteúdo |
|---|---|
| `src/app/mcp/route.ts` | Endpoint MCP (Streamable HTTP, sem estado) |
| `src/app/mcp/oauth/*`, `src/app/.well-known/*` | OAuth 2.1 |
| `src/lib/mcp/oauth.ts`, `context.ts`, `http.ts` | Tokens cifrados, sessão por pedido, CORS |
| `src/lib/mcp/server.ts` | Cria o servidor e regista tudo |
| `src/lib/mcp/helpers.ts` | Registo de ferramentas, paginação, erros |
| `src/lib/mcp/tools/<área>.ts` | Uma área por ficheiro |
| `src/lib/mcp/resources.ts` | Recursos e prompts |
| `tests/mcp-server.test.mjs` | Testes de todas as ferramentas |
