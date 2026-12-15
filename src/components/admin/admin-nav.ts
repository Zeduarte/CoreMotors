import type { Section } from "@/lib/permissions";
import type { AdminIconName } from "./AdminIcon";

export type AdminNavItem = {
  href: string;
  label: string;
  /** O nome curto, escrito por baixo do ícone na barra lateral. */
  short: string;
  icon: AdminIconName;
  exact: boolean;
  /** A permissão que o mostra; `null` = toda a gente (ex.: o próprio perfil). */
  section: Section | null;
  /**
   * Só para o acesso core (o dono da conta, `profiles.is_owner`): não é uma
   * permissão que se dê a alguém em Utilizadores.
   */
  ownerOnly?: boolean;
};

/** Este separador aparece a quem tem estas permissões? */
export function canSeeNavItem(
  item: Pick<AdminNavItem, "section" | "ownerOnly">,
  sections: readonly Section[],
  isOwner = false,
): boolean {
  if (item.ownerOnly) return isOwner;
  return item.section === null || sections.includes(item.section);
}

/** Os separadores do backoffice, para a barra lateral de ícones e para a pílula de atalhos. */
export const ADMIN_NAV: AdminNavItem[] = [
  { href: "/admin", label: "Dashboard", short: "Dashboard", icon: "dashboard", exact: true, section: "dashboard" },
  { href: "/admin/carros", label: "Viaturas", short: "Viaturas", icon: "car", exact: false, section: "carros" },
  { href: "/admin/carros/novo", label: "Nova viatura", short: "Nova", icon: "plus", exact: true, section: "carros" },
  { href: "/admin/pagina-inicial", label: "Página inicial", short: "Página", icon: "layout", exact: false, section: "pagina-inicial" },
  { href: "/admin/leads", label: "Leads", short: "Leads", icon: "mail", exact: false, section: "leads" },
  { href: "/admin/leads/agenda", label: "Agenda de visitas", short: "Agenda", icon: "calendar", exact: false, section: "leads" },
  { href: "/admin/testemunhos", label: "Testemunhos", short: "Testemunhos", icon: "star", exact: false, section: "testemunhos" },
  { href: "/admin/integracoes", label: "Integrações", short: "Integrações", icon: "plug", exact: false, section: "integracoes" },
  { href: "/admin/anuncios", label: "Plataformas de anúncios", short: "Anúncios", icon: "layers", exact: false, section: "anuncios" },
  { href: "/admin/utilizadores", label: "Utilizadores", short: "Utilizadores", icon: "users", exact: false, section: "utilizadores" },
  { href: "/admin/definicoes", label: "Definições", short: "Definições", icon: "settings", exact: false, section: "definicoes" },
  { href: "/admin/financeiro", label: "Custos e margens", short: "Custos", icon: "euro", exact: false, section: "financeiro" },
  // Oficina: os veículos que lá estão, o material comprado e as horas.
  { href: "/admin/oficina", label: "Veículos", short: "Veículos", icon: "tool", exact: false, section: "oficina" },
  { href: "/admin/oficina/material", label: "Material", short: "Material", icon: "box", exact: false, section: "oficina" },
  { href: "/admin/horas", label: "Horas", short: "Horas", icon: "clock", exact: false, section: "horas" },
  { href: "/admin/partilhas", label: "Partilhas no Facebook", short: "Partilhas", icon: "share", exact: false, section: "partilhas" },
  // As tarefas da equipa e de cada um (à maneira do Google Tasks): toda a gente.
  { href: "/admin/tarefas", label: "Tarefas", short: "Tarefas", icon: "check", exact: false, section: null },
  // Dados pessoais e férias (/admin/perfil/…): de cada um, sem permissão própria.
  { href: "/admin/perfil", label: "Os meus dados e férias", short: "Perfil", icon: "user", exact: false, section: null },
  // A versão do site (Core / Core2) e o que é da plataforma: só o acesso core.
  { href: "/admin/gestao", label: "Gestão", short: "Gestão", icon: "shield", exact: false, section: null, ownerOnly: true },
];

/** A agenda vive debaixo de /admin/leads, mas é um separador à parte. */
export function isAdminNavActive(pathname: string, item: Pick<AdminNavItem, "href" | "exact">): boolean {
  return item.exact
    ? pathname === item.href
    : pathname.startsWith(item.href) &&
        !(item.href === "/admin/leads" && pathname.startsWith("/admin/leads/agenda")) &&
        !(item.href === "/admin/carros" && pathname === "/admin/carros/novo") &&
        !(item.href === "/admin/oficina" && pathname.startsWith("/admin/oficina/material"));
}

export type AdminNavGroup = {
  key: string;
  /** O nome curto, por baixo do ícone na barra lateral. */
  short: string;
  /** O título do painel que abre ao lado (ao clicar ou passar o rato). */
  label: string;
  icon: AdminIconName;
  /** Os separadores do grupo, pelo `href` de `ADMIN_NAV`. */
  hrefs: string[];
};

/**
 * Os separadores agrupados para a barra lateral: assim cabem todos no ecrã,
 * sem scroll. Um grupo com um só separador (visível para o utilizador) é um
 * link direto; com vários, abre um painel ao lado com todos.
 */
export const ADMIN_NAV_GROUPS: AdminNavGroup[] = [
  { key: "dashboard", short: "Dashboard", label: "Dashboard", icon: "dashboard", hrefs: ["/admin"] },
  {
    key: "viaturas",
    short: "Viaturas",
    label: "Viaturas",
    icon: "car",
    hrefs: ["/admin/carros", "/admin/carros/novo", "/admin/financeiro"],
  },
  // A oficina à parte: veículos, material e horas.
  {
    key: "oficina",
    short: "Oficina",
    label: "Oficina",
    icon: "tool",
    hrefs: ["/admin/oficina", "/admin/oficina/material", "/admin/horas"],
  },
  { key: "tarefas", short: "Tarefas", label: "Tarefas", icon: "check", hrefs: ["/admin/tarefas"] },
  { key: "leads", short: "Leads", label: "Leads", icon: "mail", hrefs: ["/admin/leads", "/admin/leads/agenda"] },
  {
    key: "marketing",
    short: "Marketing",
    label: "Site e anúncios",
    icon: "layout",
    hrefs: ["/admin/pagina-inicial", "/admin/testemunhos", "/admin/anuncios"],
  },
  // As partilhas dos anúncios nos grupos do Facebook (cada um com as suas contas).
  { key: "partilhas", short: "Partilhas", label: "Partilhas", icon: "share", hrefs: ["/admin/partilhas"] },
  { key: "equipa", short: "Equipa", label: "Equipa", icon: "users", hrefs: ["/admin/utilizadores"] },
  {
    key: "definicoes",
    short: "Definições",
    label: "Definições",
    icon: "settings",
    hrefs: ["/admin/definicoes", "/admin/integracoes"],
  },
  // O que é de cada um: os dados pessoais e férias.
  { key: "perfil", short: "Perfil", label: "O meu perfil", icon: "user", hrefs: ["/admin/perfil"] },
  { key: "gestao", short: "Gestão", label: "Gestão", icon: "shield", hrefs: ["/admin/gestao"] },
];
