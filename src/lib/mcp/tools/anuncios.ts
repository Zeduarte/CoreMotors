import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { setCarStatus, updateCar } from "@/lib/actions/cars";
import { deleteListing, saveListing } from "@/lib/actions/channels";
import { refreshOlxStats, retryOlxListing } from "@/lib/actions/olx";
import {
  confirmOlxSuggestions,
  createCarFromOlxAdvert,
  linkOlxAdvert,
  readOlxAdverts,
  setOlxAdvertActive,
  unlinkOlxAdvert,
} from "@/lib/actions/olx-adverts";
import { createAdminClient } from "@/lib/supabase/admin";
import { AVAILABLE_CHANNEL_IDS, CHANNEL_IDS, CHANNELS } from "@/lib/schemas";
import type { CarRow } from "@/lib/supabase/database.types";
import {
  check,
  db,
  fail,
  fromAction,
  getAllowedVehicleTypes,
  needSection,
  page,
  pagination,
  range,
  searchTerm,
  tool,
  uuid,
} from "@/lib/mcp/helpers";
import { findCar, rowToForm, STATUS_LABELS } from "@/lib/mcp/tools/viaturas";

const PLATFORMS = ["site", ...CHANNEL_IDS] as [string, ...string[]];
const channelLabel = (id: string) => CHANNELS.find((c) => c.id === id)?.label ?? id;

/** Ficha atual com os canais trocados (para pôr/tirar um portal). */
async function setChannels(car: CarRow, channels: string[]) {
  return updateCar(car.id, { ...rowToForm(car), channels });
}

export function registerAnuncios(server: McpServer) {
  tool(server, {
    name: "listar_anuncios",
    title: "Listar anúncios",
    description:
      "Anúncios por plataforma: «site» (viaturas publicadas/reservadas = ativas; rascunho/preparada = pausadas) ou um portal (olx…), com o estado da publicação e da sincronização.",
    readOnly: true,
    input: {
      plataforma: z.enum(PLATFORMS).default("site"),
      estado: z.enum(["ativos", "pausados", "com_erro", "todos"]).default("ativos"),
      pesquisa: z.string().max(100).optional().describe("Marca, modelo ou matrícula"),
      ...pagination,
    },
    run: async (a) => {
      await needSection("carros", "Viaturas");
      const supabase = await db();
      const types = await getAllowedVehicleTypes();
      const [from, to] = range(a);
      const t = searchTerm(a.pesquisa);
      if (a.plataforma === "site") {
        let q = supabase.from("cars").select("id,slug,make,model,variant,year,price,price_on_request,status,featured,published_at,updated_at", { count: "exact" }).in("vehicle_type", types);
        if (a.estado === "ativos") q = q.in("status", ["published", "reserved"]);
        else if (a.estado === "pausados") q = q.in("status", ["draft", "prepared"]);
        else if (a.estado === "com_erro") return page([], 0, a);
        else q = q.neq("status", "workshop");
        if (t) q = q.or(["make", "model", "variant", "license_plate"].map((c) => `${c}.ilike.%${t}%`).join(","));
        const { data, count } = check(await q.order("updated_at", { ascending: false }).order("id").range(from, to), "os anúncios");
        return page(
          (data ?? []).map((c) => ({
            viatura_id: c.id,
            titulo: `${c.make} ${c.model}${c.variant ? ` ${c.variant}` : ""} ${c.year ?? ""}`.trim(),
            preco: c.price_on_request ? "sob consulta" : c.price,
            estado: STATUS_LABELS[c.status],
            destaque: c.featured,
            url: `/viaturas/${c.slug}`,
            publicado_em: c.published_at,
          })),
          count,
          a,
        );
      }
      let q = supabase
        .from("channel_listings")
        .select("id,car_id,channel,status,external_url,sync_state,last_error,remote_status,views,phone_views,observers,published_at,last_synced_at,cars!inner(make,model,year,vehicle_type,license_plate)", { count: "exact" })
        .eq("channel", a.plataforma)
        .in("cars.vehicle_type", types);
      if (a.estado === "ativos") q = q.eq("status", "published");
      else if (a.estado === "pausados") q = q.in("status", ["pending", "removed"]);
      else if (a.estado === "com_erro") q = q.or("status.eq.error,sync_state.eq.error");
      const { data, count } = check(await q.order("updated_at", { ascending: false }).range(from, to), "os anúncios");
      return page(data ?? [], count, a);
    },
  });

  tool(server, {
    name: "obter_anuncio",
    title: "Obter anúncio",
    description: "O anúncio de uma viatura em todas as plataformas: site, portais (estado, sincronização, erros) e o anúncio do OLX associado.",
    readOnly: true,
    input: { viatura: z.string().min(2).max(80).describe("Id, slug ou matrícula") },
    run: async ({ viatura }) => {
      await needSection("carros", "Viaturas");
      const car = await findCar(viatura);
      const supabase = await db();
      const [listings, olx] = await Promise.all([
        supabase.from("channel_listings").select("*").eq("car_id", car.id),
        // Os anúncios do OLX só se leem com a chave de serviço (0051), como no backoffice.
        createAdminClient()?.from("olx_adverts").select("id,status,title,url,price,valid_to,views,phone_views,observers,stats_at").eq("car_id", car.id) ??
          Promise.resolve({ data: null }),
      ]);
      return {
        viatura_id: car.id,
        titulo: `${car.make} ${car.model}${car.variant ? ` ${car.variant}` : ""}`,
        frase: car.tagline,
        descricao: car.description,
        preco: car.price_on_request ? "sob consulta" : car.price,
        preco_anterior: car.previous_price,
        destaque: car.featured,
        extras: car.extras,
        site: { estado: STATUS_LABELS[car.status], visivel: ["published", "reserved"].includes(car.status), url: `/viaturas/${car.slug}` },
        portais_marcados: car.channels,
        portais: listings.data ?? [],
        anuncios_olx: olx.data ?? [],
      };
    },
  });

  tool(server, {
    name: "publicar_anuncio",
    title: "Publicar anúncio",
    description:
      "Publica a viatura no site (estado «publicada») e/ou num portal disponível (OLX), que fica a sincronizar. Para editar título, descrição ou preço use editar_viatura.",
    destructive: true,
    openWorld: true,
    input: {
      viatura: z.string().min(2).max(80),
      plataformas: z.array(z.enum(PLATFORMS)).min(1).default(["site"]),
    },
    run: async ({ viatura, plataformas }) => {
      const car = await findCar(viatura);
      const done: string[] = [];
      if (plataformas.includes("site") && car.status !== "published") {
        fromAction(await setCarStatus(car.id, "published"), "");
        done.push("site");
      }
      const portals = plataformas.filter((p) => p !== "site");
      const soon = portals.filter((p) => !AVAILABLE_CHANNEL_IDS.includes(p));
      if (soon.length) fail(`${soon.map(channelLabel).join(", ")}: brevemente disponível.${done.length ? " O site já foi publicado." : ""}`);
      const add = portals.filter((p) => !car.channels.includes(p));
      if (add.length) {
        fromAction(await setChannels(car, [...car.channels, ...add]), "");
        done.push(...add);
      }
      return { ok: true, mensagem: done.length ? `Publicado em: ${done.map((p) => (p === "site" ? "site" : channelLabel(p))).join(", ")}.` : "Já estava publicado." };
    },
  });

  tool(server, {
    name: "despublicar_anuncio",
    title: "Despublicar anúncio",
    description: "Tira o anúncio do site (passa a rascunho) e/ou de um portal (o OLX retira o anúncio na sincronização).",
    destructive: true,
    openWorld: true,
    input: {
      viatura: z.string().min(2).max(80),
      plataformas: z.array(z.enum(PLATFORMS)).min(1).default(["site"]),
    },
    run: async ({ viatura, plataformas }) => {
      const car = await findCar(viatura);
      const done: string[] = [];
      const portals = plataformas.filter((p) => p !== "site");
      const keep = car.channels.filter((c) => !portals.includes(c));
      if (keep.length !== car.channels.length) {
        fromAction(await setChannels(car, keep), "");
        done.push(...portals.map(channelLabel));
      }
      if (plataformas.includes("site") && ["published", "prepared"].includes(car.status)) {
        fromAction(await setCarStatus(car.id, "draft"), "");
        done.push("site");
      } else if (plataformas.includes("site") && car.status !== "draft") {
        fail(`A viatura está «${STATUS_LABELS[car.status]}»: use mudar_estado_viatura ou o contacto da reserva.`);
      }
      return { ok: true, mensagem: done.length ? `Retirado de: ${done.join(", ")}.` : "Não estava publicado." };
    },
  });

  tool(server, {
    name: "estatisticas_anuncio",
    title: "Estatísticas do anúncio",
    description: "Visualizações no site (total e últimos 30 dias), contactos recebidos e estatísticas do OLX (visualizações, telefone, favoritos). atualizar_olx pede valores novos ao OLX.",
    readOnly: true,
    openWorld: true,
    input: { viatura: z.string().min(2).max(80), atualizar_olx: z.boolean().default(false) },
    run: async ({ viatura, atualizar_olx }) => {
      await needSection("carros", "Viaturas");
      const car = await findCar(viatura);
      if (atualizar_olx) await refreshOlxStats(car.id);
      const supabase = await db();
      const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
      const [all, month, leads, listings] = await Promise.all([
        supabase.from("car_views").select("id", { count: "exact", head: true }).eq("car_id", car.id),
        supabase.from("car_views").select("id", { count: "exact", head: true }).eq("car_id", car.id).gte("created_at", since),
        supabase.from("leads").select("id,kind,status,created_at").eq("car_id", car.id),
        supabase.from("channel_listings").select("channel,views,phone_views,observers,stats_at").eq("car_id", car.id),
      ]);
      const byKind: Record<string, number> = {};
      for (const l of leads.data ?? []) byKind[l.kind] = (byKind[l.kind] ?? 0) + 1;
      return {
        viatura_id: car.id,
        site: { visualizacoes_total: all.count ?? 0, visualizacoes_30_dias: month.count ?? 0 },
        contactos: leads.error ? "sem acesso a Contactos" : { total: leads.data?.length ?? 0, por_tipo: byKind },
        portais: listings.data ?? [],
      };
    },
  });

  tool(server, {
    name: "registar_anuncio_portal",
    title: "Registar anúncio num portal",
    description: "Regista à mão o estado de um anúncio num portal (link, id externo, notas) — para portais sem publicação automática.",
    idempotent: true,
    input: {
      viatura: z.string().min(2).max(80),
      plataforma: z.enum(CHANNEL_IDS as unknown as [string, ...string[]]),
      estado: z.enum(["pending", "published", "removed", "error"]).default("published"),
      url: z.string().url().max(500).optional(),
      id_externo: z.string().max(120).optional(),
      notas: z.string().max(1000).optional(),
    },
    run: async (a) => {
      const car = await findCar(a.viatura);
      return fromAction(
        await saveListing({ car_id: car.id, channel: a.plataforma, status: a.estado, external_url: a.url ?? "", external_id: a.id_externo ?? "", notes: a.notas ?? "" }),
        "Anúncio registado.",
      );
    },
  });

  tool(server, {
    name: "apagar_registo_anuncio_portal",
    title: "Apagar registo de anúncio",
    description: "Apaga o registo de um anúncio num portal (não mexe no portal nem no feed).",
    destructive: true,
    input: { registo_id: uuid("registo_id") },
    run: async ({ registo_id }) => fromAction(await deleteListing(registo_id), "Registo apagado."),
  });

  tool(server, {
    name: "repetir_sincronizacao_olx",
    title: "Repetir sincronização OLX da viatura",
    description: "Volta a enviar o anúncio desta viatura para o OLX (depois de um erro).",
    openWorld: true,
    input: { viatura: z.string().min(2).max(80) },
    run: async ({ viatura }) => {
      const car = await findCar(viatura);
      return fromAction(await retryOlxListing(car.id), "Sincronizado com o OLX.");
    },
  });

  // ---- Anúncios do OLX (Plataformas de anúncios) ---------------------------------

  tool(server, {
    name: "listar_anuncios_olx",
    title: "Listar anúncios do OLX",
    description: "Os anúncios da conta OLX (lidos do OLX): estado, preço, estatísticas e a viatura associada. Filtros: só sem viatura, estado.",
    readOnly: true,
    input: {
      sem_viatura: z.boolean().default(false).describe("Só os que não estão associados a uma viatura"),
      estado: z.string().max(40).optional().describe("Estado no OLX (ex.: active, limited, removed_by_user)"),
      ...pagination,
    },
    run: async (a) => {
      await needSection("anuncios", "Plataformas de anúncios");
      // Só com a chave de serviço (0051), como a página Plataformas de anúncios.
      const admin = createAdminClient();
      if (!admin) fail("Falta a chave de serviço do Supabase no site.");
      let q = admin.from("olx_adverts").select("*", { count: "exact" });
      if (a.sem_viatura) q = q.is("car_id", null);
      if (a.estado) q = q.eq("status", a.estado);
      const [from, to] = range(a);
      const { data, count } = check(await q.order("updated_at", { ascending: false }).range(from, to), "os anúncios do OLX");
      return page(data ?? [], count, a);
    },
  });

  tool(server, {
    name: "importar_anuncios_olx",
    title: "Ler anúncios do OLX",
    description: "Lê agora todos os anúncios da conta OLX (e as estatísticas) para o backoffice.",
    openWorld: true,
    idempotent: true,
    input: {},
    run: async () => fromAction(await readOlxAdverts(), "Anúncios lidos do OLX."),
  });

  tool(server, {
    name: "associar_anuncio_olx",
    title: "Associar anúncio OLX a viatura",
    description: "Liga um anúncio do OLX a uma viatura do stand (ou desliga, com viatura vazia).",
    input: { anuncio_olx_id: z.number().int().positive(), viatura: z.string().max(80).optional().describe("Vazio para desassociar") },
    run: async ({ anuncio_olx_id, viatura }) => {
      if (!viatura) return fromAction(await unlinkOlxAdvert(anuncio_olx_id), "Anúncio desassociado.");
      const car = await findCar(viatura);
      return fromAction(await linkOlxAdvert(anuncio_olx_id, car.id), "Anúncio associado.");
    },
  });

  tool(server, {
    name: "confirmar_sugestoes_olx",
    title: "Confirmar associações sugeridas do OLX",
    description: "Aceita todas as associações anúncio OLX ↔ viatura que o backoffice sugeriu.",
    input: {},
    run: async () => fromAction(await confirmOlxSuggestions(), "Sugestões confirmadas."),
  });

  tool(server, {
    name: "criar_viatura_de_anuncio_olx",
    title: "Criar viatura a partir de anúncio OLX",
    description: "Cria a ficha de uma viatura com os dados de um anúncio que já existe no OLX.",
    openWorld: true,
    input: { anuncio_olx_id: z.number().int().positive() },
    run: async ({ anuncio_olx_id }) => fromAction(await createCarFromOlxAdvert(anuncio_olx_id), "Viatura criada a partir do anúncio."),
  });

  tool(server, {
    name: "ativar_anuncio_olx",
    title: "Ativar/desativar anúncio OLX",
    description: "Ativa ou desativa um anúncio diretamente no OLX.",
    destructive: true,
    openWorld: true,
    input: { anuncio_olx_id: z.number().int().positive(), ativo: z.boolean() },
    run: async ({ anuncio_olx_id, ativo }) => fromAction(await setOlxAdvertActive(anuncio_olx_id, ativo), ativo ? "Anúncio ativado." : "Anúncio desativado."),
  });
}
