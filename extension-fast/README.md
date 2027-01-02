# CoreMotors Partilhas Fast (extensão do Chrome)

A extensão do separador **Partilhas** do backoffice (`/admin/partilhas/fast`;
`/admin/partilhas` leva lá).

## Instalar

1. Corra `npm run dev` (ou `npm run extensao`): o script
   `scripts/build-extension.mjs` gera
   `public/extensao/coremotors-partilhas-fast.zip` a partir desta pasta.
2. Em `chrome://extensions` ligue o **Modo de programador** → **Carregar sem
   compactação** → escolha esta pasta (ou o ZIP descompactado).
3. Abra **Partilhas**, clique no ícone da extensão e em **Autorizar este site**.

Com vários perfis do Chrome (um por conta do Facebook), instale-a em cada um e
escolha na página «Este Chrome trabalha para».

## Como funciona

- `bridge.js` passa as mensagens da página (`coremotors-fast-page`) ao service
  worker e devolve as respostas (`coremotors-fast-ext`).
- `background.js` trabalha numa janela própria do Facebook (sem lhe tirar o
  foco): lê a lista de grupos da janela Partilhar → Grupo do anúncio, partilha
  o anúncio num grupo (e guarda o link de «Ver publicação»), adere aos
  primeiros grupos de uma pesquisa, troca de conta do Facebook (sessão
  guardada ou email e palavra-passe, só nesta extensão) e abre a página à hora
  dos horários ou quando há um pedido do telemóvel.
- `fb-page.js` corre dentro da página do Facebook e faz os cliques.

As contas, os anúncios, os grupos e as execuções ficam no Supabase (migração
0060); as palavras-passe e as sessões do Facebook ficam só no
`chrome.storage.local` desta extensão.

## Partilhar remotamente

No telemóvel não há extensão: o botão «Partilhar remotamente» do anúncio deixa
um pedido na base de dados (migração 0065). De 30 em 30 segundos a extensão
pergunta se há pedidos (diretamente ao Supabase, com uma chave deste Chrome que
só serve para isso) e, se houver, abre a página em segundo plano, que partilha e
se fecha no fim. Com a página Partilhas aberta, é ela que vai buscar o pedido.

No computador é preciso:

1. a extensão v0.8.0 ou mais recente, com o site autorizado;
2. abrir **Partilhas** uma vez, com o mesmo utilizador do telemóvel (é aí que o
   Chrome fica registado), e deixar a sessão do backoffice iniciada;
3. o Chrome aberto e o computador sem suspender.

Um pedido que ninguém vá buscar numa hora já não corre.

Ao alterar a extensão, suba `version` em `manifest.json` e recarregue-a em
`chrome://extensions`.
