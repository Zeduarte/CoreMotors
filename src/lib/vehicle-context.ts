import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { effectiveVehicleTypes } from "@/lib/permissions";
import { getSiteVehicleTypes } from "@/lib/site-types-query";
import { primaryType } from "@/lib/site-types";
import { VEHICLE_TYPES, type VehicleType } from "./vehicle-categories";

export { getSiteVehicleTypes };

/**
 * O tipo «principal» do site público: dá o aspeto (fotos, topo da página
 * inicial, textos por defeito). O site é um só, com carros e motas juntos;
 * é o dos carros, salvo se o site vender só motas (Definições → Tipo de site).
 */
export async function getPublicVehicleType(): Promise<VehicleType> {
  return primaryType(await getSiteVehicleTypes());
}

/**
 * As permissões do utilizador autenticado (Utilizadores → Carros/Motas), sem
 * olhar ao que o site vende. Sem sessão ou sem perfil, apenas carros — quem
 * não está autenticado não vê nada de qualquer forma, e assim nunca se assume
 * acesso a mais.
 */
const getPermittedVehicleTypes = cache(async (): Promise<VehicleType[]> => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return ["car"];
  const { data } = await supabase
    .from("profiles")
    .select("role,allowed_vehicle_types")
    .eq("id", user.id)
    .maybeSingle();
  if (!data) return ["car"];
  return effectiveVehicleTypes(data.role, data.allowed_vehicle_types);
});

/**
 * Os tipos de viatura que o backoffice MOSTRA: as permissões do utilizador que
 * o site vende (Definições → Tipo de site). Num site «Só carros» não aparece
 * nada de motas — viaturas, contactos, visitas, oficina, custos, relatórios,
 * conector do Claude —, e vice-versa. Nada se apaga: ao voltar a «Carros e
 * motas», tudo volta a aparecer. Pode ficar vazio (um vendedor só de motas num
 * site só de carros não tem nada para ver).
 *
 * `cache` deduplica a leitura dentro do mesmo pedido: o layout e a página
 * chamam isto várias vezes.
 */
export const getAllowedVehicleTypes = cache(async (): Promise<VehicleType[]> => {
  const [mine, site] = await Promise.all([getPermittedVehicleTypes(), getSiteVehicleTypes()]);
  return mine.filter((t) => site.includes(t));
});

/**
 * Os tipos com que o utilizador trabalha NESTE site: o que pode criar ou pôr à
 * venda (nova viatura, duplicar, publicar, oficina, visita). É o mesmo que o
 * backoffice mostra (`getAllowedVehicleTypes`): o tipo de site já entra lá.
 */
export const getActiveVehicleTypes = getAllowedVehicleTypes;

/** O valor de `?tipo=` nos ecrãs do backoffice. */
export type AdminTypeParam = "carros" | "motas";

export const ADMIN_TYPE_PARAM: Record<VehicleType, AdminTypeParam> = {
  car: "carros",
  motorcycle: "motas",
};

/**
 * O `?tipo=` que vale: «carros» ou «motas» só se o utilizador vir esse tipo e
 * mais algum (é aí que há filtro à vista). Senão `null` — «Todos», contactos
 * sem tipo incluídos. Um `?tipo=` sem acesso (ou inválido) não pode esconder
 * os contactos sem tipo sem nenhum filtro à vista que o explique.
 */
export async function getAdminTipo(
  tipo?: string | null,
): Promise<AdminTypeParam | null> {
  const allowed = await getAllowedVehicleTypes();
  if (allowed.length < 2) return null;
  const picked = tipo === "carros" ? "car" : tipo === "motas" ? "motorcycle" : null;
  return picked && allowed.includes(picked) ? ADMIN_TYPE_PARAM[picked] : null;
}

/**
 * O backoffice é um só: mostra carros e motas juntos. Devolve os tipos que o
 * ecrã deve mostrar — todos os que o utilizador pode gerir, ou só um, se a
 * página tiver o filtro `?tipo=carros|motas` (e ele tiver acesso a esse).
 */
export async function getAdminVehicleTypes(
  tipo?: string | null,
): Promise<VehicleType[]> {
  const allowed = await getAllowedVehicleTypes();
  const picked =
    tipo === "carros" ? "car" : tipo === "motas" ? "motorcycle" : null;
  return picked && allowed.includes(picked) ? [picked] : allowed;
}

/**
 * Filtro PostgREST para tabelas com `vehicle_type` que pode ser nulo
 * (contactos e oficina): os tipos pedidos e, opcionalmente, os sem tipo.
 */
export function vehicleTypeOr(types: VehicleType[], includeNull = true): string {
  const list = `vehicle_type.in.(${types.join(",")})`;
  return includeNull ? `${list},vehicle_type.is.null` : list;
}

type TypeFilterable<Q> = {
  or(filters: string): Q;
  in(column: "vehicle_type", values: VehicleType[]): Q;
  is(column: "vehicle_type", value: null): Q;
};

/**
 * Aplica o filtro de tipo a uma consulta de contactos (onde o tipo pode ser
 * nulo). Com todos os tipos e os sem tipo, não filtra nada; evita-se o `or`
 * sempre que possível, para não se cruzar com o `or` da pesquisa.
 */
export function filterByVehicleType<Q extends TypeFilterable<Q>>(
  query: Q,
  types: VehicleType[],
  { includeNull = true, onlyNull = false }: { includeNull?: boolean; onlyNull?: boolean } = {},
): Q {
  if (onlyNull) return query.is("vehicle_type", null);
  if (!includeNull) return query.in("vehicle_type", types);
  if (types.length >= VEHICLE_TYPES.length) return query;
  return query.or(vehicleTypeOr(types));
}
