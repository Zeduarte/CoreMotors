import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";

/**
 * A base de dados tem as funções desta versão (`has_section`)? O layout e o
 * Dashboard perguntam o mesmo em cada pedido: com `cache`, vai uma só
 * pergunta ao Supabase por página em vez de duas.
 */
export const checkBackofficeSchema = cache(async () => {
  const supabase = await createClient();
  const { error } = await supabase.rpc("has_section", { section: "dashboard" });
  return { error };
});
