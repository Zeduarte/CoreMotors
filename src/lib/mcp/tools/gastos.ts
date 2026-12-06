import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { addVehicleCost, deleteVehicleCost, saveFinancials, saveVehicleRate } from "@/lib/actions/operations";
import { requireSection } from "@/lib/guard";
import { revalidatePublic } from "@/lib/public-cache";
import { carTypesError } from "@/lib/vehicle-access";
import { COST_LABELS } from "@/lib/operations";
import { allRows } from "@/lib/pagination";
import {
  check,
  date,
  db,
  fail,
  fd,
  fromAction,
  getAllowedVehicleTypes,
  money,
  needSection,
  page,
  pagination,
  range,
  searchTerm,
  tool,
  uuid,
} from "@/lib/mcp/helpers";
import { findCar } from "@/lib/mcp/tools/viaturas";

export const COST_CATEGORIES = ["transport", "parts", "labour", "preparation", "other"] as const;

const costSelect = "id,car_id,category,description,amount,incurred_on,created_by,created_at,cars!inner(make,model,license_plate,vehicle_type)";

type CostWithCar = {
  id: string;
  car_id: string;
  category: string;
  description: string;
  amount: number;
  incurred_on: string;
  created_at: string;
  cars: { make: string; model: string; license_plate: string | null; vehicle_type: string };
};

function costOut(c: CostWithCar) {
  return {
    id: c.id,
    viatura_id: c.car_id,
    viatura: `${c.cars.make} ${c.cars.model}${c.cars.license_plate ? ` (${c.cars.license_plate})` : ""}`,
    categoria: c.category,
    categoria_label: COST_LABELS[c.category] ?? c.category,
    descricao: c.description,
    valor: Number(c.amount),
    data: c.incurred_on,
  };
}

export function registerGastos(server: McpServer) {
  tool(server, {
    name: "listar_gastos",
    title: "Listar gastos",
    description: "Gastos registados nas viaturas (transporte, peças, mão de obra, preparação, outros), com filtros por viatura, categoria, período e texto.",
    readOnly: true,
    input: {
      viatura: z.string().max(80).optional().describe("Id, slug ou matrícula"),
      categoria: z.enum(COST_CATEGORIES).optional(),
      de: date("de").optional(),
      ate: date("ate").optional(),
      pesquisa: z.string().max(100).optional().describe("Texto na descrição"),
      ...pagination,
    },
    run: async (a) => {
      await needSection("financeiro", "Custos e margens");
      const types = await getAllowedVehicleTypes();
      let q = (await db()).from("vehicle_costs").select(costSelect, { count: "exact" }).in("cars.vehicle_type", types);
      if (a.viatura) q = q.eq("car_id", (await findCar(a.viatura)).id);
      if (a.categoria) q = q.eq("category", a.categoria);
      if (a.de) q = q.gte("incurred_on", a.de);
      if (a.ate) q = q.lte("incurred_on", a.ate);
      const t = searchTerm(a.pesquisa);
      if (t) q = q.ilike("description", `%${t}%`);
      const [from, to] = range(a);
      const { data, count } = check(await q.order("incurred_on", { ascending: false }).order("id").range(from, to), "os gastos");
      return page(((data ?? []) as unknown as CostWithCar[]).map(costOut), count, a);
    },
  });

  tool(server, {
    name: "obter_gasto",
    title: "Obter gasto",
    description: "Um gasto, com a viatura.",
    readOnly: true,
    input: { id: uuid() },
    run: async ({ id }) => {
      await needSection("financeiro", "Custos e margens");
      const { data } = check(await (await db()).from("vehicle_costs").select(costSelect).eq("id", id).maybeSingle(), "o gasto");
      if (!data) fail("Gasto não encontrado.");
      return costOut(data as unknown as CostWithCar);
    },
  });

  tool(server, {
    name: "registar_gasto",
    title: "Registar gasto",
    description: "Regista um gasto numa viatura (entra no custo e na margem).",
    input: {
      viatura: z.string().min(2).max(80).describe("Id, slug ou matrícula"),
      categoria: z.enum(COST_CATEGORIES).describe("transport, parts, labour, preparation, other"),
      descricao: z.string().trim().min(1).max(500),
      valor: z.number().positive().max(9999999999),
      data: date().describe("Data do gasto (AAAA-MM-DD)"),
    },
    run: async (a) => {
      const car = await findCar(a.viatura);
      return fromAction(
        await addVehicleCost(fd({ car_id: car.id, category: a.categoria, description: a.descricao, amount: a.valor, incurred_on: a.data })),
        "Gasto registado.",
      );
    },
  });

  tool(server, {
    name: "editar_gasto",
    title: "Editar gasto",
    description: "Corrige um gasto (só os campos indicados). Também serve para o passar para outra viatura.",
    input: {
      id: uuid(),
      viatura: z.string().min(2).max(80).optional().describe("Nova viatura (id, slug ou matrícula)"),
      categoria: z.enum(COST_CATEGORIES).optional(),
      descricao: z.string().trim().min(1).max(500).optional(),
      valor: z.number().positive().max(9999999999).optional(),
      data: date().optional(),
    },
    run: async (a) => {
      const me = await requireSection("financeiro");
      const supabase = await db();
      const { data: cost } = await supabase.from("vehicle_costs").select("car_id").eq("id", a.id).maybeSingle();
      if (!cost) fail("Gasto não encontrado.");
      const carId = a.viatura ? (await findCar(a.viatura)).id : cost.car_id;
      const denied = await carTypesError(supabase, me, [...new Set([cost.car_id, carId])]);
      if (denied) fail(denied);
      const changes = {
        car_id: carId,
        ...(a.categoria ? { category: a.categoria } : {}),
        ...(a.descricao ? { description: a.descricao } : {}),
        ...(a.valor ? { amount: a.valor } : {}),
        ...(a.data ? { incurred_on: a.data } : {}),
      };
      const { error } = await supabase.from("vehicle_costs").update(changes).eq("id", a.id).select("id").single();
      if (error) fail(`Não foi possível guardar: ${error.message}`);
      revalidatePublic("/admin", "layout");
      return { ok: true, mensagem: "Gasto atualizado." };
    },
  });

  tool(server, {
    name: "apagar_gasto",
    title: "Apagar gasto",
    description: "Apaga um gasto. Irreversível.",
    destructive: true,
    input: { id: uuid() },
    run: async ({ id }) => fromAction(await deleteVehicleCost(fd({ id })), "Gasto apagado."),
  });

  tool(server, {
    name: "resumo_gastos",
    title: "Resumo de gastos",
    description: "Totais de gastos por categoria, por viatura e por mês num período (por defeito, o ano corrente).",
    readOnly: true,
    input: {
      de: date("de").optional(),
      ate: date("ate").optional(),
      viatura: z.string().max(80).optional(),
      top_viaturas: z.number().int().min(1).max(50).default(10),
    },
    run: async (a) => {
      await needSection("financeiro", "Custos e margens");
      const supabase = await db();
      const types = await getAllowedVehicleTypes();
      const de = a.de ?? `${new Date().getFullYear()}-01-01`;
      const ate = a.ate ?? new Date().toISOString().slice(0, 10);
      const carId = a.viatura ? (await findCar(a.viatura)).id : null;
      const rows = (await allRows((f, t) => {
        let q = supabase.from("vehicle_costs").select(costSelect).in("cars.vehicle_type", types).gte("incurred_on", de).lte("incurred_on", ate);
        if (carId) q = q.eq("car_id", carId);
        return q.order("id").range(f, t);
      })) as unknown as CostWithCar[];
      const byCat: Record<string, number> = {};
      const byMonth: Record<string, number> = {};
      const byCar = new Map<string, { viatura: string; total: number }>();
      let total = 0;
      for (const r of rows) {
        const v = Number(r.amount);
        total += v;
        const cat = COST_LABELS[r.category] ?? r.category;
        byCat[cat] = money((byCat[cat] ?? 0) + v);
        const m = r.incurred_on.slice(0, 7);
        byMonth[m] = money((byMonth[m] ?? 0) + v);
        const c = byCar.get(r.car_id) ?? { viatura: costOut(r).viatura, total: 0 };
        c.total = money(c.total + v);
        byCar.set(r.car_id, c);
      }
      return {
        periodo: { de, ate },
        total: money(total),
        registos: rows.length,
        por_categoria: byCat,
        por_mes: byMonth,
        por_viatura: [...byCar.entries()].map(([id, c]) => ({ viatura_id: id, ...c })).sort((x, y) => y.total - x.total).slice(0, a.top_viaturas),
        nota: "Inclui só gastos registados. A mão de obra da oficina (horas × valor/hora) entra na margem: ver margem_por_viatura.",
      };
    },
  });

  tool(server, {
    name: "definir_compra_viatura",
    title: "Definir compra da viatura",
    description: "Guarda a data e o preço de aquisição da viatura (para a margem e os dias em stock).",
    idempotent: true,
    input: {
      viatura: z.string().min(2).max(80),
      data_aquisicao: date("data_aquisicao").optional(),
      preco_compra: z.number().min(0).max(9999999999).optional(),
    },
    run: async (a) => {
      const car = await findCar(a.viatura);
      const supabase = await db();
      const { data: cur } = await supabase.from("vehicle_financials").select("acquired_on,purchase_price").eq("car_id", car.id).maybeSingle();
      return fromAction(
        await saveFinancials(
          fd({
            car_id: car.id,
            acquired_on: a.data_aquisicao ?? cur?.acquired_on ?? "",
            purchase_price: a.preco_compra ?? cur?.purchase_price ?? "",
          }),
        ),
        "Dados de compra guardados.",
      );
    },
  });

  tool(server, {
    name: "definir_valor_hora_viatura",
    title: "Valor/hora da oficina para a viatura",
    description: "Valor por hora da mão de obra só para esta viatura. Sem valor, volta ao valor por defeito.",
    idempotent: true,
    input: { viatura: z.string().min(2).max(80), valor_hora: z.number().min(0).max(1000).nullable() },
    run: async ({ viatura, valor_hora }) => {
      const car = await findCar(viatura);
      return fromAction(
        await saveVehicleRate(fd({ car_id: car.id, override: valor_hora === null ? "" : "on", hourly_rate_override: valor_hora ?? "" })),
        valor_hora === null ? "A viatura volta ao valor/hora por defeito." : "Valor/hora guardado.",
      );
    },
  });
}
