"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { internalEmail, isUsername } from "@/lib/usernames";

export interface AuthState {
  error?: string;
}

const WRONG_CREDENTIALS = "Nome de utilizador ou palavra-passe incorretos.";

/**
 * O site não consegue usar a chave secreta do Supabase: sem ela não encontra a
 * conta pelo nome e o Supabase recusa como se a palavra-passe estivesse errada.
 * Diz-se o problema de configuração em vez de «incorretos» (não revela se o
 * nome existe: acontece com qualquer nome).
 */
const SERVICE_KEY_PROBLEM =
  "O site não consegue confirmar o nome de utilizador: a chave secreta do Supabase (SUPABASE_SERVICE_ROLE_KEY) " +
  "falta ou está errada nas variáveis do Netlify. Corrija-a (com o âmbito Functions) e faça um deploy novo.";

/** O Supabase recusou a chave pública do site (401 ao próprio login). */
const ANON_KEY_PROBLEM =
  "A chave pública do Supabase (NEXT_PUBLIC_SUPABASE_ANON_KEY) está errada ou é de outro projeto. " +
  "Corrija-a nas variáveis do Netlify e faça um deploy novo.";

/**
 * A mensagem para cada recusa do Supabase Auth. Decide-se pelo código e pelo
 * estado HTTP, nunca pelo texto do erro: esse texto não se mostra nem se regista,
 * porque pode trazer o email ou outros dados de quem tentou entrar.
 */
function loginErrorMessage(error: { code?: string; status?: number }): string {
  switch (error.code) {
    case "invalid_credentials":
      return WRONG_CREDENTIALS;
    case "email_not_confirmed":
      return "Esta conta ainda não está ativa. Peça um link de acesso ao administrador.";
    case "user_banned":
      return "O acesso desta conta está suspenso. Fale com o administrador.";
  }
  if (error.status === 401) return ANON_KEY_PROBLEM;
  if (error.status === 429) {
    return "Demasiadas tentativas seguidas. Aguarde alguns minutos e tente outra vez.";
  }
  if (error.status && error.status >= 500) {
    return "O serviço de autenticação não está disponível. Tente daqui a pouco.";
  }
  return WRONG_CREDENTIALS;
}

/**
 * O email de Auth de um nome de utilizador. As contas antigas (o dono
 * incluído) mantêm o email real, por isso pergunta-se à BD (`login_email`, só
 * com a chave de serviço). Sem resposta, usa-se o email interno das contas
 * novas: um nome que não existe dá o mesmo «incorretos» que uma palavra-passe
 * errada, sem dizer qual das duas falhou.
 */
async function loginEmailFor(username: string): Promise<{ email: string; keyProblem: boolean }> {
  const fallback = (keyProblem: boolean) => ({ email: internalEmail(username), keyProblem });
  const admin = createAdminClient();
  if (!admin) {
    console.warn("login: o servidor não tem SUPABASE_SERVICE_ROLE_KEY (nome não resolvido)");
    return fallback(true);
  }
  try {
    const { data, error } = await admin.rpc("login_email", { p_username: username });
    if (error) {
      console.warn(`login: nome não resolvido (${error.code ?? "sem código"}); confirme SUPABASE_SERVICE_ROLE_KEY`);
      return fallback(true);
    }
    if (typeof data === "string" && data) return { email: data, keyProblem: false };
  } catch {
    console.warn("login: nome não resolvido (sem ligação)");
  }
  return fallback(false);
}

/** Login com nome de utilizador + palavra-passe via Supabase Auth. */
export async function login(
  _prev: AuthState,
  formData: FormData,
): Promise<AuthState> {
  const username = String(formData.get("username") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const redirectTo = String(formData.get("redirect") ?? "/admin");

  if (!username || !password) {
    return { error: "Preencha o nome de utilizador e a palavra-passe." };
  }
  // Um email, espaços ou acentos nunca são um nome válido: nem se pergunta.
  if (!isUsername(username)) return { error: WRONG_CREDENTIALS };

  const { email, keyProblem } = await loginEmailFor(username);
  const supabase = await createClient();
  let error: { code?: string; status?: number } | null;
  try {
    ({ error } = await supabase.auth.signInWithPassword({ email, password }));
  } catch {
    // Sem resposta do Supabase (rede, DNS, tempo esgotado): não é a palavra-passe.
    console.warn("login: sem ligação ao serviço de autenticação");
    return {
      error: "Não foi possível contactar o serviço de autenticação. Verifique a ligação e tente outra vez.",
    };
  }

  if (error) {
    // Só o código, para diagnóstico: nunca o nome, o email nem o texto do erro.
    console.warn(`login: recusado (${error.code ?? error.status ?? "sem código"})`);
    // Sem a chave, a conta não foi encontrada pelo nome: o «incorretos» seria enganador.
    if (keyProblem && error.code === "invalid_credentials") return { error: SERVICE_KEY_PROBLEM };
    return { error: loginErrorMessage(error) };
  }

  // Fora do try: o redirect do Next funciona lançando uma exceção.
  redirect(adminRedirect(redirectTo));
}

/**
 * Para onde ir depois do login: só caminhos do backoffice (com ou sem
 * pesquisa) — nada de //outro-site, nem `/admin/../inventario`, que o browser
 * resolvia para fora do backoffice. O caminho é normalizado antes de se ver.
 */
function adminRedirect(target: string): string {
  if (!target.startsWith("/") || target.startsWith("//") || target.includes("\\")) return "/admin";
  let url: URL;
  try {
    url = new URL(target, "http://x");
  } catch {
    return "/admin";
  }
  if (url.origin !== "http://x") return "/admin";
  const path = url.pathname;
  if (path !== "/admin" && !path.startsWith("/admin/")) return "/admin";
  return `${path}${url.search}`;
}

/** Termina a sessão e volta ao login. */
export async function logout() {
  const supabase = await createClient();
  // Só esta sessão: por defeito o Supabase termina-as em todos os dispositivos.
  await supabase.auth.signOut({ scope: "local" });
  redirect("/admin/login");
}
