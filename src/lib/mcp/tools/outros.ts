import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createInviteLink, createUser, updateUserAccess, updateUserDetails } from "@/lib/actions/users";
import { createTestimonial, deleteTestimonial, setTestimonialPublished } from "@/lib/actions/testimonials";
import { saveCompany, saveLegal, saveMarketing, saveSiteSettings, saveSocial, saveWorkshopRate } from "@/lib/actions/settings";
import { requireAdmin } from "@/lib/guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { ROLE_LABEL, effectiveSections, effectiveVehicleTypes } from "@/lib/permissions";
import { check, date, db, fail, fromAction, needSection, page, pagination, range, tool, uuid } from "@/lib/mcp/helpers";

const SECTIONS = [
  "dashboard", "carros", "pagina-inicial", "leads", "testemunhos", "integracoes", "anuncios",
  "utilizadores", "definicoes", "oficina", "horas", "financeiro", "partilhas",
] as const;

/** Colunas de definições que nunca se mostram (nada de segredos). */
const HIDDEN = /token|secret|key|password|pin/i;

export function registerOutros(server: McpServer) {
  // ---- Utilizadores ----------------------------------------------------------------

  tool(server, {
    name: "listar_utilizadores",
    title: "Listar utilizadores",
    description: "Utilizadores do backoffice (só administradores): nome, utilizador, papel, separadores e tipos de viatura.",
    readOnly: true,
    input: { ...pagination },
    run: async (a) => {
      await requireAdmin();
      const admin = createAdminClient();
      if (!admin) fail("Falta a chave de serviço do Supabase no site.");
      const [from, to] = range(a);
      const { data, count } = check(
        await admin
          .from("profiles")
          .select("id,full_name,username,role,allowed_sections,allowed_vehicle_types,phone,job_title,is_owner,created_at", { count: "exact" })
          .order("full_name")
          .range(from, to),
        "os utilizadores",
      );
      return page(
        (data ?? []).map((p) => ({
          ...p,
          papel: ROLE_LABEL[p.role as keyof typeof ROLE_LABEL] ?? p.role,
          separadores_efetivos: effectiveSections(p.role, p.allowed_sections),
          tipos_efetivos: effectiveVehicleTypes(p.role, p.allowed_vehicle_types),
        })),
        count,
        a,
      );
    },
  });

  tool(server, {
    name: "criar_utilizador",
    title: "Criar utilizador",
    description: "Cria um utilizador (só administradores) e devolve o link de convite para definir a palavra-passe. Depois use editar_acessos_utilizador para o papel e os separadores.",
    input: { utilizador: z.string().min(3).max(32).describe("Nome de utilizador (letras, números, . _ -)") },
    run: async ({ utilizador }) => fromAction(await createUser({ username: utilizador }), "Utilizador criado."),
  });

  tool(server, {
    name: "gerar_convite_utilizador",
    title: "Gerar novo link de convite",
    description: "Gera um novo link para o utilizador definir a palavra-passe (só administradores).",
    input: { id: uuid() },
    run: async ({ id }) => fromAction(await createInviteLink(id), "Link de convite gerado."),
  });

  tool(server, {
    name: "editar_acessos_utilizador",
    title: "Editar papel e acessos",
    description: "Muda o papel (admin, chefe, vendedor, mecanico), os separadores e os tipos de viatura de um utilizador (só administradores).",
    destructive: true,
    input: {
      id: uuid(),
      papel: z.enum(["admin", "chefe", "vendedor", "mecanico"]),
      separadores: z.array(z.enum(SECTIONS)).default([]),
      tipos_viatura: z.array(z.enum(["car", "motorcycle"])).optional(),
    },
    run: async ({ id, papel, separadores, tipos_viatura }) => fromAction(await updateUserAccess(id, papel, separadores, tipos_viatura), "Acessos guardados."),
  });

  tool(server, {
    name: "editar_dados_utilizador",
    title: "Editar dados do utilizador",
    description: "Muda o nome e o telemóvel de outra pessoa (só o dono da conta).",
    input: { id: uuid(), nome: z.string().trim().min(1).max(120), telemovel: z.string().max(30).optional() },
    run: async ({ id, nome, telemovel }) => fromAction(await updateUserDetails(id, { full_name: nome, phone: telemovel ?? "" }), "Dados guardados."),
  });

  // ---- Testemunhos ------------------------------------------------------------------

  tool(server, {
    name: "listar_testemunhos",
    title: "Listar testemunhos",
    description: "Testemunhos de clientes (publicados e por aprovar).",
    readOnly: true,
    input: { publicados: z.boolean().optional(), ...pagination },
    run: async (a) => {
      await needSection("testemunhos", "Testemunhos");
      let q = (await db()).from("testimonials").select("*", { count: "exact" });
      if (a.publicados != null) q = q.eq("published", a.publicados);
      const [from, to] = range(a);
      const { data, count } = check(await q.order("created_at", { ascending: false }).range(from, to), "os testemunhos");
      return page(data ?? [], count, a);
    },
  });

  tool(server, {
    name: "criar_testemunho",
    title: "Criar testemunho",
    description: "Acrescenta um testemunho de cliente (fica logo publicado no site, como no backoffice; esconda-o com publicar_testemunho).",
    input: {
      nome: z.string().trim().min(1).max(80),
      texto: z.string().trim().min(1).max(1000),
      estrelas: z.number().int().min(1).max(5).default(5),
      papel: z.string().max(80).optional().describe("Ex.: Cliente desde 2021"),
    },
    run: async (a) => fromAction(await createTestimonial({ name: a.nome, body: a.texto, rating: a.estrelas, role: a.papel }), "Testemunho criado."),
  });

  tool(server, {
    name: "publicar_testemunho",
    title: "Publicar/esconder testemunho",
    description: "Mostra ou esconde um testemunho no site.",
    idempotent: true,
    input: { id: uuid(), publicado: z.boolean() },
    run: async ({ id, publicado }) => fromAction(await setTestimonialPublished(id, publicado), publicado ? "Testemunho publicado." : "Testemunho escondido."),
  });

  tool(server, {
    name: "apagar_testemunho",
    title: "Apagar testemunho",
    description: "Apaga um testemunho. Irreversível.",
    destructive: true,
    input: { id: uuid() },
    run: async ({ id }) => fromAction(await deleteTestimonial(id), "Testemunho apagado."),
  });

  // ---- Definições -------------------------------------------------------------------

  tool(server, {
    name: "obter_definicoes",
    title: "Obter definições do site",
    description: "Definições do site: marca, contactos, dados legais, marketing, reservas online, valor/hora da oficina e redes sociais. Sem chaves nem tokens.",
    readOnly: true,
    input: {},
    run: async () => {
      const supabase = await db();
      const [settings, social] = await Promise.all([
        supabase.from("site_settings").select("*").eq("id", 1).maybeSingle(),
        supabase.from("site_content").select("content").eq("key", "social").maybeSingle(),
      ]);
      const clean = Object.fromEntries(Object.entries(settings.data ?? {}).filter(([k]) => !HIDDEN.test(k)));
      return { ...clean, redes_sociais: social.data?.content ?? null };
    },
  });

  tool(server, {
    name: "editar_definicoes",
    title: "Editar definições do site",
    description:
      "Altera uma secção das definições (só administradores). Indique só os campos a mudar; o resto mantém-se. Secções: marca (company_name, tagline, logo_url, accent, accent_soft), contactos (whatsapp, messenger, phone, email), legal (legal_name, nif, credit_intermediary_url), marketing (ga4_id, pixel_id, reservation_enabled, deposit_amount), redes_sociais (facebook, instagram), valor_hora_oficina (workshop_hourly_rate).",
    input: {
      seccao: z.enum(["marca", "contactos", "legal", "marketing", "redes_sociais", "valor_hora_oficina"]),
      valores: z.record(z.union([z.string(), z.number(), z.boolean(), z.null()])).describe("Campos a mudar"),
    },
    run: async ({ seccao, valores }) => {
      const supabase = await db();
      if (seccao === "redes_sociais") {
        const { data } = await supabase.from("site_content").select("content").eq("key", "social").maybeSingle();
        return fromAction(await saveSocial({ ...((data?.content as Record<string, unknown>) ?? {}), ...valores }), "Redes sociais guardadas.");
      }
      const { data } = await supabase.from("site_settings").select("*").eq("id", 1).maybeSingle();
      const current = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [k, v ?? ""]));
      const input = { ...current, ...valores };
      const save = { marca: saveSiteSettings, contactos: saveCompany, legal: saveLegal, marketing: saveMarketing, valor_hora_oficina: saveWorkshopRate }[seccao];
      return fromAction(await save(input), "Definições guardadas.");
    },
  });

  // ---- Férias ---------------------------------------------------------------------

  tool(server, {
    name: "listar_ferias",
    title: "Listar férias",
    description: "Dias de férias marcados (os próprios e, para quem decide, os da equipa) num período, com o estado do pedido.",
    readOnly: true,
    input: { de: date("de").optional(), ate: date("ate").optional(), ...pagination },
    run: async (a) => {
      const supabase = await db();
      const year = new Date().getFullYear();
      let q = supabase.from("leave_days").select("id,profile_id,day,half,status,note,decided_at", { count: "exact" });
      q = q.gte("day", a.de ?? `${year}-01-01`).lte("day", a.ate ?? `${year}-12-31`);
      const [from, to] = range(a);
      const { data, count } = check(await q.order("day").range(from, to), "as férias");
      const { data: staff } = await supabase.rpc("staff_directory");
      const names = new Map((staff ?? []).map((p: { id: string; full_name: string }) => [p.id, p.full_name]));
      return page((data ?? []).map((d) => ({ ...d, pessoa: names.get(d.profile_id) ?? d.profile_id })), count, a);
    },
  });
}
