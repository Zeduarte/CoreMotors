import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  bulkSetStatus,
  createCar,
  deleteCar,
  duplicateCar,
  markCarSold,
  setCarStatus,
  toggleFeatured,
  updateCar,
} from "@/lib/actions/cars";
import { returnVehicleToWorkshop } from "@/lib/actions/workshop";
import { BODY_TYPES, CAR_STATUSES, CHANNEL_IDS, FUEL_TYPES, LISTING_STATUSES, TRANSMISSIONS } from "@/lib/schemas";
import { publicMediaUrl } from "@/lib/storage";
import { canAccess, hasPerk } from "@/lib/permissions";
import {
  check,
  date,
  db,
  fail,
  fromAction,
  getAllowedVehicleTypes,
  getCurrentProfile,
  needSection,
  page,
  pagination,
  range,
  searchTerm,
  todayLisbon,
  daysBetween,
  tool,
  uuid,
} from "@/lib/mcp/helpers";
import type { CarRow } from "@/lib/supabase/database.types";

export const STATUS_LABELS: Record<string, string> = {
  workshop: "Na oficina",
  draft: "Rascunho",
  prepared: "Preparada",
  published: "Publicada",
  reserved: "Reservada",
  sold: "Vendida",
};

/** Campos da ficha (os do formulário do backoffice). */
const carFields = {
  vehicle_type: z.enum(["car", "motorcycle"]).describe("car = carro, motorcycle = mota"),
  make: z.string().min(1).max(60).describe("Marca"),
  model: z.string().min(1).max(80).describe("Modelo"),
  variant: z.string().max(80).describe("Versão"),
  year: z.number().int().min(1950).max(2100).describe("Ano"),
  registration_month: z.number().int().min(1).max(12).nullable().describe("Mês da matrícula"),
  license_plate: z.string().max(20).describe("Matrícula"),
  mileage: z.number().int().min(0).describe("Quilómetros"),
  fuel: z.enum(FUEL_TYPES).describe("Combustível"),
  transmission: z.enum(TRANSMISSIONS).describe("Caixa"),
  body: z.enum(BODY_TYPES).describe("Segmento (carroçaria). As motas têm segmentos próprios."),
  power: z.number().int().min(0).describe("Potência (cv)"),
  displacement: z.number().int().min(0).describe("Cilindrada (cm³)"),
  color: z.string().max(60).describe("Cor"),
  doors: z.number().int().min(0).max(9).describe("Portas"),
  seats: z.number().int().min(1).max(9).describe("Lugares"),
  price: z.number().int().min(0).max(99999999).nullable().describe("Preço (€)"),
  price_on_request: z.boolean().describe("Preço sob consulta"),
  previous_price: z.number().int().min(0).nullable().describe("Preço anterior (€), para mostrar a descida"),
  status: z.enum(LISTING_STATUSES as unknown as [string, ...string[]]).describe("Estado (vendida pede preço e data: use mudar_estado_viatura)"),
  featured: z.boolean().describe("Destaque na página inicial"),
  tagline: z.string().max(160).describe("Frase curta do anúncio"),
  description: z.string().max(5000).describe("Descrição do anúncio"),
  extras: z.array(z.string().min(1)).max(200).describe("Equipamento/extras"),
  location: z.string().max(120).describe("Localização"),
  point_of_sale_id: z.string().max(80).nullable().describe("Ponto de venda (id das Definições)"),
  national: z.boolean().describe("Nacional (false = importada)"),
  owners: z.number().int().min(1).max(20).nullable().describe("Número de donos"),
  first_owner: z.boolean().describe("Primeiro dono"),
  service_book: z.boolean().describe("Livro de revisões"),
  warranty_months: z.number().int().min(0).max(120).nullable().describe("Garantia (meses)"),
  last_inspection: z.string().max(10).describe("Última inspeção (AAAA-MM-DD)"),
  next_inspection: z.string().max(10).describe("Próxima inspeção (AAAA-MM-DD; privado)"),
  iuc_due: z.string().max(10).describe("Data limite do IUC (AAAA-MM-DD; privado)"),
  channels: z.array(z.enum(CHANNEL_IDS as unknown as [string, ...string[]])).describe("Portais onde anunciar (ex.: olx)"),
  badges: z.array(z.string().max(40)).max(10).describe("Etiquetas (ids de Definições → Etiquetas)"),
  olx_attributes: z.record(z.union([z.string(), z.array(z.string())])).describe("Campos específicos do OLX"),
};
type CarFields = { [K in keyof typeof carFields]?: z.infer<(typeof carFields)[K]> };
const FORM_KEYS = Object.keys(carFields) as (keyof typeof carFields)[];

/** A ficha atual no formato do formulário (para editar só alguns campos). */
export function rowToForm(row: CarRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of FORM_KEYS) {
    const v = (row as unknown as Record<string, unknown>)[k];
    out[k] = v === null || v === undefined ? (["variant", "license_plate", "color", "tagline", "description", "location", "last_inspection", "next_inspection", "iuc_due"].includes(k) ? "" : v ?? undefined) : v;
  }
  return out;
}

function carSummary(c: CarRow & { car_media?: { storage_path: string; is_cover: boolean; position: number }[] }) {
  const media = c.car_media ?? [];
  const cover = [...media].sort((a, b) => Number(b.is_cover) - Number(a.is_cover) || a.position - b.position)[0];
  return {
    id: c.id,
    slug: c.slug,
    viatura: `${c.make} ${c.model}${c.variant ? ` ${c.variant}` : ""}`.trim(),
    tipo: c.vehicle_type === "motorcycle" ? "mota" : "carro",
    ano: c.year,
    matricula: c.license_plate,
    km: c.mileage,
    combustivel: c.fuel,
    caixa: c.transmission,
    preco: c.price_on_request ? "sob consulta" : c.price,
    estado: c.status,
    estado_label: STATUS_LABELS[c.status] ?? c.status,
    destaque: c.featured,
    dias_no_sistema: daysBetween(c.created_at.slice(0, 10), todayLisbon()),
    fotos: media.length,
    capa: cover ? publicMediaUrl(cover.storage_path) : null,
    atualizada_em: c.updated_at,
  };
}

/** Encontra uma viatura por id, slug ou matrícula. */
export async function findCar(ref: string): Promise<CarRow> {
  const supabase = await db();
  const types = await getAllowedVehicleTypes();
  const clean = ref.trim();
  let q = supabase.from("cars").select("*").in("vehicle_type", types).limit(2);
  if (/^[0-9a-f-]{36}$/i.test(clean)) q = q.eq("id", clean);
  else if (/^[a-z0-9-]+$/.test(clean) && clean.includes("-") && clean.length > 8) q = q.eq("slug", clean);
  else q = q.ilike("license_plate", searchTerm(clean).replace(/[\s-]/g, "%"));
  const { data, error } = await q;
  if (error) fail(`Não foi possível ler a viatura: ${error.message}`);
  if (!data?.length) fail(`Viatura «${ref}» não encontrada.`);
  if (data.length > 1) fail(`Há mais de uma viatura para «${ref}». Use o id.`);
  return data[0] as CarRow;
}

export function registerViaturas(server: McpServer) {
  tool(server, {
    name: "listar_viaturas",
    title: "Listar viaturas",
    description:
      "Lista as viaturas do stand com filtros (estado, tipo, marca, modelo, ano, preço, km, combustível, dias em stock) e paginação. As que estão na oficina só aparecem com incluir_oficina.",
    readOnly: true,
    input: {
      estado: z.array(z.enum(CAR_STATUSES)).optional().describe("Estados: workshop, draft, prepared, published, reserved, sold"),
      tipo: z.enum(["car", "motorcycle"]).optional().describe("car ou motorcycle"),
      marca: z.string().max(60).optional(),
      modelo: z.string().max(80).optional(),
      pesquisa: z.string().max(100).optional().describe("Texto em marca, modelo, versão ou matrícula"),
      ano_min: z.number().int().optional(),
      ano_max: z.number().int().optional(),
      preco_min: z.number().optional(),
      preco_max: z.number().optional(),
      km_min: z.number().int().optional(),
      km_max: z.number().int().optional(),
      combustivel: z.enum(FUEL_TYPES).optional(),
      caixa: z.enum(TRANSMISSIONS).optional(),
      destaque: z.boolean().optional(),
      dias_em_stock_min: z.number().int().min(0).optional().describe("Só as que entraram no sistema há pelo menos N dias"),
      incluir_oficina: z.boolean().default(false),
      ordenar: z.enum(["recentes", "antigas", "preco_asc", "preco_desc", "km_asc", "ano_desc"]).default("recentes"),
      ...pagination,
    },
    run: async (a) => {
      await needSection("carros", "Viaturas");
      const supabase = await db();
      const allowed = await getAllowedVehicleTypes();
      const types = a.tipo ? allowed.filter((t) => t === a.tipo) : allowed;
      if (!types.length) fail("A sua conta não tem acesso a esse tipo de viatura.");
      let q = supabase
        .from("cars")
        .select("*, car_media(storage_path,is_cover,position)", { count: "exact" })
        .in("vehicle_type", types);
      if (a.estado?.length) q = q.in("status", a.estado);
      else if (!a.incluir_oficina) q = q.neq("status", "workshop");
      if (a.marca) q = q.ilike("make", `%${searchTerm(a.marca)}%`);
      if (a.modelo) q = q.ilike("model", `%${searchTerm(a.modelo)}%`);
      if (a.pesquisa) {
        const t = searchTerm(a.pesquisa);
        if (t) q = q.or(["make", "model", "variant", "license_plate"].map((c) => `${c}.ilike.%${t}%`).join(","));
      }
      if (a.ano_min != null) q = q.gte("year", a.ano_min);
      if (a.ano_max != null) q = q.lte("year", a.ano_max);
      if (a.preco_min != null) q = q.gte("price", a.preco_min);
      if (a.preco_max != null) q = q.lte("price", a.preco_max);
      if (a.km_min != null) q = q.gte("mileage", a.km_min);
      if (a.km_max != null) q = q.lte("mileage", a.km_max);
      if (a.combustivel) q = q.eq("fuel", a.combustivel);
      if (a.caixa) q = q.eq("transmission", a.caixa);
      if (a.destaque != null) q = q.eq("featured", a.destaque);
      if (a.dias_em_stock_min != null) {
        const limit = new Date(Date.now() - a.dias_em_stock_min * 86_400_000).toISOString();
        q = q.lte("created_at", limit);
      }
      const order: Record<string, [string, boolean]> = {
        recentes: ["created_at", false],
        antigas: ["created_at", true],
        preco_asc: ["price", true],
        preco_desc: ["price", false],
        km_asc: ["mileage", true],
        ano_desc: ["year", false],
      };
      const [col, asc] = order[a.ordenar]!;
      const [from, to] = range(a);
      const { data, count } = check(await q.order(col, { ascending: asc, nullsFirst: false }).order("id").range(from, to), "as viaturas");
      return page((data ?? []).map((c) => carSummary(c as never)), count, a);
    },
  });

  tool(server, {
    name: "obter_viatura",
    title: "Obter viatura",
    description: "Ficha completa de uma viatura (por id, slug ou matrícula): dados, fotos, anúncios nos portais e, com acesso a Custos, a compra e os custos.",
    readOnly: true,
    input: { viatura: z.string().min(2).max(80).describe("Id, slug ou matrícula") },
    run: async ({ viatura }) => {
      await needSection("carros", "Viaturas");
      const car = await findCar(viatura);
      const supabase = await db();
      const me = await getCurrentProfile();
      const finance = me && canAccess(me.role, me.allowed_sections, "financeiro");
      const [media, listings, fin, costs] = await Promise.all([
        supabase.from("car_media").select("id,kind,storage_path,alt,position,is_cover").eq("car_id", car.id).order("position"),
        supabase.from("channel_listings").select("channel,status,external_url,sync_state,last_error,views,phone_views,observers,published_at").eq("car_id", car.id),
        finance ? supabase.from("vehicle_financials").select("*").eq("car_id", car.id).maybeSingle() : Promise.resolve({ data: null }),
        finance ? supabase.from("vehicle_costs").select("amount").eq("car_id", car.id) : Promise.resolve({ data: null }),
      ]);
      return {
        ...car,
        estado_label: STATUS_LABELS[car.status],
        url_publica: car.status === "published" || car.status === "reserved" ? `/viaturas/${car.slug}` : null,
        fotos: (media.data ?? []).map((m) => ({ id: m.id, tipo: m.kind, url: publicMediaUrl(m.storage_path), capa: m.is_cover, posicao: m.position, alt: m.alt })),
        anuncios: listings.data ?? [],
        financeiro: finance
          ? {
              ...(fin.data ?? {}),
              // O valor de aquisição só para quem tem essa permissão.
              ...(hasPerk(me, "aquisicao") ? {} : { purchase_price: null }),
              custos_registados: (costs.data ?? []).reduce((n, c) => n + Number(c.amount), 0) }
          : "sem acesso a Custos e margens",
      };
    },
  });

  tool(server, {
    name: "criar_viatura",
    title: "Criar viatura",
    description:
      "Cria uma viatura (fica em rascunho, salvo se indicar outro estado). Obrigatórios: marca, modelo, ano, km, combustível, caixa, segmento e preço (ou sob consulta).",
    input: {
      ...Object.fromEntries(Object.entries(carFields).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])),
      make: carFields.make,
      model: carFields.model,
      year: carFields.year,
      mileage: carFields.mileage,
      fuel: carFields.fuel,
      transmission: carFields.transmission,
      body: carFields.body,
    } as typeof carFields,
    run: async (a) => {
      const input = { vehicle_type: "car", status: "draft", ...(a as CarFields) };
      const res = await createCar(input);
      if (!res.ok && res.fieldErrors) fail(`${res.error} ${Object.entries(res.fieldErrors).map(([k, v]) => `${k}: ${v}`).join("; ")}`);
      return fromAction(res, "Viatura criada.");
    },
  });

  tool(server, {
    name: "editar_viatura",
    title: "Editar viatura",
    description: "Altera campos de uma viatura (só os que indicar; o resto fica como está). Serve também para editar o anúncio: título (tagline), descrição, preço, destaque, extras.",
    input: {
      viatura: z.string().min(2).max(80).describe("Id, slug ou matrícula"),
      ...Object.fromEntries(Object.entries(carFields).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])),
    } as { viatura: z.ZodString } & { [K in keyof typeof carFields]: z.ZodOptional<(typeof carFields)[K]> },
    run: async ({ viatura, ...changes }) => {
      const car = await findCar(viatura);
      if (car.status === "workshop") fail("A viatura está na oficina: dê-a como preparada (marcar_viatura_preparada) antes de editar a ficha.");
      const input = { ...rowToForm(car), ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)) };
      const res = await updateCar(car.id, input);
      if (!res.ok && res.fieldErrors) fail(`${res.error} ${Object.entries(res.fieldErrors).map(([k, v]) => `${k}: ${v}`).join("; ")}`);
      return fromAction(res, "Viatura atualizada.");
    },
  });

  tool(server, {
    name: "mudar_estado_viatura",
    title: "Mudar estado da viatura",
    description:
      "Muda o estado: draft (rascunho), prepared (preparada), published (publicada no site), reserved (reservada), sold (vendida — pede preço e data). Segue as regras do backoffice (ex.: reservas com sinal cancelam-se no contacto).",
    destructive: true,
    input: {
      viatura: z.string().min(2).max(80).describe("Id, slug ou matrícula"),
      estado: z.enum(["draft", "prepared", "published", "reserved", "sold"]),
      preco_venda: z.number().positive().optional().describe("Obrigatório para sold"),
      data_venda: date("data_venda").optional().describe("Obrigatório para sold (AAAA-MM-DD)"),
    },
    run: async ({ viatura, estado, preco_venda, data_venda }) => {
      const car = await findCar(viatura);
      if (estado === "sold") {
        if (!preco_venda || !data_venda) fail("Para marcar como vendida indique preco_venda e data_venda.");
        return fromAction(await markCarSold(car.id, preco_venda, data_venda), "Viatura marcada como vendida.");
      }
      return fromAction(await setCarStatus(car.id, estado), `Estado mudado para «${STATUS_LABELS[estado]}».`);
    },
  });

  tool(server, {
    name: "mudar_estado_viaturas_lote",
    title: "Mudar estado de várias viaturas",
    description: "Publica ou passa a rascunho várias viaturas de uma vez. As que não podem mudar (vendidas, reservadas…) ficam como estavam e o resumo diz porquê.",
    destructive: true,
    input: {
      ids: z.array(uuid()).min(1).max(100),
      estado: z.enum(["draft", "prepared", "published"]),
    },
    run: async ({ ids, estado }) => fromAction(await bulkSetStatus(ids, estado), "Viaturas atualizadas."),
  });

  tool(server, {
    name: "destacar_viatura",
    title: "Destacar viatura",
    description: "Liga ou desliga o destaque da viatura na página inicial.",
    idempotent: true,
    input: { viatura: z.string().min(2).max(80), destaque: z.boolean() },
    run: async ({ viatura, destaque }) => {
      const car = await findCar(viatura);
      return fromAction(await toggleFeatured(car.id, destaque), destaque ? "Viatura em destaque." : "Destaque retirado.");
    },
  });

  tool(server, {
    name: "duplicar_viatura",
    title: "Duplicar viatura",
    description: "Cria uma cópia da viatura em rascunho (sem fotos nem destaque), para anunciar uma parecida.",
    input: { viatura: z.string().min(2).max(80) },
    run: async ({ viatura }) => {
      const car = await findCar(viatura);
      return fromAction(await duplicateCar(car.id), "Viatura duplicada (rascunho).");
    },
  });

  tool(server, {
    name: "apagar_viatura",
    title: "Apagar viatura",
    description: "Apaga a viatura, as fotos e o anúncio do OLX. Recusado se tiver reservas ou venda registadas (fica no histórico). Irreversível.",
    destructive: true,
    input: { viatura: z.string().min(2).max(80), confirmar: z.literal(true).describe("Tem de ser true") },
    run: async ({ viatura }) => {
      const car = await findCar(viatura);
      return fromAction(await deleteCar(car.id), `Viatura ${car.make} ${car.model} apagada.`);
    },
  });

  tool(server, {
    name: "devolver_viatura_oficina",
    title: "Devolver viatura à oficina",
    description: "Uma viatura preparada ou em rascunho volta para a oficina (sai de Viaturas).",
    input: { viatura: z.string().min(2).max(80) },
    run: async ({ viatura }) => {
      const car = await findCar(viatura);
      return fromAction(await returnVehicleToWorkshop(car.id), "Viatura devolvida à oficina.");
    },
  });
}
