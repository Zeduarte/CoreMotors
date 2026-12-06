import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  addLeadActivity,
  closeSale,
  confirmDeposit,
  eraseLeadPersonalData,
  releaseReservation,
  reserveVehicle,
  saveLeadFollowup,
  saveLeadNotesForm,
} from "@/lib/actions/operations";
import { quickAssign, quickContacted, quickSnooze } from "@/lib/actions/lead-quick";
import { confirmVisit, createVisit, scheduleVisit, setVisitOutcome } from "@/lib/actions/visits";
import { requireSection } from "@/lib/guard";
import { revalidatePublic } from "@/lib/public-cache";
import { deliverNotificationsSoon } from "@/lib/notifications-kick";
import { carTypesError } from "@/lib/vehicle-access";
import { filterByVehicleType } from "@/lib/vehicle-context";
import { LEAD_STATUS_LABELS } from "@/lib/lead-filters";
import { isValidPhone, compactPhone } from "@/lib/phone";
import type { LeadRow, LeadStatus } from "@/lib/supabase/database.types";
import {
  check,
  date,
  db,
  fail,
  fd,
  fromAction,
  getAllowedVehicleTypes,
  getCurrentProfile,
  needSection,
  page,
  pagination,
  range,
  searchTerm,
  tool,
  uuid,
} from "@/lib/mcp/helpers";
import { findCar } from "@/lib/mcp/tools/viaturas";

export const LEAD_KINDS = ["contact", "test_drive", "finance", "trade_in", "order", "reservation", "offer", "alert", "visit"] as const;
export const LEAD_KIND_LABELS: Record<string, string> = {
  contact: "Contacto",
  test_drive: "Test drive",
  finance: "Financiamento",
  trade_in: "Retoma",
  order: "Encomenda",
  reservation: "Reserva online",
  offer: "Proposta",
  alert: "Alerta de stock",
  visit: "Visita",
};
const OPEN: LeadStatus[] = ["new", "contacted", "proposal"];

function leadSummary(l: LeadRow, staff: Map<string, string>) {
  const open = OPEN.includes(l.status);
  return {
    id: l.id,
    nome: l.name,
    telefone: l.phone,
    email: l.email || null,
    origem: LEAD_KIND_LABELS[l.kind] ?? l.kind,
    estado: LEAD_STATUS_LABELS[l.status] ?? l.status,
    estado_id: l.status,
    viatura: l.car_label,
    viatura_id: l.car_id,
    responsavel: l.assigned_to ? staff.get(l.assigned_to) ?? l.assigned_to : null,
    sem_resposta: l.status === "new" && !l.first_contacted_at,
    proxima_acao: l.next_action,
    proxima_acao_em: l.next_action_at,
    em_atraso: open && !!l.next_action_at && Date.parse(l.next_action_at) < Date.now(),
    visita: l.visit_at ? { em: l.visit_at, estado: l.visit_status } : null,
    mensagem: l.message ? l.message.slice(0, 300) : null,
    criado_em: l.created_at,
  };
}

async function staffMap(): Promise<Map<string, string>> {
  const { data } = await (await db()).rpc("staff_directory");
  return new Map((data ?? []).map((p: { id: string; full_name: string }) => [p.id, p.full_name]));
}

/** O contacto (com a RLS e o tipo de viatura do utilizador). */
export async function loadLead(id: string): Promise<LeadRow> {
  const { data, error } = await (await db()).from("leads").select("*").eq("id", id).maybeSingle();
  if (error) fail(`Não foi possível ler o contacto: ${error.message}`);
  if (!data) fail("Contacto não encontrado (ou sem acesso).");
  const types = await getAllowedVehicleTypes();
  if (data.vehicle_type && !types.includes(data.vehicle_type)) fail("Sem acesso a este contacto.");
  return data as LeadRow;
}

/** Guarda o seguimento mantendo o que não muda (a ação do backoffice pede o formulário inteiro). */
async function followup(lead: LeadRow, changes: Partial<Record<"assigned_to" | "car_id" | "next_action" | "next_action_at" | "status" | "loss_reason", string | null>>) {
  const merged = {
    id: lead.id,
    assigned_to: lead.assigned_to ?? "",
    car_id: lead.car_id ?? "",
    next_action: lead.next_action ?? "",
    next_action_at: lead.next_action_at ?? "",
    status: lead.status,
    loss_reason: lead.loss_reason ?? "",
    ...Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v ?? ""])),
  };
  return saveLeadFollowup(fd(merged));
}

export function registerLeads(server: McpServer) {
  tool(server, {
    name: "listar_leads",
    title: "Listar contactos (leads)",
    description:
      "Contactos/leads com filtros: estado, prioridade (sem_resposta, em_atraso, por_atribuir), viatura, origem (tipo de pedido), responsável, período e pesquisa. Os mais recentes primeiro.",
    readOnly: true,
    input: {
      estado: z.array(z.enum(["new", "contacted", "proposal", "won", "lost", "closed"])).optional(),
      prioridade: z.enum(["sem_resposta", "em_atraso", "por_atribuir"]).optional(),
      viatura: z.string().max(80).optional().describe("Id, slug ou matrícula da viatura"),
      origem: z.enum(LEAD_KINDS).optional().describe("Tipo de pedido: contact, test_drive, finance, trade_in, order, reservation, offer, alert, visit"),
      responsavel: z.string().max(40).optional().describe("Id do responsável, ou «eu»"),
      de: date("de").optional().describe("Criados a partir de (AAAA-MM-DD)"),
      ate: date("ate").optional().describe("Criados até (inclusive)"),
      pesquisa: z.string().max(100).optional().describe("Nome, email, telefone ou viatura"),
      ...pagination,
    },
    run: async (a) => {
      const me = await needSection("leads", "Contactos");
      const supabase = await db();
      const types = await getAllowedVehicleTypes();
      let q = filterByVehicleType(supabase.from("leads").select("*", { count: "exact" }), types);
      if (a.estado?.length) q = q.in("status", a.estado);
      if (a.prioridade === "em_atraso") q = q.in("status", OPEN).lt("next_action_at", new Date().toISOString());
      if (a.prioridade === "sem_resposta") q = q.eq("status", "new").is("first_contacted_at", null);
      if (a.prioridade === "por_atribuir") q = q.is("assigned_to", null).in("status", OPEN);
      if (a.viatura) q = q.eq("car_id", (await findCar(a.viatura)).id);
      if (a.origem) q = q.eq("kind", a.origem);
      if (a.responsavel) q = q.eq("assigned_to", a.responsavel === "eu" ? me.id : uuid().parse(a.responsavel));
      if (a.de) q = q.gte("created_at", `${a.de}T00:00:00Z`);
      if (a.ate) q = q.lte("created_at", `${a.ate}T23:59:59Z`);
      const t = searchTerm(a.pesquisa);
      if (t) q = q.or(["name", "email", "phone", "car_label"].map((c) => `${c}.ilike.%${t}%`).join(","));
      const [from, to] = range(a);
      const [{ data, count }, staff] = await Promise.all([
        q.order("created_at", { ascending: false }).order("id").range(from, to).then((r) => check(r, "os contactos")),
        staffMap(),
      ]);
      return page((data ?? []).map((l) => leadSummary(l as LeadRow, staff)), count, a);
    },
  });

  tool(server, {
    name: "obter_lead",
    title: "Obter contacto",
    description: "Contacto completo: dados, mensagem, seguimento, histórico de atividades, reservas e viatura.",
    readOnly: true,
    input: { id: uuid() },
    run: async ({ id }) => {
      await needSection("leads", "Contactos");
      const lead = await loadLead(id);
      const supabase = await db();
      const [acts, res, staff] = await Promise.all([
        supabase.from("lead_activities").select("kind,body,created_by,created_at").eq("lead_id", id).order("created_at", { ascending: false }).limit(50),
        supabase.from("reservations").select("*").eq("lead_id", id),
        staffMap(),
      ]);
      return {
        ...leadSummary(lead, staff),
        mensagem: lead.message,
        notas: lead.notes,
        motivo_perda: lead.loss_reason,
        detalhes: lead.car_details,
        data_preferida: lead.preferred_date,
        primeiro_contacto_em: lead.first_contacted_at,
        atividades: (acts.data ?? []).map((x) => ({ ...x, autor: x.created_by ? staff.get(x.created_by) ?? null : null })),
        reservas: res.data ?? [],
      };
    },
  });

  tool(server, {
    name: "criar_lead",
    title: "Criar contacto",
    description: "Regista um contacto recebido por telefone, no stand ou noutro canal. Fica «Novo» (ou atribuído a quem indicar).",
    input: {
      nome: z.string().trim().min(2).max(120),
      telefone: z.string().max(30).optional(),
      email: z.string().email().max(200).optional(),
      mensagem: z.string().max(4000).optional(),
      origem: z.enum(LEAD_KINDS).default("contact"),
      viatura: z.string().max(80).optional().describe("Id, slug ou matrícula da viatura de interesse"),
      atribuir_a: z.string().max(40).optional().describe("Id do responsável, ou «eu»"),
    },
    run: async (a) => {
      const me = await requireSection("leads");
      if (!a.telefone && !a.email) fail("Indique o telefone ou o email.");
      if (a.telefone && !isValidPhone(a.telefone)) fail("Telefone inválido.");
      const supabase = await db();
      let carId: string | null = null;
      let carLabel: string | null = null;
      let vehicleType: "car" | "motorcycle" | null = null;
      if (a.viatura) {
        const car = await findCar(a.viatura);
        const denied = await carTypesError(supabase, me, [car.id]);
        if (denied) fail(denied);
        carId = car.id;
        carLabel = `${car.make} ${car.model} ${car.year ?? ""}`.trim();
        vehicleType = car.vehicle_type ?? "car";
      } else {
        const types = await getAllowedVehicleTypes();
        vehicleType = types.length === 1 ? types[0]! : null;
      }
      const assigned = a.atribuir_a === "eu" ? me.id : a.atribuir_a ? uuid().parse(a.atribuir_a) : null;
      const { data, error } = await supabase
        .from("leads")
        .insert({
          name: a.nome,
          email: a.email ?? "",
          phone: a.telefone ? compactPhone(a.telefone) : null,
          message: a.mensagem ?? null,
          kind: a.origem,
          status: "new",
          car_id: carId,
          car_label: carLabel,
          vehicle_type: vehicleType,
        })
        .select("id")
        .single();
      if (error || !data) fail(`Não foi possível criar o contacto: ${error?.message ?? "sem resposta"}`);
      await supabase.from("lead_activities").insert({ lead_id: data.id, kind: "note", body: "Contacto registado pelo assistente (Claude).", created_by: me.id });
      if (assigned) {
        const r = await quickAssign(data.id, assigned);
        if (!r.ok) return { ok: true, id: data.id, aviso: `Criado, mas não atribuído: ${r.error}` };
      }
      revalidatePublic("/admin", "layout");
      deliverNotificationsSoon();
      return { ok: true, id: data.id, mensagem: "Contacto criado." };
    },
  });

  tool(server, {
    name: "atualizar_estado_lead",
    title: "Mudar estado do contacto",
    description:
      "Muda o estado: contacted (em contacto), proposal (proposta), lost (perdido — pede motivo), closed (fechado), new. Para ganhar use concluir_venda.",
    destructive: true,
    input: {
      id: uuid(),
      estado: z.enum(["new", "contacted", "proposal", "lost", "closed"]),
      motivo_perda: z.string().max(1000).optional().describe("Obrigatório para lost"),
    },
    run: async ({ id, estado, motivo_perda }) => {
      if (estado === "lost" && !motivo_perda) fail("Indique o motivo_perda.");
      const lead = await loadLead(id);
      return fromAction(await followup(lead, { status: estado, loss_reason: motivo_perda ?? "" }), `Estado: ${LEAD_STATUS_LABELS[estado]}.`);
    },
  });

  tool(server, {
    name: "definir_proxima_acao_lead",
    title: "Próxima ação do contacto",
    description: "Define (ou limpa, com texto vazio) a próxima ação e quando. Ou adia: 1h, amanhã às 10:00, 3 dias.",
    input: {
      id: uuid(),
      acao: z.string().max(500).optional().describe("Ex.: Ligar ao cliente"),
      quando: z.string().max(40).optional().describe("Data e hora ISO (ex.: 2026-12-07T10:00:00+00:00)"),
      adiar: z.enum(["1h", "tomorrow", "3d"]).optional().describe("Em alternativa a acao/quando"),
    },
    run: async ({ id, acao, quando, adiar }) => {
      if (adiar) return fromAction(await quickSnooze(id, adiar), "Contacto adiado.");
      const lead = await loadLead(id);
      return fromAction(await followup(lead, { next_action: acao ?? "", next_action_at: quando ?? "" }), "Próxima ação guardada.");
    },
  });

  tool(server, {
    name: "marcar_lead_contactado",
    title: "Marcar contacto como contactado",
    description: "«Já contactei»: um contacto novo passa a «Em contacto» e fica registado no histórico.",
    input: { id: uuid() },
    run: async ({ id }) => fromAction(await quickContacted(id), "Contacto marcado como contactado."),
  });

  tool(server, {
    name: "atribuir_lead",
    title: "Atribuir contacto",
    description: "Atribui o contacto a alguém da equipa (avisado por WhatsApp, se ativo). Vazio tira o responsável. Ver listar_equipa.",
    input: { id: uuid(), responsavel: z.string().max(40).describe("Id do responsável, «eu» ou vazio") },
    run: async ({ id, responsavel }) => {
      const me = await getCurrentProfile();
      const who = responsavel === "eu" ? me?.id ?? "" : responsavel;
      return fromAction(await quickAssign(id, who), who ? "Contacto atribuído." : "Responsável retirado.");
    },
  });

  tool(server, {
    name: "adicionar_nota_lead",
    title: "Adicionar atividade/nota ao contacto",
    description: "Regista no histórico do contacto uma nota, chamada, mensagem, proposta ou visita.",
    input: {
      id: uuid(),
      tipo: z.enum(["note", "call", "message", "proposal", "visit"]).default("note"),
      texto: z.string().trim().min(1).max(4000),
    },
    run: async ({ id, tipo, texto }) => fromAction(await addLeadActivity(fd({ lead_id: id, kind: tipo, body: texto })), "Atividade registada."),
  });

  tool(server, {
    name: "guardar_notas_lead",
    title: "Guardar notas internas do contacto",
    description: "Substitui as notas internas do contacto (campo «Notas»).",
    idempotent: true,
    input: { id: uuid(), notas: z.string().max(5000) },
    run: async ({ id, notas }) => fromAction(await saveLeadNotesForm(fd({ id, notes: notas })), "Notas guardadas."),
  });

  tool(server, {
    name: "associar_lead_viatura",
    title: "Associar contacto a viatura",
    description: "Liga o contacto à viatura de interesse (ou desliga, com viatura vazia).",
    input: { id: uuid(), viatura: z.string().max(80).describe("Id, slug ou matrícula; vazio para desligar") },
    run: async ({ id, viatura }) => {
      const lead = await loadLead(id);
      const carId = viatura ? (await findCar(viatura)).id : "";
      return fromAction(await followup(lead, { car_id: carId }), carId ? "Viatura associada." : "Viatura desassociada.");
    },
  });

  tool(server, {
    name: "reservar_viatura",
    title: "Reservar viatura para o contacto",
    description: "Cria a reserva da viatura do contacto, com prazo e sinal. A viatura passa a «Reservada» e expira sozinha no prazo.",
    destructive: true,
    input: {
      lead_id: uuid("lead_id"),
      expira_em: z.string().min(10).max(40).describe("Data/hora ISO do fim da reserva"),
      sinal: z.number().min(0).max(9999999999).default(0).describe("Valor do sinal (€)"),
    },
    run: async ({ lead_id, expira_em, sinal }) => fromAction(await reserveVehicle(fd({ lead: lead_id, expiry: expira_em, deposit: sinal })), "Viatura reservada."),
  });

  tool(server, {
    name: "cancelar_reserva",
    title: "Cancelar reserva",
    description: "Cancela uma reserva: a viatura volta a estar disponível.",
    destructive: true,
    input: { reserva_id: uuid("reserva_id") },
    run: async ({ reserva_id }) => fromAction(await releaseReservation(fd({ id: reserva_id })), "Reserva cancelada."),
  });

  tool(server, {
    name: "confirmar_sinal_reserva",
    title: "Confirmar sinal da reserva",
    description: "Marca o sinal da reserva como recebido.",
    idempotent: true,
    input: { reserva_id: uuid("reserva_id") },
    run: async ({ reserva_id }) => fromAction(await confirmDeposit(fd({ id: reserva_id })), "Sinal confirmado."),
  });

  tool(server, {
    name: "concluir_venda",
    title: "Concluir venda",
    description: "Concluir a venda no contacto: a viatura passa a vendida, o contacto a ganho, e o preço e a data vão para Custos e margens (o OLX acompanha).",
    destructive: true,
    input: { lead_id: uuid("lead_id"), preco: z.number().positive(), data: date() },
    run: async ({ lead_id, preco, data }) => fromAction(await closeSale(fd({ lead: lead_id, amount: preco, sale_date: data })), "Venda concluída."),
  });

  tool(server, {
    name: "apagar_dados_pessoais_lead",
    title: "Apagar dados pessoais (RGPD)",
    description: "Só administradores. Apaga o contacto ou, se tiver reservas/venda, anonimiza-o. Irreversível.",
    destructive: true,
    input: { id: uuid(), confirmar: z.literal(true).describe("Tem de ser true") },
    run: async ({ id }) => fromAction(await eraseLeadPersonalData(fd({ id })), "Dados pessoais apagados."),
  });

  tool(server, {
    name: "listar_equipa",
    title: "Listar equipa",
    description: "Pessoas da equipa (id, nome, papel) — para atribuir contactos e tarefas.",
    readOnly: true,
    input: {},
    run: async () => {
      const { data } = check(await (await db()).rpc("staff_directory"), "a equipa");
      return data ?? [];
    },
  });

  // ---- Visitas ao stand ---------------------------------------------------------

  tool(server, {
    name: "listar_visitas",
    title: "Listar visitas",
    description: "Visitas ao stand num período (por defeito, os próximos 14 dias), com estado: requested (pedida), confirmed, done, no_show, cancelled.",
    readOnly: true,
    input: {
      de: date("de").optional(),
      ate: date("ate").optional(),
      estado: z.array(z.enum(["requested", "confirmed", "done", "no_show", "cancelled"])).optional(),
      ...pagination,
    },
    run: async (a) => {
      await needSection("leads", "Contactos");
      const types = await getAllowedVehicleTypes();
      const from = a.de ? `${a.de}T00:00:00Z` : new Date().toISOString();
      const to = a.ate ? `${a.ate}T23:59:59Z` : new Date(Date.now() + 14 * 86_400_000).toISOString();
      let q = filterByVehicleType((await db()).from("leads").select("id,name,phone,car_label,car_id,visit_at,visit_status,assigned_to,status", { count: "exact" }), types)
        .not("visit_at", "is", null)
        .gte("visit_at", from)
        .lte("visit_at", to);
      if (a.estado?.length) q = q.in("visit_status", a.estado);
      const [r0, r1] = range(a);
      const { data, count } = check(await q.order("visit_at").range(r0, r1), "as visitas");
      return page(data ?? [], count, a);
    },
  });

  tool(server, {
    name: "agendar_visita",
    title: "Agendar visita",
    description: "Marca (ou muda) a visita de um contacto existente (lead_id) ou de um cliente novo (nome + telefone). Fica confirmada e o cliente recebe a confirmação por WhatsApp, se ativo.",
    openWorld: true,
    input: {
      quando: z.string().min(10).max(40).describe("Data/hora ISO, no futuro"),
      lead_id: uuid("lead_id").optional(),
      nome: z.string().min(2).max(120).optional(),
      telefone: z.string().max(30).optional(),
      viatura: z.string().max(80).optional(),
      whatsapp_autorizado: z.boolean().default(false).describe("O cliente aceitou receber mensagens por WhatsApp"),
    },
    run: async (a) => {
      if (a.lead_id) return fromAction(await scheduleVisit(fd({ id: a.lead_id, at: a.quando })), "Visita marcada.");
      if (!a.nome || !a.telefone) fail("Indique lead_id, ou nome e telefone de um cliente novo.");
      const carId = a.viatura ? (await findCar(a.viatura)).id : "";
      return fromAction(
        await createVisit(fd({ name: a.nome, phone: a.telefone, car_id: carId, at: a.quando, whatsapp_opt_in: a.whatsapp_autorizado ? "yes" : undefined })),
        "Visita marcada.",
      );
    },
  });

  tool(server, {
    name: "confirmar_visita",
    title: "Confirmar visita pedida",
    description: "Confirma uma visita pedida pelo cliente (avisa-o por WhatsApp, se ativo).",
    openWorld: true,
    input: { lead_id: uuid("lead_id") },
    run: async ({ lead_id }) => fromAction(await confirmVisit(fd({ id: lead_id })), "Visita confirmada."),
  });

  tool(server, {
    name: "resultado_visita",
    title: "Resultado da visita",
    description: "Fecha a visita: done (realizada), no_show (não veio) ou cancelled (cancelada/recusada — o cliente é avisado).",
    destructive: true,
    input: { lead_id: uuid("lead_id"), resultado: z.enum(["done", "no_show", "cancelled"]) },
    run: async ({ lead_id, resultado }) => fromAction(await setVisitOutcome(fd({ id: lead_id, status: resultado })), "Resultado guardado."),
  });
}
