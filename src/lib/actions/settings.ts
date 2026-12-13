"use server";

import { revalidateTag } from "next/cache";
import { revalidatePublic } from "@/lib/public-cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentProfile } from "@/lib/admin-queries";
import { canAccess } from "@/lib/permissions";
import { mergeBadges } from "@/lib/badges";
import { SITE_MODES, typesOfMode, type SiteMode } from "@/lib/site-types";
import { EMPTY_SOCIAL, SOCIAL_LABEL, SOCIAL_NETWORKS, normalizeSocial, type SocialNetwork } from "@/lib/social";
import {
  afterBadgesSaved,
  afterBrandingSaved,
  afterCompanySaved,
  afterWorkshopRateSaved,
} from "@/lib/site-revalidate";
import {
  badgesSchema,
  siteSettingsSchema,
  marketingSchema,
  integrationsSchema,
  companySchema,
  legalSchema,
  workshopSchema,
} from "@/lib/schemas";
import { webhookUrlProblem } from "@/lib/webhook-url";
import { queueOlxSync } from "@/lib/olx/queue";

export interface SettingsResult {
  ok: boolean;
  error?: string;
}

async function requireAdmin(): Promise<boolean> {
  const profile = await getCurrentProfile();
  // Administrador e com o separador Definições (um admin só tem o que o dono
  // lhe der).
  return profile?.role === "admin" && canAccess(profile.role, profile.allowed_sections, "definicoes");
}

/**
 * Etiquetas dos cards: texto, cor e se aparecem; e as do stand. As
 * automáticas não se apagam (o `mergeBadges` repõe-nas). Apenas admin.
 */
export async function saveBadges(input: unknown): Promise<SettingsResult> {
  if (!(await requireAdmin())) {
    return { ok: false, error: "Sem permissão. Apenas administradores." };
  }
  const parsed = badgesSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }
  const items = mergeBadges(parsed.data).map(({ id, label, color, enabled }) => ({ id, label, color, enabled }));
  const supabase = await createClient();
  const { error } = await supabase
    .from("site_content")
    .upsert({ key: "badges", content: { items } }, { onConflict: "key" });
  if (error) return { ok: false, error: error.message };
  afterBadgesSaved();
  return { ok: true };
}

/**
 * Tipo de site: só carros, carros e motas, ou só motas. Vale para o site
 * público e para o backoffice. Apenas admin.
 */
export async function saveSiteMode(mode: unknown): Promise<SettingsResult> {
  if (!(await requireAdmin())) {
    return { ok: false, error: "Sem permissão. Apenas administradores." };
  }
  if (!SITE_MODES.some((m) => m.value === mode)) {
    return { ok: false, error: "Escolha uma das opções." };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("site_content")
    .upsert(
      { key: "site", content: { vehicle_types: typesOfMode(mode as SiteMode) } },
      { onConflict: "key" },
    );
  if (error) return { ok: false, error: error.message };
  // Muda o stock, a página inicial, os menus e o backoffice inteiro.
  revalidatePublic("/", "layout");
  revalidatePublic("/admin", "layout");
  // Os anúncios do OLX seguem o tipo de site: os do tipo que deixou de ser
  // vendido saem (o link já dava 404) e os do tipo que voltou, voltam. Só se
  // marca como pendente; a sincronização corre depois da resposta.
  const [{ data: wanted }, { data: listed }] = await Promise.all([
    supabase.from("cars").select("id").contains("channels", ["olx"]),
    supabase.from("channel_listings").select("car_id").eq("channel", "olx"),
  ]);
  await queueOlxSync([
    ...new Set([...(wanted ?? []).map((c) => c.id), ...(listed ?? []).map((l) => l.car_id)]),
  ]);
  return { ok: true };
}

/** Guarda o valor/hora da mão de obra da oficina. Apenas admin. */
export async function saveWorkshopRate(input: unknown): Promise<SettingsResult> {
  if (!(await requireAdmin())) {
    return { ok: false, error: "Sem permissão. Apenas administradores." };
  }
  const parsed = workshopSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Dados inválidos.",
    };
  }
  const supabase = await createClient();
  const { error } = await supabase.from("site_settings").upsert(
    { id: 1, workshop_hourly_rate: parsed.data.workshop_hourly_rate },
    { onConflict: "id" },
  );
  if (error) {
    const hint = /workshop_hourly_rate/.test(error.message)
      ? "Aplique a migração 0016_workshop_rate.sql no Supabase."
      : error.message;
    return { ok: false, error: hint };
  }
  afterWorkshopRateSaved();
  return { ok: true };
}

/** Guarda a marca do site (nome + logótipo). Apenas admin. */
export async function saveSiteSettings(input: unknown): Promise<SettingsResult> {
  if (!(await requireAdmin())) {
    return { ok: false, error: "Sem permissão. Apenas administradores." };
  }

  const parsed = siteSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Dados inválidos.",
    };
  }

  const supabase = await createClient();
  const { error } = await supabase.from("site_settings").upsert(
    {
      id: 1,
      company_name: parsed.data.company_name,
      tagline: parsed.data.tagline || null,
      logo_url: parsed.data.logo_url ?? null,
      accent: parsed.data.accent,
      accent_soft: parsed.data.accent_soft,
    },
    { onConflict: "id" },
  );

  if (error) {
    console.error("saveSiteSettings:", error.message);
    return { ok: false, error: error.message };
  }

  // O ícone do separador grava-se à parte: numa base de dados sem a 0062 a
  // marca continua a gravar-se, e só o ícone pede a migração.
  if (parsed.data.favicon_url !== undefined) {
    const { error: favErr } = await supabase
      .from("site_settings")
      .update({ favicon_url: parsed.data.favicon_url })
      .eq("id", 1);
    if (favErr) {
      const hint = /favicon_url/.test(favErr.message)
        ? "A marca foi guardada, mas o ícone do separador precisa da migração 0062_favicon_permissoes.sql no Supabase."
        : favErr.message;
      afterBrandingSaved();
      return { ok: false, error: hint };
    }
  }

  // A marca aparece em todo o site → invalida a cache e revalida as páginas.
  afterBrandingSaved();
  return { ok: true };
}

/** Guarda os dados de contacto/empresa (telefone, email, morada…). Apenas admin. */
export async function saveCompany(input: unknown): Promise<SettingsResult> {
  if (!(await requireAdmin())) {
    return { ok: false, error: "Sem permissão. Apenas administradores." };
  }

  const parsed = companySchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Dados inválidos.",
    };
  }

  const d = parsed.data;
  const supabase = await createClient();
  // Só os canais de conversa: telefone, email, morada, horário e mapa vêm
  // agora do ponto de venda principal (Página inicial). O que estava aqui
  // fica intacto, como reserva enquanto não houver pontos de venda.
  const { error } = await supabase.from("site_settings").upsert(
    {
      id: 1,
      whatsapp: d.whatsapp || null,
      messenger: d.messenger || null,
    },
    { onConflict: "id" },
  );

  if (error) {
    console.error("saveCompany:", error.message);
    return { ok: false, error: error.message };
  }

  // Os contactos aparecem em todo o site → invalida a cache e revalida.
  afterCompanySaved();
  return { ok: true };
}

/**
 * Redes sociais (Facebook, Instagram): os ícones do rodapé. Cada link tem de
 * ser dessa rede; vazio tira o ícone. Apenas admin.
 */
export async function saveSocial(input: unknown): Promise<SettingsResult> {
  if (!(await requireAdmin())) {
    return { ok: false, error: "Sem permissão. Apenas administradores." };
  }
  const raw = (input ?? {}) as Partial<Record<SocialNetwork, unknown>>;
  const content = { ...EMPTY_SOCIAL };
  for (const n of SOCIAL_NETWORKS) {
    const value = typeof raw[n] === "string" ? normalizeSocial(n, raw[n]) : "";
    if (value === null) return { ok: false, error: `O link do ${SOCIAL_LABEL[n]} não parece ser do ${SOCIAL_LABEL[n]}.` };
    content[n] = value;
  }
  const supabase = await createClient();
  const { error } = await supabase.from("site_content").upsert({ key: "social", content }, { onConflict: "key" });
  if (error) return { ok: false, error: error.message };
  // O rodapé está em todas as páginas.
  afterCompanySaved();
  return { ok: true };
}

/**
 * Identificação legal: nome legal, NIF e a ficha de intermediário de crédito
 * (rodapé, políticas e página de Financiamento). Apenas admin.
 */
export async function saveLegal(input: unknown): Promise<SettingsResult> {
  if (!(await requireAdmin())) {
    return { ok: false, error: "Sem permissão. Apenas administradores." };
  }
  const parsed = legalSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }
  const d = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.from("site_settings").upsert(
    {
      id: 1,
      legal_name: d.legal_name || null,
      nif: d.nif || null,
      credit_intermediary_url: d.credit_intermediary_url || null,
    },
    { onConflict: "id" },
  );
  if (error) {
    console.error("saveLegal:", error.message);
    return {
      ok: false,
      error: /legal_name|nif|credit_intermediary_url/.test(error.message)
        ? "A base de dados ainda não tem estes campos. Aplique a migração 0057_projeto_proprio.sql."
        : error.message,
    };
  }
  afterCompanySaved();
  return { ok: true };
}

/** Guarda definições de marketing/reservas (GA4, Pixel, sinal). Apenas admin. */
export async function saveMarketing(input: unknown): Promise<SettingsResult> {
  if (!(await requireAdmin())) {
    return { ok: false, error: "Sem permissão. Apenas administradores." };
  }

  const parsed = marketingSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Dados inválidos.",
    };
  }

  const supabase = await createClient();
  const { error } = await supabase.from("site_settings").upsert(
    {
      id: 1,
      ga4_id: parsed.data.ga4_id || null,
      pixel_id: parsed.data.pixel_id || null,
      reservation_enabled: parsed.data.reservation_enabled,
      deposit_amount: parsed.data.deposit_amount,
    },
    { onConflict: "id" },
  );

  if (error) {
    console.error("saveMarketing:", error.message);
    return { ok: false, error: error.message };
  }

  revalidateTag("branding");
  revalidatePublic("/", "layout");
  return { ok: true };
}

/** Guarda credenciais das plataformas de exportação e o webhook dos contactos. Apenas admin. */
export async function saveIntegrations(input: unknown): Promise<SettingsResult> {
  if (!(await requireAdmin())) {
    return { ok: false, error: "Sem permissão. Apenas administradores." };
  }

  const parsed = integrationsSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Dados inválidos.",
    };
  }
  // O envio só aceita HTTPS e os domínios autorizados no servidor: um URL que
  // nunca ia sair é recusado já, em vez de encher a fila em silêncio.
  const webhookProblem = parsed.data.lead_webhook
    ? webhookUrlProblem(parsed.data.lead_webhook)
    : null;
  if (webhookProblem) return { ok: false, error: webhookProblem };

  const supabase = await createClient();
  // Junta ao que já está guardado: chaves que o formulário já não mostra
  // (`stripe_secret`, `feed_token`) não se perdem ao gravar.
  const { data: stored } = await supabase
    .from("integration_secrets")
    .select("data")
    .eq("id", 1)
    .maybeSingle();
  const { error } = await supabase.from("integration_secrets").upsert(
    { id: 1, data: { ...((stored?.data as Record<string, unknown>) ?? {}), ...parsed.data } },
    { onConflict: "id" },
  );

  if (error) {
    console.error("saveIntegrations:", error.message);
    return { ok: false, error: error.message };
  }

  revalidatePublic("/admin/integracoes");
  return { ok: true };
}
