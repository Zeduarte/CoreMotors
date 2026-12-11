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
  dos horários.
- `fb-page.js` corre dentro da página do Facebook e faz os cliques.

As contas, os anúncios, os grupos e as execuções ficam no Supabase (migração
0060); as palavras-passe e as sessões do Facebook ficam só no
`chrome.storage.local` desta extensão.

Ao alterar a extensão, suba `version` em `manifest.json` e recarregue-a em
`chrome://extensions`.
