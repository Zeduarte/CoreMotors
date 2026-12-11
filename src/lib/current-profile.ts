import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { sessionUserId } from "@/lib/supabase/session-user";
import type { ProfileRow } from "@/lib/supabase/database.types";

export interface ProfileRead {
  /** O Supabase reconheceu a sessão. */
  signedIn: boolean;
  profile: ProfileRow | null;
  /**
   * Porque não há perfil: o código e a mensagem do Supabase, `sem-perfil` (a
   * conta não tem linha em `profiles`) ou o código do erro de sessão. Nunca o
   * email nem o nome.
   */
  problem: string | null;
}

/**
 * O perfil do utilizador autenticado e, se não houver, porquê. O erro da
 * leitura vai para os logs: engolido, uma sessão sem perfil legível parecia
 * «sem sessão» e o backoffice entrava num ciclo de redirecionamentos.
 */
// `cache`: o layout, a página e as permissões pedem o perfil várias vezes no
// mesmo pedido; assim lê-se uma só vez.
export const readCurrentProfile = cache(async (): Promise<ProfileRead> => {
  const supabase = await createClient();
  const { id: userId, error: authError } = await sessionUserId(supabase.auth);
  if (!userId) {
    const problem = authError ? String(authError.code ?? authError.status ?? "sessao") : null;
    return { signedIn: false, profile: null, problem };
  }
  const { data, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", userId)
    .maybeSingle();
  if (error) {
    const problem = `${error.code ?? "sem código"}: ${error.message ?? ""}`.trim();
    console.warn(`perfil: o Supabase recusou a leitura (${problem})`);
    return { signedIn: true, profile: null, problem };
  }
  if (!data) {
    console.warn("perfil: a conta tem sessão mas não tem perfil (profiles)");
    return { signedIn: true, profile: null, problem: "sem-perfil" };
  }
  return { signedIn: true, profile: data, problem: null };
});
