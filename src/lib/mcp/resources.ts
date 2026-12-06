import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { BODY_TYPES, CHANNELS, FUEL_TYPES, TRANSMISSIONS } from "@/lib/schemas";
import { CAR_BRANDS, CAR_COLORS, COMMON_EXTRAS } from "@/lib/car-brands";
import { CAR_MODELS } from "@/lib/car-models";
import { MOTORCYCLE_BODIES, MOTORCYCLE_BRANDS } from "@/lib/vehicle-categories";
import { COST_LABELS, TASK_LABELS } from "@/lib/operations";
import { LEAD_STATUS_LABELS } from "@/lib/lead-filters";
import { STATUS_LABELS } from "@/lib/mcp/tools/viaturas";
import { LEAD_KIND_LABELS } from "@/lib/mcp/tools/leads";

/** Dados de referência (fixos no código), como recursos MCP. */
const REFERENCE: Record<string, { title: string; description: string; data: () => unknown }> = {
  "estados-viatura": {
    title: "Estados de viatura",
    description: "Estados possíveis de uma viatura e o que significam.",
    data: () => ({
      estados: STATUS_LABELS,
      regras: [
        "workshop: na oficina, só aparece na Oficina; sai com marcar_viatura_preparada.",
        "draft/prepared: não aparece no site.",
        "published: à venda no site (e nos portais marcados).",
        "reserved: reservada; com reserva e sinal, cancela-se no contacto (cancelar_reserva).",
        "sold: vendida; regista sempre preço e data (mudar_estado_viatura com preço ou concluir_venda no contacto). Sair de vendida é só para o administrador corrigir um engano.",
      ],
    }),
  },
  "estados-lead": {
    title: "Estados e origens de contacto",
    description: "Estados dos contactos (leads), tipos de pedido (origem), estados de visita e tipos de atividade.",
    data: () => ({
      estados: LEAD_STATUS_LABELS,
      origens: LEAD_KIND_LABELS,
      visitas: { requested: "Pedida", confirmed: "Confirmada", done: "Realizada", no_show: "Não compareceu", cancelled: "Cancelada" },
      atividades: { note: "Nota", call: "Chamada", message: "Mensagem", proposal: "Proposta", visit: "Visita" },
    }),
  },
  "categorias-gastos": {
    title: "Categorias de gastos",
    description: "Categorias dos gastos das viaturas e estados das tarefas de preparação.",
    data: () => ({ categorias: COST_LABELS, tarefas: TASK_LABELS }),
  },
  "marcas-modelos": {
    title: "Marcas e modelos",
    description: "Marcas de carros e motas e os modelos conhecidos de cada marca de carro.",
    data: () => ({ carros: CAR_BRANDS, motas: MOTORCYCLE_BRANDS, modelos: CAR_MODELS }),
  },
  "opcoes-viatura": {
    title: "Opções da ficha da viatura",
    description: "Combustíveis, caixas, segmentos (carros e motas), cores, extras comuns e portais.",
    data: () => ({
      combustiveis: FUEL_TYPES,
      caixas: TRANSMISSIONS,
      segmentos: BODY_TYPES,
      segmentos_mota: MOTORCYCLE_BODIES,
      cores: CAR_COLORS,
      extras_comuns: COMMON_EXTRAS,
      portais: CHANNELS,
    }),
  },
};

export const RESOURCE_NAMES = Object.keys(REFERENCE);

export function registerResources(server: McpServer) {
  for (const [name, r] of Object.entries(REFERENCE)) {
    const uri = `backoffice://referencia/${name}`;
    server.registerResource(name, uri, { title: r.title, description: r.description, mimeType: "application/json" }, async () => ({
      contents: [{ uri, mimeType: "application/json", text: JSON.stringify(r.data(), null, 2) }],
    }));
  }
}

export const PROMPT_NAMES = ["resumo_do_dia", "responder_lead", "descricao_anuncio", "analisar_stock_parado"];

export function registerPrompts(server: McpServer) {
  server.registerPrompt(
    "resumo_do_dia",
    { title: "Resumo do dia", description: "O ponto da situação do stand hoje, com prioridades." },
    () => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              "Faz o resumo do dia do stand. Usa resumo_diario e, se houver contactos sem resposta ou em atraso, listar_leads com essa prioridade. " +
              "Apresenta em português de Portugal, curto: 1) o que é urgente hoje (contactos por responder, visitas, reservas a expirar), " +
              "2) o que correu ontem/hoje (publicações, vendas), 3) oficina, 4) três ações recomendadas, por ordem. Não alteres nada sem me perguntar.",
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "responder_lead",
    {
      title: "Responder a um contacto",
      description: "Prepara a resposta a um contacto (lead) com base no pedido e na viatura.",
      argsSchema: {
        lead_id: z.string().describe("Id do contacto"),
        canal: z.string().optional().describe("whatsapp, email ou telefone (guião)"),
      },
    },
    ({ lead_id, canal }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Prepara a resposta ao contacto ${lead_id} por ${canal || "WhatsApp"}. Lê o contacto com obter_lead e, se tiver viatura, obter_viatura e obter_anuncio. ` +
              "Escreve em português de Portugal, tom simpático e profissional, curto, responde exatamente ao que o cliente pediu (preço, retoma, financiamento, visita…), " +
              "e termina com uma pergunta ou proposta de visita. Não inventes dados da viatura. Mostra-me o texto antes; só depois de eu aprovar, regista com adicionar_nota_lead e marca como contactado.",
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "descricao_anuncio",
    {
      title: "Gerar descrição de anúncio",
      description: "Escreve o título curto e a descrição do anúncio a partir da ficha da viatura.",
      argsSchema: {
        viatura: z.string().describe("Id, slug ou matrícula"),
        tom: z.string().optional().describe("Ex.: premium, direto, familiar"),
      },
    },
    ({ viatura, tom }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Lê a viatura ${viatura} com obter_viatura. Escreve, em português de Portugal e tom ${tom || "premium mas direto"}: ` +
              "1) uma frase curta (tagline, máx. 160 caracteres); 2) uma descrição de 600–1200 caracteres com os pontos fortes reais (equipamento, km, histórico, garantia), sem inventar nada que não esteja na ficha; " +
              "3) os 5 extras mais relevantes. Mostra-me primeiro; só com o meu OK grava com editar_viatura (tagline e description).",
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "analisar_stock_parado",
    {
      title: "Analisar stock parado",
      description: "Analisa as viaturas paradas há muito tempo e sugere ações (preço, fotos, destaque).",
      argsSchema: { dias: z.string().optional().describe("Mínimo de dias em stock (por defeito 60)") },
    },
    ({ dias }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Usa viaturas_paradas (dias=${dias || "60"}) e, se tiver acesso, margem_por_viatura. Para cada viatura diz porque achas que está parada ` +
              "(visualizações, contactos, preço, fotos) e propõe uma ação concreta: baixar o preço (quanto, sem passar a margem para negativo), melhorar fotos/descrição, destacar ou publicar no OLX. Não alteres nada sem me perguntar.",
          },
        },
      ],
    }),
  );
}
