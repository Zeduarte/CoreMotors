# IUC e inspeção: datas na ficha e avisos por WhatsApp

Aprovado a 2026-12-11.

## Porquê
Um stand tem dezenas de viaturas com prazos próprios. Esquecer um IUC ou uma inspeção custa dinheiro; a equipa quer ser avisada a tempo.

## O que faz
- Ficha: **Próxima inspeção** e **Data limite do IUC**, opcionais e privadas (nunca no site). Ao criar sem datas, pergunta «Guardar sem datas?».
- O IUC preenche-se sozinho quando se indica a inspeção (ou no botão da sugestão) e pode corrigir-se.
- **IUC pago** (uma ou várias viaturas) passa a data para o ano seguinte. Só aceita prazos do ano corrente ou em atraso: um segundo clique não salta um ano.
- **Inspeção feita** regista hoje como última inspeção e pede a data da próxima.
- WhatsApp, a partir das 9h de Lisboa: **dia 1**, o que vence no mês e o que está em atraso; **segundas-feiras**, as inspeções desta semana e da próxima.
- Dois vistos no perfil, desligados por defeito. Recebe quem tem telefone, o separador Viaturas e acesso ao tipo da viatura. Vendidas não contam; sem nada a avisar, não há mensagem.

## Regra do IUC (Decreto-Lei 161/2026)
| Ano | Prazo preenchido |
|---|---|
| até 2026 | último dia do mês da inspeção (aniversário da matrícula) |
| 2027 | 31 de outubro, ou 31 de julho se o administrador o escolher (total acima de 500 €) |
| 2028 em diante | 30 de abril |

Desde 2027 paga quem tem a viatura em seu nome a 1 de janeiro; a ficha avisa disso. As prestações não são seguidas uma a uma: o site guarda um só prazo por viatura.

## Alternativas
- **Modelo de mensagem próprio**: mais legível, mas espera pela aprovação da Meta. Usa-se o «aviso geral».
- **Tarefa agendada nova**: desnecessária; a manutenção já corre de 15 em 15 minutos e a fila já garante «nunca duas vezes».
- **Tabela própria de prazos**: só valia a pena com histórico ou prestações.

## Onde
- `src/lib/vehicle-deadlines.ts`: regras das datas (puro, partilhado pela ficha e pelo servidor).
- `supabase/migrations/0061_iuc_inspecao.sql`: colunas, catálogo dos avisos e `queue_whatsapp_deadlines`. A 0060 está reservada pelas Partilhas Fast, na `core/core`.
- `src/lib/notification-events.ts`: texto das mensagens (máximo 900 caracteres, o atraso primeiro).
- `src/lib/actions/deadlines.ts`: IUC pago, inspeção feita e mês de 2027.

## Casos a garantir nos testes
1. Duplo clique em «IUC pago». 2. Frota grande com o mesmo prazo não rebenta o limite da mensagem. 3. Quem só tem motas não vê carros. 4. Site publicado antes da migração continua a gravar viaturas. 5. Editar por outra via (MCP) não apaga as datas.
