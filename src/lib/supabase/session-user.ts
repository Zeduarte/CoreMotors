import type { AuthError } from "@supabase/supabase-js";

type AuthLike = {
  getUser: () => Promise<{ data: { user: { id: string } | null }; error: AuthError | null }>;
  getClaims?: () => Promise<{
    data: { claims: { sub?: string } } | null;
    error: AuthError | null;
  }>;
};

/**
 * O id do utilizador da sessão, validado. Com as chaves assimétricas do
 * Supabase (ES256), `getClaims()` verifica a assinatura do token aqui mesmo,
 * sem ir ao servidor de autenticação: poupa uma ida à rede em cada página do
 * backoffice. Sem chaves assimétricas, o próprio `getClaims()` pergunta ao
 * servidor; sem `getClaims()` (versões antigas, testes), usa-se `getUser()`.
 */
export async function sessionUserId(auth: AuthLike): Promise<{ id: string | null; error: AuthError | null }> {
  if (typeof auth.getClaims === "function") {
    const { data, error } = await auth.getClaims();
    const sub = data?.claims?.sub;
    return { id: typeof sub === "string" && sub ? sub : null, error };
  }
  const {
    data: { user },
    error,
  } = await auth.getUser();
  return { id: user?.id ?? null, error };
}
