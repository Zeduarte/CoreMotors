/**
 * Partilhas no Facebook: regras comuns (sem React nem base de dados) usadas
 * pelo modo Fast: estados das partilhas, nomes e chaves dos grupos, o tipo de
 * grupo pelo nome e a versão da extensão.
 */
import type { FbShareStatus } from "@/lib/supabase/database.types";

/** O que a extensão devolve de cada tentativa (mais «attention», que não se grava). */
export type ShareResultStatus = Exclude<FbShareStatus, "reset"> | "attention";

export const STATUS_LABEL: Record<FbShareStatus, string> = {
  confirmed: "Publicado",
  pending: "À espera de aprovação",
  uncertain: "Por confirmar",
  rate_limited: "Limite do Facebook",
  failed: "Não submetido",
  reset: "Desbloqueado",
};

/** Sem acentos, minúsculas, espaços simples: para comparar nomes. */
export function normalizeName(value: string): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLocaleLowerCase("pt-PT")
    .replace(/\s+/g, " ")
    .trim();
}

const AUTO = /\b(automoveis?|automobil\w*|carros?|veiculos?|viaturas?|carrinhas?|auto\w*)\b/;
const MOTO = /\b(motas?|motos?|motorizadas?|motocicletas?|scooters?|quads?|motards?|enduro|mx)\b/;
const MARKET =
  /\b(market\s*place|marketplace|classificados?|anuncios?|compra\s*(e|&|\/)?\s*venda|vendas?\s*(e|&)?\s*trocas?|vendas?|usados?)\b/;

// Compra e venda, mas de outras coisas («Venda de Bilhetes» passava só por ter «venda»).
const OTHER_GOODS =
  /\b(bilhet\w*|tickets?|reticket|imoveis|imobiliari\w*|apartamentos?|arrendamentos?|empregos?|roupas?|animais)\b/;
const PARTS = /\b(pecas|desmanche|sucata|acessorios)\b/;
const CLASSIC = /\b(classicos?|vintage|antigos?)\b/;

/** O tipo de grupo, pelo nome: para filtrar a lista e mudar muitos de uma vez. */
export type GroupCategory = "carros" | "motas" | "carros_motas" | "vendas" | "pecas" | "classicos" | "outros" | "sem_tipo";

/**
 * Um só tipo por grupo, pela leitura do nome: primeiro
 * o que o põe de parte (outros artigos, peças, clássicos), depois as viaturas,
 * depois a compra e venda em geral.
 */
export function groupCategory(name: string): GroupCategory {
  const n = normalizeName(name);
  if (OTHER_GOODS.test(n)) return "outros";
  if (PARTS.test(n)) return "pecas";
  if (CLASSIC.test(n)) return "classicos";
  const auto = AUTO.test(n);
  const moto = MOTO.test(n);
  if (auto && moto) return "carros_motas";
  if (moto) return "motas";
  if (auto) return "carros";
  if (MARKET.test(n)) return "vendas";
  return "sem_tipo";
}

/** A chave de um grupo acrescentado à mão (sem endereço). */
export function manualGroupKey(name: string): string {
  return `nome:${normalizeName(name)}`.slice(0, 220);
}

/** A chave de um grupo pelo endereço: /groups/<id ou nome curto>/. */
export function groupKeyFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (!/(^|\.)facebook\.com$/i.test(u.hostname)) return null;
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts[0] !== "groups" || !parts[1]) return null;
    if (["joins", "discover", "create", "feed"].includes(parts[1])) return null;
    return parts[1].slice(0, 220);
  } catch {
    return null;
  }
}

/** Um link de anúncio que a extensão pode abrir (só do Facebook). */
export function isFacebookUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && /(^|\.)facebook\.com$/i.test(u.hostname);
  } catch {
    return false;
  }
}

/**
 * A extensão instalada (`installed`, ex. "1.0.2") é mais antiga do que a
 * publicada com o site (`latest`)? Compara número a número; uma versão que
 * não se consegue ler não conta como antiga (não se pede uma atualização à toa).
 */
export function isOlderVersion(installed: string, latest: string): boolean {
  const parse = (v: string) => (/^\d+(\.\d+){0,3}$/.test(String(v ?? "").trim()) ? String(v).trim().split(".").map(Number) : null);
  const a = parse(installed);
  const b = parse(latest);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}
