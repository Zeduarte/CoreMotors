import { requireSection } from "@/lib/guard";

export const dynamic = "force-dynamic";

/** Partilhas no Facebook (modo Fast). */
export default async function PartilhasLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  await requireSection("partilhas");
  return (
    <>
      <div className="mb-4">
        <h1 className="text-2xl font-bold text-paper">Partilhas</h1>
        <p className="mt-1 text-sm text-paper/50">
          Partilhe os seus anúncios nos grupos do Facebook, grupo a grupo, a
          partir do seu Chrome.
        </p>
      </div>
      {children}
    </>
  );
}
