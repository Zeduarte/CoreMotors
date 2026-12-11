"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { logout } from "@/lib/actions/auth";
import { Avatar } from "./Avatar";
import { AdminIcon } from "./AdminIcon";
import { ThemeToggle } from "./ThemeToggle";
import { ADMIN_NAV, canSeeNavItem, isAdminNavActive, type AdminNavItem } from "./admin-nav";
import type { Section } from "@/lib/permissions";

/** Os separadores que vão na barra de baixo (os primeiros que o utilizador vê). */
const TAB_PRIORITY = ["/admin", "/admin/carros", "/admin/leads", "/admin/leads/agenda", "/admin/oficina", "/admin/horas"];
const MAX_TABS = 4;

/** O separador ativo: o mais específico (ex.: a agenda e não as leads). */
function activeItem(pathname: string, items: AdminNavItem[]) {
  return items
    .filter((i) => isAdminNavActive(pathname, i))
    .sort((a, b) => b.href.length - a.href.length)[0];
}

/**
 * O backoffice no telemóvel, como uma app: barra de topo compacta com o nome
 * do ecrã, barra de separadores fixa em baixo (com safe-areas) e o resto dos
 * separadores numa folha «Mais» que sobe de baixo.
 */
export function MobileNav({
  user,
  sections,
  companyName = "CoreMotors",
  newLeads = 0,
  isOwner = false,
  canCreate = false,
}: {
  user: { name: string; role: string };
  sections: Section[];
  companyName?: string;
  newLeads?: number;
  /** O acesso core (dono da conta): vê também «Gestão». */
  isOwner?: boolean;
  /** Mostra o «+» (nova viatura) no topo. */
  canCreate?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const items = ADMIN_NAV.filter((i) => canSeeNavItem(i, sections, isOwner));
  const tabs = TAB_PRIORITY.map((h) => items.find((i) => i.href === h))
    .filter((i): i is AdminNavItem => !!i)
    .slice(0, MAX_TABS);
  const current = activeItem(pathname, items);
  const moreActive = !!current && !tabs.includes(current);
  const create = canCreate && sections.includes("carros");

  // Fecha a folha ao mudar de página e bloqueia o scroll por baixo dela.
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const badge = (href: string) =>
    href === "/admin/leads" && newLeads > 0 ? (
      <span className="absolute -right-2 -top-1 min-w-[1.1rem] rounded-full bg-accent px-1 text-center text-[10px] font-bold leading-[1.1rem] text-ink">
        {newLeads > 99 ? "99+" : newLeads}
      </span>
    ) : null;

  return (
    <>
      {/* Em modo app (iPhone, `viewport-fit=cover`) a barra estende o fundo por
          baixo da barra de estado e do notch. Só em mobile — e sem invólucro à
          volta, senão o `sticky` não acompanha a página. */}
      <header className="admin-appbar sticky top-0 z-40 border-b md:hidden border-white/10 bg-black/70 pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur-xl">
        <div className="flex h-14 items-center gap-3 px-4">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[11px] font-medium uppercase tracking-wider text-paper/45">{companyName}</p>
            <h1 className="truncate text-[17px] font-semibold leading-tight text-paper">{current?.label ?? "Backoffice"}</h1>
          </div>
          {create && (
            <Link
              href="/admin/carros/novo"
              aria-label="Nova viatura"
              className="tap grid h-10 w-10 place-items-center rounded-full bg-paper text-ink"
            >
              <AdminIcon name="plus" size={20} />
            </Link>
          )}
          <Link href="/admin/perfil" aria-label="O meu perfil" className="tap shrink-0">
            <Avatar name={user.name} size={36} />
          </Link>
        </div>
      </header>

      <nav
        aria-label="Separadores"
        className="admin-tabbar fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-black/70 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur-xl md:hidden"
      >
        <div className="grid h-16 auto-cols-fr grid-flow-col">
          {tabs.map((item) => {
            const active = current === item;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`tap flex flex-col items-center justify-center gap-1 text-[10.5px] font-medium ${
                  active ? "text-accent" : "text-paper/55"
                }`}
              >
                <span className="relative">
                  <AdminIcon name={item.icon} size={22} />
                  {badge(item.href)}
                </span>
                {item.short}
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-label="Menu"
            className={`tap flex flex-col items-center justify-center gap-1 text-[10.5px] font-medium ${
              open || moreActive ? "text-accent" : "text-paper/55"
            }`}
          >
            <svg aria-hidden width={22} height={22} viewBox="0 0 24 24" fill="currentColor">
              <circle cx="5" cy="12" r="1.8" />
              <circle cx="12" cy="12" r="1.8" />
              <circle cx="19" cy="12" r="1.8" />
            </svg>
            Mais
          </button>
        </div>
      </nav>

      {open && (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <button
            type="button"
            aria-label="Fechar"
            onClick={() => setOpen(false)}
            className="admin-sheet-backdrop absolute inset-0 bg-black/60 backdrop-blur-sm"
          />
          <div className="admin-sheet absolute inset-x-0 bottom-0 max-h-[85dvh] overflow-y-auto overscroll-contain rounded-t-[1.75rem] border-t border-white/10 bg-ink-soft pb-[calc(1rem+env(safe-area-inset-bottom))] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] shadow-[0_-20px_60px_-20px_rgba(0,0,0,0.9)]">
            <div className="mx-auto mb-2 mt-3 h-1.5 w-10 rounded-full bg-white/20" />
            <div className="flex items-center gap-3 px-5 pb-4 pt-2">
              <Avatar name={user.name} size={44} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-paper">{user.name}</p>
                <p className="truncate text-xs text-paper/50">{companyName}</p>
              </div>
            </div>
            <nav className="grid grid-cols-3 gap-2 px-4">
              {items.map((item) => {
                const active = current === item;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setOpen(false)}
                    className={`tap relative flex flex-col items-center gap-2 rounded-2xl border px-2 py-3.5 text-center text-xs ${
                      active
                        ? "border-transparent bg-[color-mix(in_srgb,var(--accent)_18%,transparent)] text-accent"
                        : "border-white/5 bg-white/[0.04] text-paper/80"
                    }`}
                  >
                    <span className="relative">
                      <AdminIcon name={item.icon} size={22} />
                      {badge(item.href)}
                    </span>
                    <span className="leading-tight">{item.short}</span>
                  </Link>
                );
              })}
            </nav>
            <div className="mx-4 mt-4 rounded-2xl border border-white/5 bg-white/[0.04] px-4 py-3">
              <ThemeToggle />
            </div>
            <form action={logout} className="mx-4 mt-3">
              <button
                type="submit"
                className="tap flex w-full items-center justify-center gap-2 rounded-2xl border border-white/5 bg-white/[0.04] py-3 text-sm text-red-400"
              >
                <AdminIcon name="logout" size={18} />
                Terminar sessão
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
