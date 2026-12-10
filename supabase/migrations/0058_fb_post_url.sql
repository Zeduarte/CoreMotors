-- 0058 · Partilhas no Facebook: o link de cada publicação
--
-- Quando o Facebook mostra o link da publicação no grupo (o aviso «Ver
-- publicação» depois de Publicar), a extensão guarda-o com a tentativa: no
-- histórico das Partilhas passa a haver «Ver publicação» em cada uma.
-- Publicações à espera de aprovação dos administradores do grupo ainda não
-- têm link.
--
-- Idempotente: pode correr-se mais de uma vez. Aplicar no Supabase → SQL Editor.

alter table public.fb_share_attempts
  add column if not exists post_url text
  check (post_url is null or (length(post_url) <= 500 and post_url ~ '^https://(www|web|m)\.facebook\.com/'));
