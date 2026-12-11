import "server-only";
import { createClient } from "@/lib/supabase/server";
import { DEFAULT_IUC_2027_MONTH, type Iuc2027Month } from "@/lib/vehicle-deadlines";

/** O mês em que a empresa paga o IUC em 2027. Sem a migração 0061: outubro. */
export async function getIuc2027Month(): Promise<Iuc2027Month> {
  const db = await createClient();
  const { data } = await db.from("notification_settings").select("iuc_2027_month").eq("id", 1).maybeSingle();
  return data?.iuc_2027_month === 7 ? 7 : DEFAULT_IUC_2027_MONTH;
}
