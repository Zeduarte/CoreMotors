import { getActiveVehicleTypes, getAllowedVehicleTypes, getSiteVehicleTypes } from "@/lib/vehicle-context";
import { SiteTypeNotice } from "@/components/admin/SiteTypeNotice";
import { requireSection } from "@/lib/guard";
import { getShowroomContent } from "@/lib/showroom-queries";
import Link from "next/link";
import { CarForm } from "@/components/admin/CarForm";
import { getOlxFieldsForForm } from "@/lib/olx/field-queries";
import { getBadges } from "@/lib/queries";
import { getIuc2027Month } from "@/lib/deadline-queries";

export const dynamic = "force-dynamic";

export default async function NewCarPage({
  searchParams,
}: {
  searchParams: Promise<{ tipo?: string }>;
}) {
  const me = await requireSection("carros");
  // O tipo escolhe-se no próprio formulário. Vem já escolhido se o link o
  // disser (`?tipo=motas`) ou se o utilizador só puder gerir um tipo.
  // Só os tipos que o site vende (Definições → Tipo de site).
  const [{ tipo }, allowedTypes, mine, siteTypes] = await Promise.all([
    searchParams,
    getActiveVehicleTypes(),
    getAllowedVehicleTypes(),
    getSiteVehicleTypes(),
  ]);
  const selected = tipo === "motas" ? "motorcycle" : tipo === "carros" ? "car" : null;
  const vehicleType = selected && allowedTypes.includes(selected)
    ? selected
    : allowedTypes.length === 1 ? allowedTypes[0]! : null;
  const [showroom, olxFields, badgeOptions, iuc2027Month] = await Promise.all([getShowroomContent(), getOlxFieldsForForm(), getBadges(), getIuc2027Month()]);
  return (
    <>
      <div className="mb-6">
        <Link
          href="/admin/carros"
          className="text-sm text-paper/50 hover:text-paper"
        >
          ← Viaturas
        </Link>
        <h1 className="mt-2 text-2xl font-bold text-paper">Nova viatura</h1>
        <p className="mt-1 text-sm text-paper/50">
          {allowedTypes.length > 1
            ? "Escolha primeiro se pretende anunciar um carro ou uma mota. "
            : ""}
          Depois de criar o anúncio, poderá adicionar fotografias e vídeo.
        </p>
      </div>
      {/* Nada que o site venda e o utilizador possa gerir: não há formulário. */}
      {!allowedTypes.length ? (
        <SiteTypeNotice allowedTypes={mine} siteTypes={siteTypes} isAdmin={me.role === "admin"} />
      ) : (
      <CarForm iuc2027Month={iuc2027Month} allowedTypes={allowedTypes} isAdmin={me.role === "admin"} locations={showroom.locations} olxFields={olxFields} badgeOptions={badgeOptions} defaults={vehicleType ? {vehicle_type:vehicleType,body:vehicleType === "motorcycle" ? "Naked" : "Berlina",doors:vehicleType === "motorcycle" ? 0 : 5,seats:vehicleType === "motorcycle" ? 2 : 5} : undefined} />
      )}
    </>
  );
}
