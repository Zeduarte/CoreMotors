import { redirect } from "next/navigation";
import { PROFILE_PROBLEM_LOGIN } from "@/lib/login-problem";
import { getCurrentProfile } from "@/lib/admin-queries";
import { canAccess } from "@/lib/permissions";
import { getTaskBoard } from "@/lib/tasks";
import { TasksBoard } from "@/components/admin/TasksBoard";

export const dynamic = "force-dynamic";

/**
 * Tarefas, à maneira do Google Tasks: uma coluna por lista, com a equipa
 * (responsável), as viaturas e as tarefas que se repetem.
 */
export default async function TarefasPage() {
  const me = await getCurrentProfile();
  if (!me) redirect(PROFILE_PROBLEM_LOGIN);
  const board = await getTaskBoard(me.id);
  // A etiqueta da viatura abre a ficha onde a pessoa tem acesso.
  const carHref = canAccess(me.role, me.allowed_sections, "carros")
    ? "/admin/carros/"
    : canAccess(me.role, me.allowed_sections, "oficina")
      ? "/admin/oficina/"
      : null;

  if (board.missingTable) {
    return (
      <p role="alert" className="card p-4 text-sm text-amber-300">
        Falta aplicar a migração <code>0064_tarefas.sql</code> no Supabase.
      </p>
    );
  }
  return <TasksBoard initial={board} me={me.id} carHref={carHref} />;
}
