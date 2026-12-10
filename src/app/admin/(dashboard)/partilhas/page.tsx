import { requireSection } from "@/lib/guard";
import { getSharesData } from "@/lib/fb-shares-queries";
import { SharesPanel } from "@/components/admin/SharesPanel";
// A versão da extensão que vai com este site (a do ZIP para descarregar):
// a página avisa quem tiver uma mais antiga instalada no Chrome.
import extensionManifest from "../../../../../extension/manifest.json";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ conta?: string; auto?: string }>;

/**
 * Partilhas no Facebook: cada utilizador tem as suas contas do Facebook (um
 * separador por conta, com o nome que escolher), os grupos de cada uma e os
 * anúncios a partilhar. Os cliques no Facebook são feitos pela extensão
 * «CoreMotors Partilhas» no Chrome de quem está a usar a página.
 */
export default async function PartilhasPage({ searchParams }: { searchParams: SearchParams }) {
  await requireSection("partilhas");
  const { conta, auto } = await searchParams;
  const data = await getSharesData(conta);

  return (
    <>
      <p className="mb-6 text-sm text-paper/50">
        Modo completo: cada conta do Facebook tem os seus grupos, categorias e horários; só você vê as suas contas e o seu
        histórico.
      </p>

      {data.missingTables ? (
        <p role="alert" className="card p-4 text-sm text-amber-300">
          Falta aplicar a migração <code>0052_facebook_shares.sql</code> no Supabase.
        </p>
      ) : (
        <SharesPanel
          key={data.account?.id ?? "sem-conta"}
          accounts={data.accounts}
          account={data.account}
          groups={data.groups}
          ads={data.ads}
          attempts={data.attempts}
          cars={data.cars}
          extensionZip="/extensao/coremotors-partilhas.zip"
          extensionVersion={extensionManifest.version}
          categories={data.categories}
          joins={data.joins}
          schedules={data.schedules}
          missingDiscovery={data.missingDiscovery}
          missingPostLinks={data.missingPostLinks}
          autoScheduleId={auto && /^[0-9a-f-]{36}$/i.test(auto) ? auto : null}
        />
      )}
    </>
  );
}
