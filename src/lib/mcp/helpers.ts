import "server-only";
import { z, type ZodRawShape } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { createClient } from "@/lib/supabase/server";
import { getAllowedVehicleTypes } from "@/lib/vehicle-context";
import { getCurrentProfile } from "@/lib/admin-queries";
import { canAccess, type Section } from "@/lib/permissions";

export type Db = Awaited<ReturnType<typeof createClient>>;

/** O cliente Supabase do utilizador do conector (o mesmo que as Server Actions usam). */
export const db = (): Promise<Db> => createClient();
export { getAllowedVehicleTypes, getCurrentProfile };

// ---- Esquemas comuns ------------------------------------------------------------

export const uuid = (what = "id") => z.string().uuid(`${what} inválido (UUID)`);
export const date = (what = "data") => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${what}: use AAAA-MM-DD`);
export const hhmm = (what = "hora") => z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, `${what}: use HH:MM`);

/** Paginação de todas as listagens: nunca devolvem mais de 100 linhas. */
export const pagination = {
  limite: z.number().int().min(1).max(100).default(25).describe("Resultados por página (1–100, por defeito 25)"),
  pagina: z.number().int().min(1).max(10000).default(1).describe("Página (começa em 1)"),
};

export function range(p: { limite: number; pagina: number }): [number, number] {
  const from = (p.pagina - 1) * p.limite;
  return [from, from + p.limite - 1];
}

export function page<T>(rows: T[], total: number | null, p: { limite: number; pagina: number }) {
  const t = total ?? rows.length;
  return {
    total: t,
    pagina: p.pagina,
    limite: p.limite,
    paginas: Math.max(1, Math.ceil(t / p.limite)),
    tem_mais: p.pagina * p.limite < t,
    resultados: rows,
  };
}

/** Pagina uma lista já calculada em memória (relatórios). */
export function pageOf<T>(rows: T[], p: { limite: number; pagina: number }) {
  const [a, b] = range(p);
  return page(rows.slice(a, b + 1), rows.length, p);
}

/** Texto seguro para `ilike`/`or` do PostgREST (como a pesquisa dos contactos). */
export function searchTerm(value: string | undefined): string {
  return (value ?? "").replace(/[,%()_\\*"]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
}

/** FormData para chamar as Server Actions que recebem formulários. */
export function fd(values: Record<string, string | number | boolean | null | undefined>): FormData {
  const out = new FormData();
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined || v === null) continue;
    if (typeof v === "boolean") {
      if (v) out.set(k, "on");
      continue;
    }
    out.set(k, String(v));
  }
  return out;
}

/** Hoje em Lisboa (AAAA-MM-DD). */
export const todayLisbon = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(new Date());

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

export const money = (n: number) => Math.round(n * 100) / 100;

// ---- Resultados -----------------------------------------------------------------

export class ToolError extends Error {}

/** Falha legível para o Claude (o texto vai para a conversa). */
export function fail(message: string): never {
  throw new ToolError(message);
}

type ActionLike = { ok: boolean; error?: string | null; message?: string | null };

/** Converte o resultado de uma Server Action: erro → falha; sucesso → dados. */
export function fromAction(res: ActionLike | void | undefined, success: string, extra?: Record<string, unknown>) {
  if (!res) return { ok: true, mensagem: success, ...extra };
  if (!res.ok) fail(res.error || "A operação foi recusada.");
  const { ok: _ok, error: _e, message, ...rest } = res as ActionLike & Record<string, unknown>;
  void _ok;
  void _e;
  return { ok: true, mensagem: message || success, ...rest, ...extra };
}

/** Recusa se o utilizador não tiver o separador (antes de ler dados). */
export async function needSection(section: Section, label: string) {
  const me = await getCurrentProfile();
  if (!me) fail("Sessão expirada. Volte a ligar o conector.");
  if (!canAccess(me.role, me.allowed_sections, section)) fail(`A sua conta não tem acesso a «${label}».`);
  return me;
}

export function check<T extends { error: { message: string } | null }>(res: T, what: string): T {
  if (res.error) fail(`Não foi possível ler ${what}: ${res.error.message}`);
  return res;
}

function isNextControlFlow(e: unknown): string | null {
  const digest = (e as { digest?: unknown })?.digest;
  if (typeof digest !== "string") return null;
  if (digest.startsWith("NEXT_REDIRECT")) return "redirect";
  if (digest.startsWith("NEXT_HTTP_ERROR_FALLBACK") || digest === "NEXT_NOT_FOUND") return "notfound";
  return null;
}

function toResult(value: unknown): CallToolResult {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return { content: [{ type: "text", text }] };
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

export interface ToolSpec<S extends ZodRawShape> {
  name: string;
  title: string;
  description: string;
  input: S;
  /** Só lê dados. */
  readOnly?: boolean;
  /** Apaga ou muda um estado crítico (venda, reserva, publicação, utilizadores…). */
  destructive?: boolean;
  /** Repetir com os mesmos dados não muda nada. */
  idempotent?: boolean;
  /** Fala com serviços externos (OLX, WhatsApp). */
  openWorld?: boolean;
  run: (args: z.objectOutputType<S, z.ZodTypeAny>) => Promise<unknown>;
}

/** Lista das ferramentas registadas (para o README e os testes). */
export const registry: { name: string; title: string; readOnly: boolean; destructive: boolean }[] = [];

export function tool<S extends ZodRawShape>(server: McpServer, spec: ToolSpec<S>): void {
  const annotations: ToolAnnotations = {
    title: spec.title,
    readOnlyHint: Boolean(spec.readOnly),
    destructiveHint: spec.readOnly ? false : Boolean(spec.destructive),
    idempotentHint: spec.readOnly ? true : Boolean(spec.idempotent),
    openWorldHint: Boolean(spec.openWorld),
  };
  if (!registry.some((t) => t.name === spec.name)) {
    registry.push({ name: spec.name, title: spec.title, readOnly: Boolean(spec.readOnly), destructive: Boolean(spec.destructive) });
  }
  const callback = async (args: z.objectOutputType<S, z.ZodTypeAny>): Promise<CallToolResult> => {
    try {
      return toResult(await spec.run(args));
    } catch (e) {
      if (e instanceof ToolError) return errorResult(e.message);
      const flow = isNextControlFlow(e);
      if (flow === "redirect") return errorResult("Sem permissão: a sua conta não tem acesso a esta área do backoffice (ou a sessão expirou).");
      if (flow === "notfound") return errorResult("Não encontrado.");
      console.error(`mcp ${spec.name}:`, e instanceof Error ? e.message : e);
      return errorResult(`Erro inesperado em ${spec.name}. Tente outra vez; se persistir, veja os registos do site.`);
    }
  };
  server.registerTool(
    spec.name,
    { title: spec.title, description: spec.description, inputSchema: spec.input, annotations },
    // O SDK infere os tipos a partir do esquema; o cast evita a inferência profunda.
    callback as never,
  );
}
