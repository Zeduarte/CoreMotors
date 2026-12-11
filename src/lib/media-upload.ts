import type { SupabaseClient } from "@supabase/supabase-js";
import { getUploadTargets } from "@/lib/actions/upload";
import { MEDIA_BUCKET, MEDIA_CACHE_CONTROL } from "@/lib/storage";

/**
 * Carrega ficheiros a partir do browser (backoffice), para o Supabase ou para
 * o Cloudflare R2 — o servidor diz qual (`getUploadTargets`). Devolve o
 * caminho guardado de cada ficheiro, pela mesma ordem (null nos que falharam).
 */

export type UploadScope = { scope: "car"; carId: string } | { scope: "branding" };

const EXT_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
  gif: "image/gif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
};

export function fileExt(name: string): string {
  const e = name.split(".").pop()?.toLowerCase() ?? "";
  return /^[a-z0-9]{2,5}$/.test(e) ? e : "bin";
}

function fileType(file: File): string {
  return file.type || EXT_TYPES[fileExt(file.name)] || "application/octet-stream";
}

export interface R2Failure {
  /** Ficheiros que o browser nem conseguiu enviar (sem resposta do R2). */
  blocked: number;
  /** O código com que o R2 recusou um ficheiro (ex.: 403), se recusou. */
  status: number | null;
}

/**
 * Porque é que as fotos não chegaram ao Cloudflare R2, dito a quem as carrega
 * (sem isto só aparecia «Falha ao carregar», e o servidor não vê nada: o envio
 * é do browser direto para o R2). Sem falhas, não há mensagem.
 */
export function r2UploadError(fail: R2Failure, origin: string): string | undefined {
  const test = "Em Gestão, «Testar ligação» mostra o que falta.";
  if (fail.status !== null)
    return `O Cloudflare R2 recusou as fotos (erro ${fail.status}). Confirme no Netlify as chaves e o nome do bucket do R2. ${test}`;
  if (fail.blocked)
    return `Não foi possível enviar as fotos para o Cloudflare R2. Normalmente falta, no bucket, a regra CORS para ${origin}. ${test}`;
  return undefined;
}

const siteOrigin = () => (typeof window !== "undefined" ? window.location.origin : "este site");

export async function uploadMediaFiles(
  supabase: SupabaseClient,
  files: File[],
  where: UploadScope,
): Promise<{ paths: (string | null)[]; error?: string }> {
  if (!files.length) return { paths: [] };
  const res = await getUploadTargets({
    ...where,
    files: files.map((f) => ({ ext: fileExt(f.name), contentType: fileType(f) })),
  });
  if (!res.ok) return { paths: files.map(() => null), error: res.error };

  if (res.mode === "r2") {
    const fail: R2Failure = { blocked: 0, status: null };
    const paths = await Promise.all(
      files.map(async (file, i) => {
        const t = res.targets[i]!;
        try {
          const put = await fetch(t.url, { method: "PUT", body: file, headers: { ...t.headers, "Content-Type": fileType(file) } });
          if (put.ok) return t.path;
          fail.status = put.status;
          return null;
        } catch {
          // O browser não diz porquê (pode ser a regra CORS do bucket ou a rede).
          fail.blocked++;
          return null;
        }
      }),
    );
    return { paths, error: r2UploadError(fail, siteOrigin()) };
  }

  // Supabase: o browser carrega com a sessão (as regras do bucket decidem).
  const folder = where.scope === "car" ? where.carId : "branding";
  const paths = await Promise.all(
    files.map(async (file) => {
      const path = `${folder}/${crypto.randomUUID()}.${fileExt(file.name)}`;
      const { error } = await supabase.storage
        .from(MEDIA_BUCKET)
        .upload(path, file, { cacheControl: MEDIA_CACHE_CONTROL, upsert: false });
      return error ? null : path;
    }),
  );
  return { paths };
}
