# CoreMotors Partilhas Fast (extensão do Chrome)

A extensão do separador **Partilhas → Fast** do backoffice
(`/admin/partilhas/fast`). Pode estar instalada ao lado da extensão
«CoreMotors Partilhas» (a do separador **Low**): usam mensagens diferentes.

## Instalar

1. Corra `npm run dev` (ou `npm run extensao`): o script
   `scripts/build-extension.mjs` copia `extension/fb-page.js` para esta pasta e
   gera `public/extensao/coremotors-partilhas-fast.zip`.
2. Em `chrome://extensions` ligue o **Modo de programador** → **Carregar sem
   compactação** → escolha esta pasta (ou o ZIP descompactado).
3. Abra **Partilhas → Fast**, clique no ícone da extensão e em **Autorizar
   este site**.

## Como funciona

- `bridge.js` passa as mensagens da página (`coremotors-fast-page`) ao service
  worker e devolve as respostas (`coremotors-fast-ext`).
- `background.js` só faz duas coisas: ler a lista de grupos
  (`/groups/joins/`) e partilhar o anúncio num grupo (abre o anúncio →
  Partilhar → Grupo → pesquisa o grupo → Publicar), numa janela própria.
- `fb-page.js` é o mesmo da extensão Low (não editar aqui: é gerado).

A página manda um grupo de cada vez; a lista do que foi partilhado, as
execuções e o histórico ficam no browser (localStorage) de quem usa a página.

Ao alterar a extensão, suba `version` em `manifest.json` e recarregue-a em
`chrome://extensions`.
