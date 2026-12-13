import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  addWorkshopCost,
  createWorkshopVehicle,
  createWorklog,
  deleteWorklog,
  deleteWorkshopCost,
  markVehiclePrepared,
} from "@/lib/actions/workshop";
import { finishWorklog, savePreparationTask } from "@/lib/actions/operations";
import { createTimeEntry, deleteTimeEntry } from "@/lib/actions/hours";
import { requireSection } from "@/lib/guard";
import { revalidatePublic } from "@/lib/public-cache";
import { revalidatePath } from "next/cache";
import { canManageHoursOf, getWorkshopVehicles } from "@/lib/workshop";
import { carTypesError } from "@/lib/vehicle-access";
import { TASK_LABELS, worklogHours } from "@/lib/operations";
import { allRows } from "@/lib/pagination";
import { canAccess } from "@/lib/permissions";
import {
  check,
  date,
  db,
  fail,
  fd,
  fromAction,
  getAllowedVehicleTypes,
  getCurrentProfile,
  hhmm,
  money,
  needSection,
  page,
  pageOf,
  pagination,
  range,
  todayLisbon,
  tool,
  uuid,
} from "@/lib/mcp/helpers";
import { findCar } from "@/lib/mcp/tools/viaturas";

type TaskRow = {
  id: string;
  car_id: string;
  work_date: string;
  start_time: string;
  end_time: string | null;
  description: string | null;
  hours: number;
  created_by: string | null;
  cars: { make: string; model: string; license_plate: string | null; vehicle_type: string };
};

const hm = (t: string | null) => (t ? t.slice(0, 5) : null);

export function registerOficina(server: McpServer) {
  tool(server, {
    name: "listar_viaturas_oficina",
    title: "Listar viaturas na oficina",
    description: "Viaturas que estão na oficina, com o motivo (sale = venda no stand, warranty = garantia, external = reparação externa) e as horas já registadas.",
    readOnly: true,
    input: { ...pagination },
    run: async (a) => {
      await needSection("oficina", "Oficina");
      const list = await getWorkshopVehicles();
      return pageOf(
        list.map((v) => ({ id: v.id, viatura: `${v.make} ${v.model}`, matricula: v.plate, tipo: v.vehicleType, estado: v.status, motivo: v.purpose, horas: v.totalHours, registos: v.logCount })),
        a,
      );
    },
  });

  tool(server, {
    name: "criar_viatura_oficina",
    title: "Dar entrada de viatura na oficina",
    description:
      "Cria uma viatura mínima na oficina (nome + matrícula), com o motivo: sale (venda no stand, sai quando é dada como preparada), warranty (garantia) ou external (reparação externa; só existe na oficina).",
    input: {
      nome: z.string().trim().min(1).max(120).describe("Ex.: BMW 320d"),
      matricula: z.string().trim().min(2).max(20),
      tipo: z.enum(["car", "motorcycle"]).optional(),
      motivo: z.enum(["sale", "warranty", "external"]).optional().describe("Por defeito, sale"),
    },
    run: async ({ nome, matricula, tipo, motivo }) =>
      fromAction(
        await createWorkshopVehicle(fd({ name: nome, plate: matricula, vehicle_type: tipo, purpose: motivo })),
        "Viatura criada na oficina.",
      ),
  });

  tool(server, {
    name: "marcar_viatura_preparada",
    title: "Dar viatura como preparada",
    description: "A viatura sai da oficina e passa para Viaturas (para completar a ficha e publicar).",
    input: { viatura: z.string().min(2).max(80).describe("Id ou matrícula") },
    run: async ({ viatura }) => {
      const car = await findCar(viatura);
      return fromAction(await markVehiclePrepared(car.id), "Viatura preparada.");
    },
  });

  tool(server, {
    name: "listar_horas_oficina",
    title: "Listar horas da oficina",
    description: "Registos de horas de trabalho nas viaturas, com filtros por viatura, pessoa, período e turnos em aberto.",
    readOnly: true,
    input: {
      viatura: z.string().max(80).optional(),
      pessoa: z.string().max(40).optional().describe("Id de quem registou, ou «eu»"),
      de: date("de").optional(),
      ate: date("ate").optional(),
      em_aberto: z.boolean().optional().describe("Só turnos sem hora de fim"),
      ...pagination,
    },
    run: async (a) => {
      const me = await needSection("oficina", "Oficina");
      const types = await getAllowedVehicleTypes();
      let q = (await db())
        .from("vehicle_tasks")
        .select("id,car_id,work_date,start_time,end_time,description,hours,created_by,cars!inner(make,model,license_plate,vehicle_type)", { count: "exact" })
        .in("cars.vehicle_type", types);
      if (a.viatura) q = q.eq("car_id", (await findCar(a.viatura)).id);
      if (a.pessoa) q = q.eq("created_by", a.pessoa === "eu" ? me.id : uuid().parse(a.pessoa));
      if (a.de) q = q.gte("work_date", a.de);
      if (a.ate) q = q.lte("work_date", a.ate);
      if (a.em_aberto) q = q.is("end_time", null);
      const [from, to] = range(a);
      const { data, count } = check(await q.order("work_date", { ascending: false }).order("start_time", { ascending: false }).range(from, to), "as horas");
      return page(
        ((data ?? []) as unknown as TaskRow[]).map((t) => ({
          id: t.id,
          viatura_id: t.car_id,
          viatura: `${t.cars.make} ${t.cars.model}${t.cars.license_plate ? ` (${t.cars.license_plate})` : ""}`,
          data: t.work_date,
          inicio: hm(t.start_time),
          fim: hm(t.end_time),
          horas: Number(t.hours),
          descricao: t.description,
          registado_por: t.created_by,
        })),
        count,
        a,
      );
    },
  });

  tool(server, {
    name: "registar_horas_oficina",
    title: "Registar horas na oficina",
    description: "Regista horas de trabalho numa viatura, em nome próprio. Sem hora de fim fica um turno em aberto (termine com terminar_horas_oficina).",
    input: {
      viatura: z.string().min(2).max(80),
      data: date().default(todayLisbon()),
      inicio: hhmm("inicio"),
      fim: hhmm("fim").optional(),
      passou_meia_noite: z.boolean().default(false),
      descricao: z.string().max(2000).optional(),
    },
    run: async (a) => {
      const car = await findCar(a.viatura);
      return fromAction(
        await createWorklog(fd({ car_id: car.id, work_date: a.data, start_time: a.inicio, end_time: a.fim ?? "", description: a.descricao ?? "", overnight: a.passou_meia_noite })),
        "Horas registadas.",
      );
    },
  });

  tool(server, {
    name: "terminar_horas_oficina",
    title: "Terminar turno em aberto",
    description: "Fecha um registo de horas que ficou sem hora de fim.",
    input: { id: uuid(), fim: hhmm("fim"), passou_meia_noite: z.boolean().default(false) },
    run: async ({ id, fim, passou_meia_noite }) => fromAction(await finishWorklog(fd({ id, end_time: fim, overnight: passou_meia_noite })), "Turno terminado."),
  });

  tool(server, {
    name: "editar_horas_oficina",
    title: "Editar horas da oficina",
    description: "Corrige um registo de horas (os próprios, ou de quem está abaixo na hierarquia). As horas são recalculadas.",
    input: {
      id: uuid(),
      data: date().optional(),
      inicio: hhmm("inicio").optional(),
      fim: hhmm("fim").nullable().optional().describe("null para deixar em aberto"),
      passou_meia_noite: z.boolean().default(false),
      descricao: z.string().max(2000).optional(),
    },
    run: async (a) => {
      const me = await requireSection("oficina");
      const supabase = await db();
      const { data: cur } = await supabase.from("vehicle_tasks").select("car_id,created_by,work_date,start_time,end_time,description").eq("id", a.id).maybeSingle();
      if (!cur) fail("Registo não encontrado.");
      const denied = await carTypesError(supabase, me, [cur.car_id]);
      if (denied) fail(denied);
      if (!(await canManageHoursOf(supabase, me, cur.created_by))) fail("Só pode corrigir as horas que registou (ou de quem está abaixo de si).");
      const start = a.inicio ?? hm(cur.start_time)!;
      const end = a.fim === undefined ? hm(cur.end_time) ?? "" : a.fim ?? "";
      const dur = worklogHours(start, end, a.passou_meia_noite);
      if ("error" in dur) fail(dur.error);
      const { error } = await supabase
        .from("vehicle_tasks")
        .update({
          work_date: a.data ?? cur.work_date,
          start_time: start,
          end_time: end || null,
          hours: dur.hours,
          description: a.descricao ?? cur.description,
        })
        .eq("id", a.id)
        .select("id")
        .single();
      if (error) fail(`Não foi possível guardar: ${error.message}`);
      revalidatePublic(`/admin/oficina/${cur.car_id}`);
      revalidatePublic("/admin/oficina");
      return { ok: true, mensagem: "Registo corrigido.", horas: dur.hours };
    },
  });

  tool(server, {
    name: "apagar_horas_oficina",
    title: "Apagar horas da oficina",
    description: "Apaga um registo de horas (os próprios, ou de quem está abaixo). Irreversível.",
    destructive: true,
    input: { id: uuid() },
    run: async ({ id }) => fromAction(await deleteWorklog(id), "Registo apagado."),
  });

  tool(server, {
    name: "registar_material_oficina",
    title: "Registar material da oficina",
    description: "Lança peças ou material gasto numa viatura (vai para Custos e margens).",
    input: {
      viatura: z.string().min(2).max(80),
      descricao: z.string().trim().min(1).max(500),
      valor: z.number().positive().max(9999999),
      data: date().default(todayLisbon()),
      categoria: z.enum(["parts", "other"]).default("parts"),
    },
    run: async (a) => {
      const car = await findCar(a.viatura);
      return fromAction(
        await addWorkshopCost(fd({ car_id: car.id, category: a.categoria, description: a.descricao, amount: a.valor, incurred_on: a.data })),
        "Material registado.",
      );
    },
  });

  tool(server, {
    name: "apagar_material_oficina",
    title: "Apagar material da oficina",
    description: "Apaga um custo lançado pela oficina (só os próprios). Irreversível.",
    destructive: true,
    input: { id: uuid() },
    run: async ({ id }) => fromAction(await deleteWorkshopCost(id), "Material apagado."),
  });

  tool(server, {
    name: "resumo_oficina",
    title: "Resumo da oficina",
    description: "Horas e custo de mão de obra por viatura e por pessoa num período (por defeito, o mês corrente). O custo usa o valor/hora (com acesso a Custos).",
    readOnly: true,
    input: { de: date("de").optional(), ate: date("ate").optional(), viatura: z.string().max(80).optional() },
    run: async (a) => {
      const me = await needSection("oficina", "Oficina");
      const supabase = await db();
      const types = await getAllowedVehicleTypes();
      const today = todayLisbon();
      const de = a.de ?? `${today.slice(0, 7)}-01`;
      const ate = a.ate ?? today;
      const carId = a.viatura ? (await findCar(a.viatura)).id : null;
      const rows = (await allRows((f, t) => {
        let q = supabase
          .from("vehicle_tasks")
          .select("car_id,hours,created_by,end_time,cars!inner(make,model,license_plate,vehicle_type)")
          .in("cars.vehicle_type", types)
          .gte("work_date", de)
          .lte("work_date", ate);
        if (carId) q = q.eq("car_id", carId);
        return q.order("id").range(f, t);
      })) as unknown as TaskRow[];
      const finance = canAccess(me.role, me.allowed_sections, "financeiro");
      let rate = 0;
      const overrides = new Map<string, number>();
      if (finance) {
        const { data: s } = await supabase.from("site_settings").select("workshop_hourly_rate").eq("id", 1).maybeSingle();
        rate = Number(s?.workshop_hourly_rate ?? 0) || 0;
        const ids = [...new Set(rows.map((r) => r.car_id))];
        if (ids.length) {
          const { data: fin } = await supabase.from("vehicle_financials").select("car_id,hourly_rate_override").in("car_id", ids);
          for (const f of fin ?? []) if (f.hourly_rate_override != null) overrides.set(f.car_id, Number(f.hourly_rate_override));
        }
      }
      const staff = new Map(((await supabase.rpc("staff_directory")).data ?? []).map((p: { id: string; full_name: string }) => [p.id, p.full_name]));
      const byCar = new Map<string, { viatura: string; horas: number; custo: number | null; registos: number }>();
      const byPerson = new Map<string, number>();
      let hours = 0;
      let open = 0;
      for (const r of rows) {
        const h = Number(r.hours || 0);
        hours += h;
        if (!r.end_time) open += 1;
        const c = byCar.get(r.car_id) ?? { viatura: `${r.cars.make} ${r.cars.model}${r.cars.license_plate ? ` (${r.cars.license_plate})` : ""}`, horas: 0, custo: finance ? 0 : null, registos: 0 };
        c.horas = money(c.horas + h);
        c.registos += 1;
        if (finance) c.custo = money((c.custo ?? 0) + h * (overrides.get(r.car_id) ?? rate));
        byCar.set(r.car_id, c);
        const who = r.created_by ? (staff.get(r.created_by) ?? r.created_by) : "—";
        byPerson.set(who, money((byPerson.get(who) ?? 0) + h));
      }
      return {
        periodo: { de, ate },
        horas_total: money(hours),
        custo_mao_de_obra: finance ? money([...byCar.values()].reduce((n, c) => n + (c.custo ?? 0), 0)) : "sem acesso a Custos e margens",
        valor_hora_defeito: finance ? rate : undefined,
        turnos_em_aberto: open,
        por_viatura: [...byCar.entries()].map(([id, c]) => ({ viatura_id: id, ...c })).sort((x, y) => y.horas - x.horas),
        por_pessoa: Object.fromEntries(byPerson),
      };
    },
  });

  // ---- Tarefas de preparação ------------------------------------------------------

  tool(server, {
    name: "listar_tarefas_preparacao",
    title: "Listar tarefas de preparação",
    description: "Tarefas de preparação/entrega das viaturas (pendente, em execução, a aguardar peças, concluído).",
    readOnly: true,
    input: {
      viatura: z.string().max(80).optional(),
      estado: z.array(z.enum(["pending", "in_progress", "waiting_parts", "done"])).optional(),
      ...pagination,
    },
    run: async (a) => {
      const me = await getCurrentProfile();
      if (!me || (!canAccess(me.role, me.allowed_sections, "oficina") && !canAccess(me.role, me.allowed_sections, "carros"))) fail("Sem acesso à Oficina nem a Viaturas.");
      const types = await getAllowedVehicleTypes();
      let q = (await db()).from("preparation_tasks").select("*, cars!inner(make,model,license_plate,vehicle_type)", { count: "exact" }).in("cars.vehicle_type", types);
      if (a.viatura) q = q.eq("car_id", (await findCar(a.viatura)).id);
      if (a.estado?.length) q = q.in("status", a.estado);
      const [from, to] = range(a);
      const { data, count } = check(await q.order("due_on", { ascending: true, nullsFirst: false }).order("id").range(from, to), "as tarefas");
      return page((data ?? []).map((t) => ({ ...t, estado_label: TASK_LABELS[t.status] ?? t.status })), count, a);
    },
  });

  tool(server, {
    name: "guardar_tarefa_preparacao",
    title: "Criar/editar tarefa de preparação",
    description: "Cria (sem id) ou atualiza (com id) uma tarefa de preparação ou entrega de uma viatura.",
    input: {
      id: uuid().optional(),
      viatura: z.string().min(2).max(80),
      titulo: z.string().trim().min(1).max(200),
      fase: z.enum(["preparation", "delivery"]).default("preparation"),
      estado: z.enum(["pending", "in_progress", "waiting_parts", "done"]).default("pending"),
      responsavel: uuid("responsavel").optional(),
      pecas: z.string().max(1000).optional(),
      prazo: date("prazo").optional(),
    },
    run: async (a) => {
      const car = await findCar(a.viatura);
      return fromAction(
        await savePreparationTask(
          fd({ id: a.id ?? "", car_id: car.id, title: a.titulo, stage: a.fase, status: a.estado, assigned_to: a.responsavel ?? "", parts: a.pecas ?? "", due_on: a.prazo ?? "" }),
        ),
        a.id ? "Tarefa atualizada." : "Tarefa criada.",
      );
    },
  });
}

// ---- Horas da equipa (tarefas fora das viaturas) --------------------------------------

export function registerHoras(server: McpServer) {
  tool(server, {
    name: "listar_horas",
    title: "Listar horas da equipa",
    description: "Horas registadas em tarefas que não são numa viatura. Cada pessoa vê as suas; o administrador vê as de todos. Inclui o total do período.",
    readOnly: true,
    input: {
      de: date("de").optional(),
      ate: date("ate").optional(),
      pessoa: z.string().max(40).optional().describe("Id da pessoa (administrador) ou «eu»"),
      ...pagination,
    },
    run: async (a) => {
      const me = await needSection("horas", "Horas");
      const supabase = await db();
      const today = todayLisbon();
      const de = a.de ?? `${today.slice(0, 7)}-01`;
      const ate = a.ate ?? today;
      let q = supabase.from("time_entries").select("*", { count: "exact" }).gte("work_date", de).lte("work_date", ate);
      if (a.pessoa) q = q.eq("profile_id", a.pessoa === "eu" ? me.id : uuid().parse(a.pessoa));
      const [from, to] = range(a);
      const { data, count } = check(await q.order("work_date", { ascending: false }).order("start_time", { ascending: false }).range(from, to), "as horas");
      let totalQ = supabase.from("time_entries").select("hours").gte("work_date", de).lte("work_date", ate);
      if (a.pessoa) totalQ = totalQ.eq("profile_id", a.pessoa === "eu" ? me.id : a.pessoa);
      const all = await allRows((f, t) => totalQ.order("id").range(f, t));
      return {
        periodo: { de, ate },
        horas_total: money(all.reduce((n, r) => n + Number(r.hours || 0), 0)),
        ...page(
          (data ?? []).map((t) => ({ id: t.id, pessoa_id: t.profile_id, data: t.work_date, inicio: hm(t.start_time), fim: hm(t.end_time), horas: Number(t.hours), descricao: t.description })),
          count,
          a,
        ),
      };
    },
  });

  tool(server, {
    name: "registar_horas",
    title: "Registar horas",
    description: "Regista horas de uma tarefa que não é numa viatura, em nome próprio.",
    input: {
      data: date().default(todayLisbon()),
      inicio: hhmm("inicio"),
      fim: hhmm("fim").optional(),
      passou_meia_noite: z.boolean().default(false),
      descricao: z.string().trim().min(1).max(500).describe("Que tarefa fez"),
    },
    run: async (a) =>
      fromAction(
        await createTimeEntry(fd({ work_date: a.data, start_time: a.inicio, end_time: a.fim ?? "", description: a.descricao, overnight: a.passou_meia_noite })),
        "Horas registadas.",
      ),
  });

  tool(server, {
    name: "editar_horas",
    title: "Editar horas",
    description: "Corrige um registo de horas (os próprios; o administrador, qualquer um). As horas são recalculadas.",
    input: {
      id: uuid(),
      data: date().optional(),
      inicio: hhmm("inicio").optional(),
      fim: hhmm("fim").nullable().optional(),
      passou_meia_noite: z.boolean().default(false),
      descricao: z.string().trim().min(1).max(500).optional(),
    },
    run: async (a) => {
      await requireSection("horas");
      const supabase = await db();
      const { data: cur } = await supabase.from("time_entries").select("*").eq("id", a.id).maybeSingle();
      if (!cur) fail("Registo não encontrado.");
      const start = a.inicio ?? hm(cur.start_time)!;
      const end = a.fim === undefined ? hm(cur.end_time) ?? "" : a.fim ?? "";
      const dur = worklogHours(start, end, a.passou_meia_noite);
      if ("error" in dur) fail(dur.error);
      const { error } = await supabase
        .from("time_entries")
        .update({ work_date: a.data ?? cur.work_date, start_time: start, end_time: end || null, description: a.descricao ?? cur.description })
        .eq("id", a.id)
        .select("id")
        .single();
      if (error) fail("Não foi possível guardar (só pode corrigir as suas horas).");
      revalidatePath("/admin/horas");
      return { ok: true, mensagem: "Registo corrigido.", horas: dur.hours };
    },
  });

  tool(server, {
    name: "apagar_horas",
    title: "Apagar horas",
    description: "Apaga um registo de horas (os próprios; o administrador, qualquer um). Irreversível.",
    destructive: true,
    input: { id: uuid() },
    run: async ({ id }) => fromAction(await deleteTimeEntry(id), "Registo apagado."),
  });
}
