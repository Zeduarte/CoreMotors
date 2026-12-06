import "server-only";
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { deleteMedia, registerMedia, reorderMedia, setCover, updateMediaAlt } from "@/lib/actions/media";
import { requireCarsAccess, requireSection } from "@/lib/guard";
import { mediaStore } from "@/lib/media-store";
import { reencodePhoto } from "@/lib/photo-optimize";
import { publicMediaUrl } from "@/lib/storage";
import { check, db, fail, fromAction, needSection, tool, uuid } from "@/lib/mcp/helpers";
import { findCar } from "@/lib/mcp/tools/viaturas";

const MAX_BYTES = 15 * 1024 * 1024;

/** Só endereços públicos por HTTPS: nada de redes internas nem do próprio servidor. */
function safeImageUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    fail("Endereço da foto inválido.");
  }
  if (u.protocol !== "https:") fail("A foto tem de estar num endereço https://.");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || isIP(host)) fail("Endereço da foto não permitido.");
  return u;
}

async function download(url: URL): Promise<Buffer> {
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15_000), headers: { Accept: "image/*" } });
  if (!res.ok) fail(`Não foi possível descarregar a foto (${res.status}).`);
  const type = res.headers.get("content-type") ?? "";
  if (!type.startsWith("image/")) fail("O endereço não é uma imagem.");
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) fail("A foto tem mais de 15 MB.");
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) fail("A foto tem mais de 15 MB.");
  return buf;
}

export function registerFotos(server: McpServer) {
  tool(server, {
    name: "listar_fotos_viatura",
    title: "Listar fotos da viatura",
    description: "Fotos e vídeos de uma viatura, pela ordem do anúncio (a capa primeiro).",
    readOnly: true,
    input: { viatura: z.string().min(2).max(80).describe("Id, slug ou matrícula") },
    run: async ({ viatura }) => {
      await needSection("carros", "Viaturas");
      const car = await findCar(viatura);
      const { data } = check(
        await (await db()).from("car_media").select("id,kind,storage_path,alt,position,is_cover,width,height").eq("car_id", car.id).order("position"),
        "as fotos",
      );
      return {
        viatura_id: car.id,
        total: data?.length ?? 0,
        fotos: (data ?? []).map((m) => ({ id: m.id, tipo: m.kind, url: publicMediaUrl(m.storage_path), capa: m.is_cover, posicao: m.position, alt: m.alt, largura: m.width, altura: m.height })),
      };
    },
  });

  tool(server, {
    name: "adicionar_fotos_viatura",
    title: "Adicionar fotos por URL",
    description: "Descarrega fotos de endereços https:// e junta-as à viatura (reduzidas como no backoffice: máx. 2400 px, JPEG). Ficam no fim; a primeira de uma viatura sem capa passa a capa.",
    openWorld: true,
    input: {
      viatura: z.string().min(2).max(80),
      urls: z.array(z.string().url()).min(1).max(10).describe("Até 10 endereços de imagens"),
      alt: z.string().max(200).optional().describe("Texto alternativo (descrição da foto)"),
    },
    run: async ({ viatura, urls, alt }) => {
      await requireSection("carros");
      const car = await findCar(viatura);
      await requireCarsAccess([car.id]);
      const store = mediaStore(await db());
      const added: { storage_path: string; kind: "image"; alt?: string; width: number; height: number }[] = [];
      const failed: string[] = [];
      for (const raw of urls) {
        try {
          const url = safeImageUrl(raw);
          const photo = await reencodePhoto(await download(url));
          const path = `${car.id}/${randomUUID()}.jpg`;
          const err = await store.upload(path, photo.data, { contentType: "image/jpeg" });
          if (err) throw new Error(err);
          added.push({ storage_path: path, kind: "image", alt, width: photo.width, height: photo.height });
        } catch (e) {
          failed.push(`${raw}: ${e instanceof Error ? e.message : "erro"}`);
        }
      }
      if (!added.length) fail(`Nenhuma foto adicionada. ${failed.join(" | ")}`);
      const res = await registerMedia(car.id, added);
      if (!res.ok) {
        await store.remove(added.map((a) => a.storage_path));
        fail(res.error ?? "Não foi possível registar as fotos.");
      }
      return { ok: true, adicionadas: added.length, falhadas: failed };
    },
  });

  tool(server, {
    name: "reordenar_fotos_viatura",
    title: "Reordenar fotos",
    description: "Define a ordem das fotos (lista completa dos ids, pela ordem desejada).",
    idempotent: true,
    input: { viatura: z.string().min(2).max(80), ids: z.array(uuid()).min(1).max(100) },
    run: async ({ viatura, ids }) => {
      const car = await findCar(viatura);
      return fromAction(await reorderMedia(car.id, ids), "Ordem das fotos guardada.");
    },
  });

  tool(server, {
    name: "definir_capa_viatura",
    title: "Definir foto de capa",
    description: "Escolhe a foto de capa do anúncio.",
    idempotent: true,
    input: { viatura: z.string().min(2).max(80), foto_id: uuid("foto_id") },
    run: async ({ viatura, foto_id }) => {
      const car = await findCar(viatura);
      return fromAction(await setCover(car.id, foto_id), "Capa definida.");
    },
  });

  tool(server, {
    name: "editar_texto_foto",
    title: "Editar texto alternativo da foto",
    description: "Muda a descrição (texto alternativo) de uma foto.",
    idempotent: true,
    input: { foto_id: uuid("foto_id"), alt: z.string().max(200) },
    run: async ({ foto_id, alt }) => fromAction(await updateMediaAlt(foto_id, alt), "Texto da foto guardado."),
  });

  tool(server, {
    name: "remover_foto_viatura",
    title: "Remover foto",
    description: "Apaga uma foto da viatura (e o ficheiro). Irreversível.",
    destructive: true,
    input: { viatura: z.string().min(2).max(80), foto_id: uuid("foto_id") },
    run: async ({ viatura, foto_id }) => {
      const car = await findCar(viatura);
      return fromAction(await deleteMedia(car.id, foto_id), "Foto removida.");
    },
  });
}
