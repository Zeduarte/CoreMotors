import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

/**
 * A sessão de quem usa o Claude (conector MCP), durante um pedido a `/mcp`.
 *
 * O backoffice lê a sessão dos cookies (`@/lib/supabase/server`). Os pedidos
 * do Claude não trazem cookies: trazem um token OAuth que guarda a sessão
 * Supabase do utilizador que autorizou o conector. Enquanto o pedido corre,
 * `createClient()` devolve um cliente com essa sessão — e as Server Actions
 * (regras, RLS, permissões por separador, OLX, cache do site) funcionam
 * exatamente como no backoffice, em nome desse utilizador.
 *
 * Fora de um pedido do MCP não há contexto e nada muda.
 */

type McpClient = ReturnType<typeof createSupabaseClient<Database>>;

interface McpContext {
  client: McpClient;
}

const storage = new AsyncLocalStorage<McpContext>();

/** O cliente Supabase do utilizador do MCP, se este pedido for do MCP. */
export function mcpSupabaseClient(): McpClient | null {
  return storage.getStore()?.client ?? null;
}

/**
 * Cliente Supabase com a sessão de um utilizador (só o token de acesso).
 * Sem refresh: o token chega válido (o servidor MCP recusa os que estão quase
 * a expirar, e o Claude renova-os pelo OAuth).
 */
export function clientForAccessToken(accessToken: string, expiresAt: number): McpClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  const key = "mcp-session";
  const session = JSON.stringify({
    access_token: accessToken,
    refresh_token: "",
    token_type: "bearer",
    expires_at: expiresAt,
    expires_in: Math.max(0, expiresAt - Math.floor(Date.now() / 1000)),
  });
  const memory = new Map<string, string>([[key, session]]);
  return createSupabaseClient<Database>(url, anon, {
    auth: {
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: key,
      storage: {
        getItem: (k) => memory.get(k) ?? null,
        setItem: (k, v) => void memory.set(k, v),
        removeItem: (k) => void memory.delete(k),
      },
    },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

/** Corre `fn` em nome do utilizador dono do token. */
export function runAsMcpUser<T>(accessToken: string, expiresAt: number, fn: () => Promise<T>): Promise<T> {
  return storage.run({ client: clientForAccessToken(accessToken, expiresAt) }, fn);
}
