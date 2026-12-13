import "server-only";
import type { VehicleType } from "./vehicle-categories";
import { getShowroomContent } from "./showroom-queries";
import { unstable_cache } from "next/cache";
import { cachedPublic, safely } from "@/lib/public-cache";
import { supabasePublic } from "@/lib/supabase/public";
import { toVehicle } from "@/lib/mappers";
import type { CarWithMedia } from "@/lib/supabase/database.types";
import type { Vehicle } from "@/types/vehicle";
import { mergeHomeContent, type HomeContent } from "@/lib/home-content";
import { mergeBadges, type BadgeDef } from "@/lib/badges";
import { EMPTY_SOCIAL, parseSocial, type SocialLinks } from "@/lib/social";
import {
  DEFAULT_BRANDING,
  DEFAULT_COMPANY,
  companyFromPoint,
  telHref,
  type Branding,
} from "@/lib/branding";
import { publicMediaUrl } from "@/lib/storage";
import { EMPTY_LEGAL, LEGACY_LEGAL, type LegalInfo } from "@/lib/legal";
import { toListVehicle } from "@/lib/vehicle-list";
import { PUBLIC_CAR_SELECT } from "@/lib/public-columns";
import { getSiteVehicleTypes } from "@/lib/site-types-query";

export { getSiteVehicleTypes };

/**
 * Leituras PÚBLICAS do inventário (Supabase).
 *
 * O cliente usa a chave anónima, por isso a RLS garante que apenas viaturas
 * `published` são devolvidas ao público — sem filtros manuais frágeis.
 *
 * Cada leitura tem duas camadas: a interior (`fetch…`) vai ao Supabase e fica
 * em cache (ver `public-cache.ts`); a exterior junta os tipos que o site vende
 * (Definições → Tipo de site): carros e motas no mesmo site, sem «mundos».
 */

async function mapPublicCars(rows: CarWithMedia[]): Promise<Vehicle[]> {
  const { locations } = await getShowroomContent();
  return rows.map((row) => {
    const v = toVehicle(row);
    const p = locations.find((l) => l.id === v.pointOfSaleId);
    return p ? { ...v, location: p.name } : v;
  });
}

// Colunas explícitas: com a 0045 o público já não lê a tabela inteira.
const CAR_SELECT = PUBLIC_CAR_SELECT;

const fetchVehicles = cachedPublic(async (types: VehicleType[]) => {
  const { data, error } = await supabasePublic
    .from("cars")
    .select(CAR_SELECT)
    .in("status", ["published", "reserved"])
    .order("featured", { ascending: false })
    .order("published_at", { ascending: false, nullsFirst: false })
    .in("vehicle_type", types);
  if (error) throw new Error(error.message);
  return mapPublicCars(data as unknown as CarWithMedia[]);
}, "vehicles");

/**
 * O stock à venda: carros e motas juntos (os tipos do site). Com `vehicleType`,
 * só esse tipo — se o site o vender.
 */
export async function getVehicles(
  vehicleType?: VehicleType | null,
): Promise<Vehicle[]> {
  const types = await typesFor(vehicleType);
  return types.length ? safely("getVehicles", () => fetchVehicles(types), []) : [];
}

/** Os tipos do site, ou só `only` (vazio se o site não o vender). */
async function typesFor(only?: VehicleType | null): Promise<VehicleType[]> {
  const site = await getSiteVehicleTypes();
  return only ? site.filter((t) => t === only) : site;
}

const fetchFeatured = cachedPublic(async (types: VehicleType[], limit: number) => {
  const { data, error } = await supabasePublic
    .from("cars")
    .select(CAR_SELECT).in("vehicle_type", types)
    .in("status", ["published", "reserved"])
    .eq("featured", true)
    .order("published_at", { ascending: false, nullsFirst: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return mapPublicCars(data as unknown as CarWithMedia[]);
}, "featured");

export async function getFeaturedVehicles(limit = 3): Promise<Vehicle[]> {
  const types = await getSiteVehicleTypes();
  return safely("getFeaturedVehicles", () => fetchFeatured(types, limit), []);
}

/** Viaturas publicadas mais recentes (para o carrossel da homepage). */
const fetchRecent = cachedPublic(async (types: VehicleType[], limit: number) => {
  const { data, error } = await supabasePublic
    .from("cars")
    .select(CAR_SELECT).in("vehicle_type", types)
    .in("status", ["published", "reserved"])
    .order("published_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return mapPublicCars(data as unknown as CarWithMedia[]);
}, "recent");

export async function getRecentVehicles(limit = 12): Promise<Vehicle[]> {
  const types = await getSiteVehicleTypes();
  return safely("getRecentVehicles", () => fetchRecent(types, limit), []);
}

/**
 * Viaturas já vendidas (prova social). Ordenadas pela data de venda mais
 * recente. `limit` opcional — a homepage mostra as últimas 10, a página
 * `/vendidos` mostra todas.
 */
const fetchSold = cachedPublic(async (types: VehicleType[], limit: number | null) => {
  let query = supabasePublic
    .from("cars")
    .select(CAR_SELECT).in("vehicle_type", types)
    .eq("status", "sold")
    .order("sold_at", { ascending: false, nullsFirst: false })
    .order("updated_at", { ascending: false });
  if (limit) query = query.limit(limit);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return mapPublicCars(data as unknown as CarWithMedia[]);
}, "sold");

export async function getSoldVehicles(limit?: number): Promise<Vehicle[]> {
  const types = await getSiteVehicleTypes();
  return safely("getSoldVehicles", () => fetchSold(types, limit ?? null), []);
}

/**
 * Versões leves para as listas (cartões e filtros): sem descrição,
 * equipamento, ficha alargada nem vídeo — ver `toListVehicle`.
 */
export async function getVehicleList(vehicleType?: VehicleType | null): Promise<Vehicle[]> {
  return (await getVehicles(vehicleType)).map(toListVehicle);
}
export async function getSoldVehicleList(limit?: number): Promise<Vehicle[]> {
  return (await getSoldVehicles(limit)).map(toListVehicle);
}

// `null` e não `undefined`: a cache guarda em JSON.
const fetchBySlug = cachedPublic(async (types: VehicleType[], slug: string) => {
  const { data, error } = await supabasePublic
    .from("cars")
    .select(CAR_SELECT).in("vehicle_type", types)
    .eq("slug", slug)
    .in("status", ["published", "reserved", "sold"])
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? (await mapPublicCars([data as unknown as CarWithMedia]))[0] ?? null : null;
}, "by-slug");

/** A ficha de uma viatura (de um tipo que o site venda). */
export async function getVehicleBySlug(slug: string): Promise<Vehicle | undefined> {
  const types = await getSiteVehicleTypes();
  return (await safely("getVehicleBySlug", () => fetchBySlug(types, slug), null)) ?? undefined;
}

/**
 * Etiquetas dos cards (texto, cor, ligadas) — Definições → Etiquetas. Sem nada
 * guardado (ou sem acesso), ficam as de fábrica.
 */
const fetchBadges = cachedPublic(async () => {
  const { data, error } = await supabasePublic
    .from("site_content")
    .select("content")
    .eq("key", "badges")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return mergeBadges(data?.content ?? null);
}, "badges");

export async function getBadges(): Promise<BadgeDef[]> {
  return safely("getBadges", fetchBadges, mergeBadges(null));
}

/**
 * Conteúdo da página inicial (textos editáveis). Funde o que está guardado em
 * `site_content` sobre os defaults — se nada foi editado, devolve o original.
 */
const fetchHomeContent = cachedPublic(async () => {
  const { data, error } = await supabasePublic
    .from("site_content")
    .select("content")
    .eq("key", "home")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return mergeHomeContent((data?.content as Partial<HomeContent> | undefined) ?? null);
}, "home");

export async function getHomeContent(): Promise<HomeContent> {
  return safely("getHomeContent", fetchHomeContent, mergeHomeContent(null));
}

/** As redes sociais do stand (Definições → Contactos), no rodapé. */
const fetchSocial = cachedPublic(async () => {
  const { data, error } = await supabasePublic.from("site_content").select("content").eq("key", "social").maybeSingle();
  if (error) throw new Error(error.message);
  return parseSocial(data?.content ?? null);
}, "social");

export async function getSocialLinks(): Promise<SocialLinks> {
  return safely("getSocialLinks", fetchSocial, EMPTY_SOCIAL);
}

/**
 * Marca do site (nome + logótipo). Como aparece em todas as páginas, é mantida
 * em cache (tag "branding") para não bater na BD a cada request — a ação de
 * gravar invalida essa cache. Cai nos defaults se ainda não definida (ou se a
 * tabela ainda não existir).
 */
const fetchBranding = unstable_cache(
  async (): Promise<Branding> => {
    const { data, error } = await supabasePublic
      .from("site_settings")
      .select(
        "company_name, logo_url, tagline, accent, accent_soft, ga4_id, pixel_id, reservation_enabled, deposit_amount, phone, email, whatsapp, messenger, address_street, address_city, address_postal, address_country, hours, geo_lat, geo_lng",
      )
      .eq("id", 1)
      .maybeSingle();

    // Um erro LANÇA (não fica em cache); só a ausência de linha dá os
    // defaults. Antes, um erro passageiro do Supabase guardava os contactos
    // de exemplo (telefone e morada falsos) no site inteiro durante 5 min.
    if (error) throw new Error(error.message);
    if (!data) return DEFAULT_BRANDING;

    const d = DEFAULT_COMPANY;
    const phone = data.phone || d.phone;
    // Contactos: o ponto de venda principal (Página inicial) manda; o que
    // está em site_settings fica só como reserva enquanto não houver pontos.
    const { locations } = await getShowroomContent();
    return {
      companyName: data.company_name || DEFAULT_BRANDING.companyName,
      logoUrl: data.logo_url ? publicMediaUrl(data.logo_url) : null,
      tagline: data.tagline,
      accent: data.accent || DEFAULT_BRANDING.accent,
      accentSoft: data.accent_soft || DEFAULT_BRANDING.accentSoft,
      ga4Id: data.ga4_id || null,
      pixelId: data.pixel_id || null,
      reservationEnabled: data.reservation_enabled ?? false,
      depositAmount: data.deposit_amount ?? DEFAULT_BRANDING.depositAmount,
      company: companyFromPoint({
        phone,
        phoneHref: telHref(phone),
        email: data.email || d.email,
        whatsapp: (data.whatsapp || d.whatsapp).replace(/\D/g, ""),
        messenger: data.messenger || d.messenger,
        address: {
          street: data.address_street || d.address.street,
          city: data.address_city || d.address.city,
          postalCode: data.address_postal || d.address.postalCode,
          country: data.address_country || d.address.country,
        },
        hours: data.hours || d.hours,
        geo: {
          lat: data.geo_lat ?? d.geo.lat,
          lng: data.geo_lng ?? d.geo.lng,
        },
      }, locations[0]),
    };
  },
  ["site-branding"],
  { tags: ["branding"], revalidate: 300 },
);

export async function getBranding(): Promise<Branding> {
  return safely("getBranding", fetchBranding, DEFAULT_BRANDING);
}

/**
 * Nome legal, NIF e ficha de intermediário de crédito (Definições → Empresa).
 * Numa base de dados sem a 0057 (colunas por criar) usa os dados antigos do
 * código — ver LEGACY_LEGAL.
 */
const fetchLegal = unstable_cache(
  async (): Promise<LegalInfo> => {
    const { data, error } = await supabasePublic
      .from("site_settings")
      .select("legal_name, nif, credit_intermediary_url")
      .eq("id", 1)
      .maybeSingle();
    if (error) {
      if (error.code === "42703" || /legal_name|credit_intermediary_url|nif/.test(error.message)) return LEGACY_LEGAL;
      throw new Error(error.message);
    }
    return {
      legalName: data?.legal_name?.trim() || null,
      nif: data?.nif?.trim() || null,
      creditInfoUrl: data?.credit_intermediary_url?.trim() || null,
    };
  },
  ["site-legal"],
  { tags: ["branding"], revalidate: 300 },
);

/**
 * O ícone do separador do browser (Definições → Marca), já em endereço
 * público. `null` = o ícone de sempre (/icon.svg). Numa base de dados sem a
 * 0062 a coluna não existe: fica o de sempre.
 */
const fetchFavicon = unstable_cache(
  async (): Promise<string | null> => {
    const { data, error } = await supabasePublic
      .from("site_settings")
      .select("favicon_url")
      .eq("id", 1)
      .maybeSingle();
    if (error) {
      if (error.code === "42703" || /favicon_url/.test(error.message)) return null;
      throw new Error(error.message);
    }
    return data?.favicon_url ? publicMediaUrl(data.favicon_url) : null;
  },
  ["site-favicon"],
  { tags: ["branding"], revalidate: 300 },
);

export async function getFavicon(): Promise<string | null> {
  return safely("getFavicon", fetchFavicon, null);
}

export async function getLegal(): Promise<LegalInfo> {
  return safely("getLegal", fetchLegal, EMPTY_LEGAL);
}

export interface Testimonial {
  id: string;
  name: string;
  rating: number;
  body: string;
  role: string | null;
}

/** Testemunhos publicados (para a secção de confiança). */
const fetchTestimonials = cachedPublic(async () => {
  const { data, error } = await supabasePublic
    .from("testimonials")
    .select("id, name, rating, body, role")
    .eq("published", true)
    .order("position", { ascending: true })
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return data as Testimonial[];
}, "testimonials");

export async function getTestimonials(): Promise<Testimonial[]> {
  return safely("getTestimonials", fetchTestimonials, []);
}

/**
 * Viaturas publicadas marcadas para um determinado canal/portal externo.
 * Usado nos feeds de exportação (`/api/feeds/<canal>.xml`).
 */
export async function getChannelVehicles(channel: string): Promise<Vehicle[]> {
  // Só os tipos que o site vende: o link de cada anúncio tem de abrir a ficha.
  const types = await getSiteVehicleTypes();
  const { data, error } = await supabasePublic
    .from("cars")
    .select(CAR_SELECT)
    .eq("status", "published")
    .in("vehicle_type", types)
    .contains("channels", [channel])
    .order("published_at", { ascending: false, nullsFirst: false });

  if (error) {
    console.error("getChannelVehicles:", error.message);
    return [];
  }
  return mapPublicCars(data as unknown as CarWithMedia[]);
}

export async function getAllSlugs(): Promise<string[]> {
  const supabase = supabasePublic;
  const { data, error } = await supabase
    .from("cars")
    .select("slug")
    .in("status", ["published", "reserved"]);

  if (error) {
    console.error("getAllSlugs:", error.message);
    return [];
  }
  return data.map((r) => r.slug);
}
