import Link from "next/link";
import { LoginForm } from "@/components/admin/LoginForm";
import { readCurrentProfile, type ProfileRead } from "@/lib/admin-queries";
import { logout } from "@/lib/actions/auth";
import { PROFILE_PROBLEM_VALUE } from "@/lib/login-problem";

export const dynamic = "force-dynamic";

/**
 * Quem tem sessão mas cujo perfil não se lê chega aqui com `?erro=perfil`
 * (antes era um ciclo de redirecionamentos). Diz-se a causa, com o código do
 * Supabase, e dá-se forma de sair ou de tentar outra vez.
 */
function ProfileProblem({ state }: { state: ProfileRead }) {
  if (state.profile) {
    return (
      <div className="card mb-4 space-y-3 p-6 text-sm text-paper/80" role="status">
        <p>O perfil já está a ser lido.</p>
        <Link href="/admin" className="btn-primary inline-flex">Entrar no backoffice</Link>
      </div>
    );
  }
  if (!state.signedIn) {
    return (
      <p className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100" role="alert">
        O servidor não reconheceu a sessão que acabou de iniciar
        {state.problem ? <> (<code>{state.problem}</code>)</> : null}. Confirme que as variáveis do
        Supabase no Netlify são do mesmo projeto e faça «Clear cache and deploy». Depois entre outra vez.
      </p>
    );
  }
  const missing = state.problem === "sem-perfil";
  return (
    <div className="card mb-4 space-y-3 p-6 text-sm text-paper/80" role="alert">
      <p className="font-semibold text-paper">Entrou, mas o backoffice não conseguiu ler o seu perfil.</p>
      {missing ? (
        <p>
          Esta conta não tem perfil na base de dados (tabela <code>profiles</code>). Se for a conta do dono,
          crie-o no Supabase → SQL Editor com <code>select public.setup_owner(&apos;email-da-conta&apos;);</code>.
          Se não, peça a um administrador que a convide em Utilizadores.
        </p>
      ) : (
        <>
          <p>
            O Supabase recusou a leitura: <code className="break-all">{state.problem}</code>
          </p>
          <p className="text-paper/60">
            Normalmente é uma migração da base de dados por aplicar (pasta <code>supabase/migrations</code>) ou
            a chave <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code> no Netlify ser de outro projeto.
          </p>
        </>
      )}
      <div className="flex flex-wrap gap-2 pt-1">
        <Link href="/admin" className="btn-primary inline-flex">Tentar outra vez</Link>
        <form action={logout}>
          <button type="submit" className="btn-ghost">Terminar sessão</button>
        </form>
      </div>
    </div>
  );
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ redirect?: string; convite?: string; erro?: string }>;
}) {
  const { redirect, convite, erro } = await searchParams;
  const problem = erro === PROFILE_PROBLEM_VALUE ? await readCurrentProfile() : null;
  // Com sessão e sem perfil, o formulário não resolve nada: só sair ou tentar outra vez.
  const showForm = !problem || !problem.signedIn;

  return (
    <main className="grid min-h-dvh place-items-center bg-ink px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <p className="text-2xl font-bold tracking-tight text-paper">
            Super<span className="text-accent">motas</span>
          </p>
          <p className="mt-2 text-sm text-paper/50">Backoffice · acesso restrito</p>
        </div>
        {convite === "ok" && (
          <p className="mb-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200" role="status">
            Palavra-passe definida. Entre com o seu nome de utilizador.
          </p>
        )}
        {problem && <ProfileProblem state={problem} />}
        {showForm && <LoginForm redirectTo={redirect ?? "/admin"} />}
      </div>
    </main>
  );
}
