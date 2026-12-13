import { getShowroomContent } from "@/lib/showroom-queries";
import { requireSection } from "@/lib/guard";
import { SELLABLE_FROM } from "@/lib/car-status";
import { SellVehicleButton } from "@/components/admin/SellVehicleDialog";
import { PreparationPanel } from "@/components/admin/PreparationPanel";
import { AuditHistory } from "@/components/admin/AuditHistory";
import { canAccess, hasPerk } from "@/lib/permissions";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getAdminCarById, getCarListings } from "@/lib/admin-queries";
import { CarForm } from "@/components/admin/CarForm";
import { getOlxFieldsForForm } from "@/lib/olx/field-queries";
import { getBadges } from "@/lib/queries";
import { getIuc2027Month } from "@/lib/deadline-queries";
import { MediaManager, type MediaItem } from "@/components/admin/MediaManager";
import { ChannelListings } from "@/components/admin/ChannelListings";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { createAdminClient } from "@/lib/supabase/admin";
import { WorkshopStage } from "@/components/admin/WorkshopStage";
import type { CarFormValues } from "@/lib/schemas";
import { getActiveVehicleTypes, getSiteVehicleTypes } from "@/lib/vehicle-context";
import { PopupButton, PopupTile } from "@/components/admin/Popup";
import { FinanceTiles } from "@/components/admin/FinanceTiles";
import { getVehicleFinance } from "@/lib/vehicle-finance";
import { coverImage } from "@/lib/mappers";
import { formatKm, priceLabel } from "@/lib/format";
import { preparationLabel } from "@/lib/operations";
import { createClient } from "@/lib/supabase/server";
import Image from "next/image";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

export default async function EditCarPage({ params }: { params: Params }) {
  const profile = await requireSection("carros");
  const { id } = await params;
  const car = await getAdminCarById(id);
  if (!car) notFound();

  const listings = await getCarListings(car.id);

  // Categoria do OLX: as tabelas do OLX só se leem com o cliente de serviço.
  const olxCategory = await (async () => {
    const db = createAdminClient();
    if (!db) return undefined;
    const own = (car as { olx_category_id?: number | null }).olx_category_id ?? null;
    const [{ data: fallback }, ownRow] = await Promise.all([
      db.from("olx_category_cache").select("category_name").eq("vehicle_type", car.vehicle_type ?? "car").maybeSingle(),
      own
        ? db.from("olx_category_details").select("category_name").eq("category_id", own).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    return {
      own: own ? ownRow.data?.category_name || `Categoria ${own}` : null,
      fallback: fallback?.category_name || null,
    };
  })();

  // Anúncio da conta do OLX associado a esta viatura (0051): mostra-se mesmo
  // quando não é o backoffice a geri-lo (Standvirtual, ou OLX por marcar).
  const olxAdvert = await (async () => {
    const db = createAdminClient();
    if (!db) return null;
    const { data } = await db
      .from("olx_adverts")
      .select("title,url,origin,status,views,phone_views,observers")
      .eq("car_id", car.id)
      .maybeSingle();
    return data ?? null;
  })();

  const showroom = await getShowroomContent();
  // Mudar de tipo só para um que o site vende (o tipo atual mantém-se sempre).
  const [allowedTypes, siteTypes] = await Promise.all([getActiveVehicleTypes(), getSiteVehicleTypes()]);
  // Num site que deixou de vender este tipo, a ficha pública dá 404.
  const onSite = siteTypes.includes(car.vehicle_type ?? "car");
  const badgeOptions = await getBadges();
  const olxFields = await getOlxFieldsForForm({
    categoryId: (car as { olx_category_id?: number | null }).olx_category_id ?? null,
    type: car.vehicle_type ?? "car",
  });
  const defaults: Partial<CarFormValues> = {
    vehicle_type: car.vehicle_type ?? "car",
    registration_month: car.registration_month ?? null,
    point_of_sale_id: car.point_of_sale_id ?? "",
    make: car.make,
    model: car.model,
    variant: car.variant ?? "",
    year: car.year ?? undefined,
    license_plate: car.license_plate ?? "",
    mileage: car.mileage,
    fuel: car.fuel ?? undefined,
    transmission: car.transmission ?? undefined,
    body: car.body ?? undefined,
    power: car.power,
    displacement: car.displacement,
    color: car.color ?? "",
    doors: car.doors,
    seats: car.seats,
    price: car.price ?? undefined,
    price_on_request: car.price_on_request,
    status: car.status,
    featured: car.featured,
    tagline: car.tagline ?? "",
    description: car.description ?? "",
    extras: car.extras ?? [],
    location: car.location ?? "",
    previous_price: car.previous_price ?? undefined,
    national: car.national,
    owners: car.owners ?? undefined,
    first_owner: car.first_owner,
    service_book: car.service_book,
    warranty_months: car.warranty_months ?? undefined,
    last_inspection: car.last_inspection ?? "",
    next_inspection: car.next_inspection ?? "",
    iuc_due: car.iuc_due ?? "",
    channels: car.channels ?? [],
    olx_attributes: car.olx_attributes ?? {},
    badges: car.badges ?? [],
  };

  const canFinance = canAccess(profile.role, profile.allowed_sections, "financeiro");
  const db = await createClient();
  const [finance, { data: prep }, iuc2027Month] = await Promise.all([
    canFinance ? getVehicleFinance(car.id, car.price_on_request ? null : car.price) : Promise.resolve(null),
    db.from("preparation_tasks").select("stage,status").eq("car_id", car.id),
    getIuc2027Month(),
  ]);
  const prepTasks = prep ?? [];
  const cover = coverImage(car);

  const media: MediaItem[] = (car.car_media ?? []).map((m) => ({
    id: m.id,
    storage_path: m.storage_path,
    kind: m.kind,
    alt: m.alt,
    is_cover: m.is_cover,
    position: m.position,
  }));

  return (
    <>
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Link
            href="/admin/carros"
            className="text-sm text-paper/50 hover:text-paper"
          >
            ← Viaturas
          </Link>
          <div className="mt-2 flex items-center gap-3">
            <h1 className="text-2xl font-bold text-paper">
              {car.make} {car.model}
            </h1>
            <StatusBadge status={car.status} />
          </div>
        </div>
        {(car.status === "prepared" || car.status === "draft") && (
          <WorkshopStage carId={car.id} status={car.status} leaveTo="/admin/carros" />
        )}
        {(car.status === "published" || car.status === "reserved" || car.status === "sold") && !onSite && (
          <span
            className="rounded-full bg-amber-400/15 px-3 py-1.5 text-xs font-semibold text-amber-300"
            title="Definições → Tipo de site"
          >
            Fora do site: o site não vende {car.vehicle_type === "motorcycle" ? "motas" : "carros"}
          </span>
        )}
        {(car.status === "published" || car.status === "reserved" || car.status === "sold") && onSite && (
          <Link
            prefetch={false}
            href={`/viaturas/${car.slug}`}
            target="_blank"
            className="btn-ghost"
          >
            ↗ Ver no site
          </Link>
        )}
        {/* Venda sem contacto: pede o preço e a data (acesso a Custos). */}
        {canAccess(profile.role, profile.allowed_sections, "financeiro") && SELLABLE_FROM.includes(car.status) && (
          <SellVehicleButton
            car={{ id: car.id, label: `${car.make} ${car.model}`, price: car.price_on_request ? null : car.price }}
          />
        )}
        <PopupButton label="Histórico" title="Histórico de alterações" wide>
          <AuditHistory entity="cars" id={car.id} />
        </PopupButton>
      </div>

      {/* Resumo: só o essencial. Tudo o resto abre num popup. */}
      <div className="mb-6 flex items-center gap-4">
        <div className="relative h-20 w-28 shrink-0 overflow-hidden rounded-xl bg-ink-muted sm:h-24 sm:w-36">
          <Image src={cover.src} alt={cover.alt} fill sizes="144px" className="object-cover" />
        </div>
        <div className="min-w-0">
          <p className="text-2xl font-bold text-accent">{priceLabel(car.price ?? 0, car.price_on_request)}</p>
          <p className="mt-1 truncate text-sm text-paper/60">
            {[car.license_plate, car.year, formatKm(car.mileage), car.fuel].filter(Boolean).join(" · ")}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <PopupTile icon="✎" label="Dados e anúncio" value="Editar" hint={car.variant || "Marca, preço, descrição…"} title={`${car.make} ${car.model}`} subtitle="Dados da viatura e texto do anúncio." wide>
          <div className="[&_.sticky]:!bottom-[-1.25rem] [&_aside]:lg:!top-0">
            <CarForm
              allowedTypes={allowedTypes}
              isAdmin={profile.role === "admin"}
              locations={showroom.locations}
              carId={car.id}
              defaults={defaults}
              olxFields={olxFields}
              badgeOptions={badgeOptions}
              iuc2027Month={iuc2027Month}
            />
          </div>
        </PopupTile>
        <PopupTile icon="📷" label="Fotos" value={media.length} tone={media.length ? "default" : "muted"} hint={media.length ? "Toque para gerir" : "Sem fotos · toque para juntar"} title="Fotos" wide>
          <MediaManager carId={car.id} initial={media} />
        </PopupTile>
        <PopupTile icon="🌐" label="Portais" value={(car.channels ?? []).length || "—"} tone={(car.channels ?? []).length ? "default" : "muted"} hint={(car.channels ?? []).length ? (car.channels ?? []).join(", ") : "Não anunciada fora do site"} title="Portais e anúncios" wide>
          <ChannelListings carId={car.id} channels={car.channels ?? []} listings={listings} olxCategory={olxCategory} olxAdvert={olxAdvert} />
        </PopupTile>
        <PopupTile icon="✅" label="Preparação" value={prepTasks.length ? `${prepTasks.filter((t) => t.status === "done").length}/${prepTasks.length}` : "—"} tone={prepTasks.length ? "default" : "muted"} hint={preparationLabel(prepTasks)} title="Preparação e entrega" wide>
          <PreparationPanel carId={car.id} />
        </PopupTile>
      </div>

      {finance && (
        <div className="mt-6">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-paper/50">Custos</h2>
            <Link href={`/admin/financeiro/${car.id}`} className="text-xs text-paper/50 hover:text-accent">
              Ver tudo →
            </Link>
          </div>
          <FinanceTiles carId={car.id} price={car.price_on_request ? null : car.price} f={finance} compact seePurchase={hasPerk(profile, "aquisicao")} seeMargin={hasPerk(profile, "margem")} />
        </div>
      )}
    </>
  );
}
