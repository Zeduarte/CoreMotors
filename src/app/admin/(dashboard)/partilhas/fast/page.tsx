import { requireSection } from "@/lib/guard";
import { FastSharesPanel } from "@/components/admin/FastSharesPanel";
import { getAllowedVehicleTypes } from "@/lib/vehicle-context";
// A versão da extensão Fast que vai com este site (a do ZIP para descarregar).
import fastManifest from "../../../../../../extension-fast/manifest.json";

export const dynamic = "force-dynamic";

/**
 * Partilhas → Fast: guardar o anúncio (link, nome, valor, carro ou mota),
 * escolher quantos grupos de cada vez e «Partilhar». A extensão «CoreMotors
 * Partilhas Fast» faz os cliques; cada execução fica no histórico. Também
 * procura e adere a grupos novos e corre horários.
 */
type SearchParams = Promise<{ auto?: string; remoto?: string }>;

const UUID = /^[0-9a-f-]{36}$/i;

export default async function PartilhasFastPage({ searchParams }: { searchParams: SearchParams }) {
  const me = await requireSection("partilhas");
  // ?auto=<id>: a extensão abriu a página à hora de um horário.
  // ?remoto=<id>: abriu-a por causa de um pedido «Partilhar remotamente».
  const { auto, remoto } = await searchParams;
  // Num site só de carros (ou só de motas), os anúncios são só desse tipo.
  const vehicleTypes = await getAllowedVehicleTypes();
  return (
    <FastSharesPanel
      userId={me.id}
      extensionZip="/extensao/coremotors-partilhas-fast.zip"
      extensionVersion={fastManifest.version}
      autoId={auto && UUID.test(auto) ? auto : null}
      remoteId={remoto && UUID.test(remoto) ? remoto : null}
      vehicleTypes={vehicleTypes}
    />
  );
}
