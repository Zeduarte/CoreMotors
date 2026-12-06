import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readOlxAdverts } from "@/lib/actions/olx-adverts";
import { refreshOlxStats, syncOlxNow } from "@/lib/actions/olx";
import { expireReservationsNow, requeueNotification, retryNotifications } from "@/lib/actions/operations";
import { createAdminClient } from "@/lib/supabase/admin";
import { olxConfigured } from "@/lib/olx/client";
import { mediaStorage } from "@/lib/storage";
import { CHANNELS } from "@/lib/schemas";
import { check, db, fd, fromAction, getCurrentProfile, needSection, page, pagination, range, tool, uuid } from "@/lib/mcp/helpers";

export function registerIntegracoes(server: McpServer) {
  tool(server, {
    name: "listar_integracoes",
    title: "Listar integrações e estado",
    description:
      "Estado das integrações: OLX (ligação e sincronização), WhatsApp, armazenamento das fotos, avisos (notificações), Google Analytics/Meta Pixel e feeds dos portais. Nunca mostra chaves.",
    readOnly: true,
    input: {},
    run: async () => {
      const me = await needSection("integracoes", "Integrações");
      const supabase = await db();
      // Só o estado (ligado/não), lido com a chave de serviço: as tabelas de
      // ligação guardam tokens e não têm leitura para a equipa.
      const admin = createAdminClient();
      const [olx, wa, listings, pendingJobs, failedJobs, settings, secrets] = await Promise.all([
        admin ? admin.from("olx_connection").select("olx_user_name,expires_at,connected_at,updated_at").eq("id", 1).maybeSingle() : Promise.resolve({ data: null }),
        admin ? admin.from("whatsapp_connection").select("display_phone_number,verified_name,token_expires_at,connected_at,register_warning").eq("id", 1).maybeSingle() : Promise.resolve({ data: null }),
        supabase.from("channel_listings").select("channel,status,sync_state"),
        supabase.from("notification_jobs").select("id", { count: "exact", head: true }).is("delivered_at", null).is("cancelled_at", null),
        supabase.from("notification_jobs").select("id", { count: "exact", head: true }).is("delivered_at", null).is("cancelled_at", null).not("last_error", "is", null),
        supabase.from("site_settings").select("ga4_id,pixel_id,reservation_enabled").eq("id", 1).maybeSingle(),
        me.role === "admin" ? supabase.from("integration_secrets").select("data").eq("id", 1).maybeSingle() : Promise.resolve({ data: null }),
      ]);
      const perChannel: Record<string, Record<string, number>> = {};
      for (const l of listings.data ?? []) {
        const c = (perChannel[l.channel] ??= {});
        c[`estado_${l.status}`] = (c[`estado_${l.status}`] ?? 0) + 1;
        c[`sync_${l.sync_state}`] = (c[`sync_${l.sync_state}`] ?? 0) + 1;
      }
      const secretKeys = secrets.data?.data ? Object.entries(secrets.data.data as Record<string, unknown>).map(([k, v]) => ({ chave: k, configurada: Boolean(v) })) : undefined;
      return {
        olx: {
          app_configurada: olxConfigured(),
          ligado: Boolean(olx.data),
          conta: olx.data?.olx_user_name ?? null,
          token_expira_em: olx.data?.expires_at ?? null,
          anuncios: perChannel.olx ?? {},
        },
        whatsapp: wa.data
          ? { ligado: true, numero: wa.data.display_phone_number, nome: wa.data.verified_name, token_expira_em: wa.data.token_expires_at, aviso: wa.data.register_warning }
          : { ligado: false },
        fotos: { armazenamento: mediaStorage() },
        avisos: { por_enviar: pendingJobs.count ?? null, com_erro: failedJobs.count ?? null },
        marketing: {
          google_analytics: Boolean(settings.data?.ga4_id),
          meta_pixel: Boolean(settings.data?.pixel_id),
          reservas_online: settings.data?.reservation_enabled ?? null,
        },
        portais: CHANNELS.map((c) => ({ id: c.id, nome: c.label, disponivel: c.available, feed: `/api/feeds/${c.id}`, anuncios: perChannel[c.id] ?? {} })),
        segredos: secretKeys ?? "só o administrador vê",
        fora_de_ambito: "Partilha em grupos do Facebook (a Meta não permite publicar em grupos por API).",
      };
    },
  });

  tool(server, {
    name: "sincronizar_integracao",
    title: "Sincronizar integração",
    description:
      "Força agora uma sincronização: olx (envia os anúncios pendentes), estatisticas_olx, anuncios_olx (lê os anúncios da conta), avisos (envia notificações por enviar — admin), reservas (expira as reservas vencidas — admin).",
    openWorld: true,
    input: { integracao: z.enum(["olx", "estatisticas_olx", "anuncios_olx", "avisos", "reservas"]) },
    run: async ({ integracao }) => {
      switch (integracao) {
        case "olx":
          return fromAction(await syncOlxNow(), "Sincronização feita.");
        case "estatisticas_olx":
          return fromAction(await refreshOlxStats(), "Estatísticas atualizadas.");
        case "anuncios_olx":
          return fromAction(await readOlxAdverts(), "Anúncios lidos.");
        case "avisos":
          return fromAction((await retryNotifications()) as never, "Avisos processados.");
        case "reservas":
          return fromAction(await expireReservationsNow(), "Reservas vencidas expiradas.");
      }
    },
  });

  tool(server, {
    name: "erros_sincronizacao",
    title: "Erros de sincronização",
    description: "Registo de erros: anúncios dos portais com erro (com a mensagem) e avisos que não foram entregues.",
    readOnly: true,
    input: { tipo: z.enum(["anuncios", "avisos"]).default("anuncios"), ...pagination },
    run: async (a) => {
      const supabase = await db();
      const [from, to] = range(a);
      if (a.tipo === "anuncios") {
        await needSection("carros", "Viaturas");
        const { data, count } = check(
          await supabase
            .from("channel_listings")
            .select("id,car_id,channel,status,sync_state,last_error,attempts,last_synced_at,updated_at,cars(make,model,license_plate)", { count: "exact" })
            .or("status.eq.error,sync_state.eq.error,last_error.not.is.null")
            .order("updated_at", { ascending: false })
            .range(from, to),
          "os erros dos anúncios",
        );
        return page(data ?? [], count, a);
      }
      await needSection("integracoes", "Integrações");
      const { data, count } = check(
        await supabase
          .from("notification_jobs")
          .select("id,channel,event,attempts,last_error,next_attempt_at,created_at", { count: "exact" })
          .is("delivered_at", null)
          .is("cancelled_at", null)
          .not("last_error", "is", null)
          .order("created_at", { ascending: false })
          .range(from, to),
        "os avisos com erro",
      );
      return page(data ?? [], count, a);
    },
  });

  tool(server, {
    name: "reenviar_aviso",
    title: "Reenviar aviso",
    description: "Volta a pôr na fila um aviso que falhou (só administradores).",
    input: { id: uuid() },
    run: async ({ id }) => {
      const me = await getCurrentProfile();
      if (me?.role !== "admin") return fromAction({ ok: false, error: "Apenas administradores." }, "");
      return fromAction(await requeueNotification(fd({ id })), "Aviso de novo na fila.");
    },
  });
}
