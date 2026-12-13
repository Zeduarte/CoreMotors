import { getAllowedVehicleTypes } from "@/lib/vehicle-context";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSection } from "@/lib/guard";
import { hasPerk } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";
import { AuditHistory } from "@/components/admin/AuditHistory";
import { FinanceTiles } from "@/components/admin/FinanceTiles";
import { PopupButton } from "@/components/admin/Popup";
import { getVehicleFinance } from "@/lib/vehicle-finance";
import { formatPrice } from "@/lib/format";
export const dynamic = "force-dynamic";

export default async function FinanceVehicle({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireSection("financeiro");
  const seePurchase = hasPerk(me, "aquisicao");
  const seeMargin = hasPerk(me, "margem");
  const { id } = await params;
  const db = await createClient();
  const types = await getAllowedVehicleTypes();
  const { data: car } = await db.from("cars").select("id,make,model,price,status,license_plate").in("vehicle_type", types).eq("id", id).maybeSingle();
  if (!car) notFound();
  const f = await getVehicleFinance(id, car.price);

  return (
    <div className="space-y-6">
      <Link href="/admin/financeiro" className="text-sm text-paper/50 hover:text-paper">
        ← Custos e margens
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">
            {car.make} {car.model}
          </h1>
          <p className="mt-1 text-sm text-paper/50">
            {car.license_plate && <span className="font-mono text-accent">{car.license_plate}</span>}
            {car.license_plate && car.price != null && " · "}
            {car.price != null && `Anunciada a ${formatPrice(car.price)}`}
          </p>
        </div>
        <div className="flex gap-2">
          <Link href={`/admin/carros/${car.id}`} className="btn-ghost">
            Ficha da viatura
          </Link>
          {seePurchase && (
            <PopupButton label="Histórico" title="Histórico de alterações" wide>
              <AuditHistory entity="vehicle_financials" id={id} />
            </PopupButton>
          )}
        </div>
      </div>

      <FinanceTiles carId={car.id} price={car.price} f={f} seePurchase={seePurchase} seeMargin={seeMargin} />

      <p className="text-xs text-paper/40">Toque num cartão para ver o detalhe ou registar valores.</p>
    </div>
  );
}
