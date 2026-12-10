import { requireSection } from "@/lib/guard";
import { SharesTabs } from "@/components/admin/SharesTabs";

export const dynamic = "force-dynamic";

/** Partilhas no Facebook: o modo «Low» (a fila completa) e o modo «Fast». */
export default async function PartilhasLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  await requireSection("partilhas");
  return (
    <>
      <div className="mb-4">
        <h1 className="text-2xl font-bold text-paper">Partilhas</h1>
        <p className="mt-1 text-sm text-paper/50">
          Partilhe os seus anúncios nos grupos do Facebook, grupo a grupo, a partir do seu Chrome.
        </p>
      </div>
      <SharesTabs />
      {children}
    </>
  );
}
