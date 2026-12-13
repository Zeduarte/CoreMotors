import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getDashboardStats } from "@/lib/admin-queries";
import { allRows } from "@/lib/pagination";
import { daysInStock, margin } from "@/lib/operations";
import { canAccess, hasPerk, type Section } from "@/lib/permissions";
import { filterByVehicleType } from "@/lib/vehicle-context";
import {
  date,
  daysBetween,
  db,
  fail,
  getAllowedVehicleTypes,
  getCurrentProfile,
  money,
  needSection,
  pageOf,
  pagination,
  todayLisbon,
  tool,
  type Db,
} from "@/lib/mcp/helpers";
import { findCar, STATUS_LABELS } from "@/lib/mcp/tools/viaturas";
import type { CarRow } from "@/lib/supabase/database.types";

type CarLite = { id: string; make: string; model: string; license_plate: string | null; price: number | null; status: string; vehicle_type: string; created_at: string; sold_at: string | null };

/**
 * Custos e margens de cada viatura — o mesmo cálculo da página «Custos e
 * margens»: custos registados + horas da oficina × valor/hora (o da viatura,
 * ou o por defeito).
 */
async function margins(supabase: Db, cars: CarLite[]) {
  // Aquisição e margens: permissões à parte, como na página (desligadas por defeito).
  const me = await getCurrentProfile();
  const seePurchase = hasPerk(me, "aquisicao");
  const seeMargin = hasPerk(me, "margem");
  const ids = new Set(cars.map((c) => c.id));
  const [fin, costs, tasks, settings] = await Promise.all([
    allRows((a, b) => supabase.from("vehicle_financials").select("*").order("car_id").range(a, b)),
    allRows((a, b) => supabase.from("vehicle_costs").select("car_id,amount").order("id").range(a, b)),
    allRows((a, b) => supabase.from("vehicle_tasks").select("car_id,hours").order("id").range(a, b)),
    supabase.from("site_settings").select("workshop_hourly_rate").eq("id", 1).maybeSingle(),
  ]);
  const rate = Number(settings.data?.workshop_hourly_rate ?? 0) || 0;
  const finBy = new Map(fin.filter((f) => ids.has(f.car_id)).map((f) => [f.car_id, f]));
  const costBy = new Map<string, number>();
  for (const c of costs) if (ids.has(c.car_id)) costBy.set(c.car_id, (costBy.get(c.car_id) ?? 0) + Number(c.amount));
  const hoursBy = new Map<string, number>();
  for (const t of tasks) if (ids.has(t.car_id)) hoursBy.set(t.car_id, (hoursBy.get(t.car_id) ?? 0) + Number(t.hours || 0));
  return cars.map((c) => {
    const f = finBy.get(c.id);
    const hours = hoursBy.get(c.id) ?? 0;
    const carRate = f?.hourly_rate_override == null ? rate : Number(f.hourly_rate_override);
    const labour = money(hours * carRate);
    const manual = money(costBy.get(c.id) ?? 0);
    const total = money(manual + labour);
    const purchase = f?.purchase_price == null ? null : Number(f.purchase_price);
    const sale = f?.sale_price == null ? null : Number(f.sale_price);
    return {
      viatura_id: c.id,
      viatura: `${c.make} ${c.model}${c.license_plate ? ` (${c.license_plate})` : ""}`,
      estado: STATUS_LABELS[c.status] ?? c.status,
      data_aquisicao: f?.acquired_on ?? null,
      dias_em_stock: daysInStock(f?.acquired_on ?? null, f?.sold_on ?? null),
      preco_compra: seePurchase ? purchase : null,
      gastos: manual,
      horas_oficina: money(hours),
      mao_de_obra: labour,
      custo_total: total,
      preco_anunciado: c.price,
      preco_venda: sale,
      vendida_em: f?.sold_on ?? null,
      margem_prevista: seeMargin ? margin(purchase, total, c.price) : null,
      margem_realizada: seeMargin ? margin(purchase, total, sale) : null,
    };
  });
}

async function carsFor(supabase: Db, opts: { id?: string; statuses?: string[]; notSold?: boolean } = {}) {
  const types = await getAllowedVehicleTypes();
  return (await allRows((a, b) => {
    let q = supabase.from("cars").select("id,make,model,license_plate,price,status,vehicle_type,created_at,sold_at").in("vehicle_type", types);
    if (opts.id) q = q.eq("id", opts.id);
    if (opts.statuses?.length) q = q.in("status", opts.statuses as CarRow["status"][]);
    if (opts.notSold) q = q.neq("status", "sold");
    return q.order("id").range(a, b);
  })) as CarLite[];
}

function has(me: { role: string; allowed_sections: string[] | null }, s: Section) {
  return canAccess(me.role, me.allowed_sections, s);
}

export function registerRelatorios(server: McpServer) {
  tool(server, {
    name: "resumo_diario",
    title: "Resumo do dia",
    description:
      "O ponto da situação de hoje: contactos novos e sem resposta, ações em atraso, visitas, reservas (e as que expiram), publicações de hoje e trabalho da oficina. Só mostra as áreas a que a conta tem acesso.",
    readOnly: true,
    input: {},
    run: async () => {
      const me = await getCurrentProfile();
      if (!me) fail("Sessão expirada. Volte a ligar o conector.");
      const supabase = await db();
      const types = await getAllowedVehicleTypes();
      const today = todayLisbon();
      const startOfDay = new Date(`${today}T00:00:00`).toISOString();
      const now = new Date().toISOString();
      const in48h = new Date(Date.now() + 48 * 3600_000).toISOString();
      const endOfDay = new Date(Date.now() + 24 * 3600_000).toISOString();
      const out: Record<string, unknown> = { data: today, utilizador: me.full_name };

      if (has(me, "leads")) {
        const leads = () => filterByVehicleType(supabase.from("leads").select("id", { count: "exact", head: true }), types);
        const [novos, semResposta, atraso, porAtribuir, visitas] = await Promise.all([
          leads().gte("created_at", startOfDay),
          leads().eq("status", "new").is("first_contacted_at", null),
          leads().in("status", ["new", "contacted", "proposal"]).lt("next_action_at", now),
          leads().is("assigned_to", null).in("status", ["new", "contacted", "proposal"]),
          filterByVehicleType(supabase.from("leads").select("id,name,phone,car_label,visit_at,visit_status"), types)
            .gte("visit_at", now)
            .lte("visit_at", endOfDay)
            .in("visit_status", ["requested", "confirmed"])
            .order("visit_at"),
        ]);
        const { data: reservas } = await supabase
          .from("reservations")
          .select("id,car_id,lead_id,expires_at,deposit_amount,deposit_received,cars(make,model)")
          .eq("status", "active")
          .order("expires_at");
        out.contactos = {
          novos_hoje: novos.count ?? 0,
          sem_resposta: semResposta.count ?? 0,
          acoes_em_atraso: atraso.count ?? 0,
          por_atribuir: porAtribuir.count ?? 0,
        };
        out.visitas_proximas_24h = visitas.data ?? [];
        out.reservas = {
          ativas: reservas?.length ?? 0,
          expiram_em_48h: (reservas ?? []).filter((r) => r.expires_at <= in48h),
          sinal_por_receber: (reservas ?? []).filter((r) => !r.deposit_received).length,
        };
      }

      if (has(me, "carros")) {
        const [publicadasHoje, estado] = await Promise.all([
          supabase.from("cars").select("id,make,model,price,published_at").in("vehicle_type", types).gte("published_at", startOfDay),
          supabase.from("cars").select("status").in("vehicle_type", types),
        ]);
        const counts: Record<string, number> = {};
        for (const c of estado.data ?? []) counts[STATUS_LABELS[c.status] ?? c.status] = (counts[STATUS_LABELS[c.status] ?? c.status] ?? 0) + 1;
        const erros = await supabase.from("channel_listings").select("id", { count: "exact", head: true }).or("status.eq.error,sync_state.eq.error");
        out.viaturas = { publicadas_hoje: publicadasHoje.data ?? [], por_estado: counts, anuncios_com_erro: erros.count ?? 0 };
      }

      if (has(me, "oficina")) {
        const [naOficina, abertos, hoje, tarefas] = await Promise.all([
          supabase.from("cars").select("id", { count: "exact", head: true }).in("vehicle_type", types).eq("status", "workshop"),
          supabase.from("vehicle_tasks").select("id,car_id,start_time,created_by").is("end_time", null),
          supabase.from("vehicle_tasks").select("hours").eq("work_date", today),
          supabase.from("preparation_tasks").select("id,title,status,due_on,car_id").neq("status", "done").lte("due_on", today),
        ]);
        out.oficina = {
          viaturas_na_oficina: naOficina.count ?? 0,
          turnos_em_aberto: abertos.data?.length ?? 0,
          horas_registadas_hoje: money((hoje.data ?? []).reduce((n, r) => n + Number(r.hours || 0), 0)),
          tarefas_em_atraso: tarefas.data ?? [],
        };
      }
      return out;
    },
  });

  tool(server, {
    name: "margem_por_viatura",
    title: "Margem por viatura",
    description:
      "Preço de compra, gastos, horas e custo da oficina, preço anunciado/de venda e margem (prevista e realizada) de cada viatura. Pode filtrar por viatura e estado; ordena por margem.",
    readOnly: true,
    input: {
      viatura: z.string().max(80).optional(),
      estado: z.array(z.enum(["workshop", "draft", "prepared", "published", "reserved", "sold"])).optional(),
      ordenar: z.enum(["margem_desc", "margem_asc", "custo_desc", "dias_desc"]).default("margem_desc"),
      ...pagination,
    },
    run: async (a) => {
      await needSection("financeiro", "Custos e margens");
      const supabase = await db();
      const one = a.viatura ? await findCar(a.viatura) : null;
      const cars = await carsFor(supabase, { id: one?.id, statuses: a.estado });
      const rows = await margins(supabase, cars);
      const key = (r: (typeof rows)[number]) => r.margem_realizada ?? r.margem_prevista;
      const sorters: Record<string, (x: (typeof rows)[number], y: (typeof rows)[number]) => number> = {
        margem_desc: (x, y) => (key(y) ?? -Infinity) - (key(x) ?? -Infinity),
        margem_asc: (x, y) => (key(x) ?? Infinity) - (key(y) ?? Infinity),
        custo_desc: (x, y) => y.custo_total - x.custo_total,
        dias_desc: (x, y) => (y.dias_em_stock ?? -1) - (x.dias_em_stock ?? -1),
      };
      rows.sort(sorters[a.ordenar]);
      return pageOf(rows, a);
    },
  });

  tool(server, {
    name: "viaturas_paradas",
    title: "Viaturas paradas em stock",
    description: "Viaturas por vender há mais de X dias (pela data de aquisição; sem ela, pela entrada no sistema), com preço, visualizações e contactos — para decidir baixar o preço ou promover.",
    readOnly: true,
    input: { dias: z.number().int().min(1).max(3650).default(60), ...pagination },
    run: async (a) => {
      const me = await needSection("carros", "Viaturas");
      const supabase = await db();
      const cars = await carsFor(supabase, { notSold: true });
      const finance = has(me, "financeiro");
      const acquired = new Map<string, string | null>();
      if (finance) {
        const fin = await allRows((x, y) => supabase.from("vehicle_financials").select("car_id,acquired_on").order("car_id").range(x, y));
        for (const f of fin) acquired.set(f.car_id, f.acquired_on);
      }
      const today = todayLisbon();
      const stale = cars
        .map((c) => {
          const from = acquired.get(c.id) ?? c.created_at.slice(0, 10);
          return { c, dias: daysBetween(from, today), base: acquired.get(c.id) ? "aquisição" : "entrada no sistema" };
        })
        .filter((x) => x.dias >= a.dias)
        .sort((x, y) => y.dias - x.dias);
      const result = pageOf(stale, a);
      const ids = result.resultados.map((x) => x.c.id);
      const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
      const [views, leads] = ids.length
        ? await Promise.all([
            supabase.from("car_views").select("car_id").in("car_id", ids).gte("created_at", since),
            has(me, "leads") ? supabase.from("leads").select("car_id").in("car_id", ids) : Promise.resolve({ data: null }),
          ])
        : [{ data: [] }, { data: [] }];
      const count = (rows: { car_id: string | null }[] | null, id: string) => (rows ?? []).filter((r) => r.car_id === id).length;
      return {
        ...result,
        resultados: result.resultados.map(({ c, dias, base }) => ({
          viatura_id: c.id,
          viatura: `${c.make} ${c.model}${c.license_plate ? ` (${c.license_plate})` : ""}`,
          estado: STATUS_LABELS[c.status] ?? c.status,
          preco: c.price,
          dias_em_stock: dias,
          contado_desde: base,
          visualizacoes_30_dias: count(views.data as never, c.id),
          contactos: leads.data ? count(leads.data as never, c.id) : "sem acesso",
        })),
      };
    },
  });

  tool(server, {
    name: "vendas_por_periodo",
    title: "Vendas por período",
    description: "Viaturas vendidas num período (por defeito, o ano corrente): número, faturação, margem e o detalhe por mês. Com acesso a Custos inclui preços e margens.",
    readOnly: true,
    input: { de: date("de").optional(), ate: date("ate").optional(), detalhe: z.boolean().default(true) },
    run: async (a) => {
      const me = await needSection("carros", "Viaturas");
      const supabase = await db();
      const de = a.de ?? `${new Date().getFullYear()}-01-01`;
      const ate = a.ate ?? todayLisbon();
      const sold = await carsFor(supabase, { statuses: ["sold"] });
      const finance = has(me, "financeiro");
      const rows = finance ? await margins(supabase, sold) : null;
      const list = sold
        .map((c, i) => {
          const m = rows?.[i];
          const when = m?.vendida_em ?? c.sold_at?.slice(0, 10) ?? null;
          return { c, m, when };
        })
        .filter((x) => x.when && x.when >= de && x.when <= ate);
      const byMonth: Record<string, { vendidas: number; faturacao: number | null; margem: number | null }> = {};
      let revenue = 0;
      let profit = 0;
      let withMargin = 0;
      for (const x of list) {
        const k = x.when!.slice(0, 7);
        const b = (byMonth[k] ??= { vendidas: 0, faturacao: finance ? 0 : null, margem: finance ? 0 : null });
        b.vendidas += 1;
        if (finance && x.m) {
          const sale = x.m.preco_venda ?? 0;
          revenue += sale;
          b.faturacao = money((b.faturacao ?? 0) + sale);
          if (x.m.margem_realizada != null) {
            profit += x.m.margem_realizada;
            withMargin += 1;
            b.margem = money((b.margem ?? 0) + x.m.margem_realizada);
          }
        }
      }
      return {
        periodo: { de, ate },
        vendidas: list.length,
        faturacao: finance ? money(revenue) : "sem acesso a Custos e margens",
        margem_total: finance ? money(profit) : undefined,
        margem_media: finance && withMargin ? money(profit / withMargin) : undefined,
        por_mes: byMonth,
        detalhe: a.detalhe
          ? list
              .sort((x, y) => (y.when ?? "").localeCompare(x.when ?? ""))
              .slice(0, 100)
              .map((x) => ({
                viatura_id: x.c.id,
                viatura: `${x.c.make} ${x.c.model}`,
                vendida_em: x.when,
                ...(finance && x.m ? { preco_venda: x.m.preco_venda, custo_total: x.m.custo_total, preco_compra: x.m.preco_compra, margem: x.m.margem_realizada } : {}),
              }))
          : undefined,
      };
    },
  });

  tool(server, {
    name: "estatisticas_painel",
    title: "Estatísticas do painel",
    description: "Os números do Dashboard: stock por estado, valor do inventário, vendas por mês, visualizações, contactos, taxa de contacto, mais vistas e por combustível/marca/preço.",
    readOnly: true,
    input: { tipo: z.enum(["carros", "motas"]).optional() },
    run: async ({ tipo }) => {
      await needSection("dashboard", "Dashboard");
      const s = await getDashboardStats(tipo ?? null);
      return { ...s, conversion: s.conversion.slice(0, 20) };
    },
  });
}
