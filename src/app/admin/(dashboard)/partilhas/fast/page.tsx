import { requireSection } from "@/lib/guard";
import { FastSharesPanel } from "@/components/admin/FastSharesPanel";
// A versão da extensão Fast que vai com este site (a do ZIP para descarregar).
import fastManifest from "../../../../../../extension-fast/manifest.json";

export const dynamic = "force-dynamic";

/**
 * Partilhas → Fast: guardar o anúncio (link, nome, valor, carro ou mota),
 * escolher quantos grupos de cada vez e «Partilhar». A extensão «CoreMotors
 * Partilhas Fast» faz os cliques; cada execução fica no histórico.
 */
export default async function PartilhasFastPage() {
  const me = await requireSection("partilhas");
  return (
    <FastSharesPanel
      userId={me.id}
      extensionZip="/extensao/coremotors-partilhas-fast.zip"
      extensionVersion={fastManifest.version}
    />
  );
}
