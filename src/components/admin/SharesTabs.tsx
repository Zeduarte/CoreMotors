"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * Os dois modos de partilha: «Low» (a fila completa, com contas, categorias e
 * horários) e «Fast» (anúncio → quantos grupos → Partilhar).
 */
export function SharesTabs() {
  const pathname = usePathname();
  const tabs = [
    { href: "/admin/partilhas", label: "Low", active: !pathname.startsWith("/admin/partilhas/fast") },
    { href: "/admin/partilhas/fast", label: "Fast", active: pathname.startsWith("/admin/partilhas/fast") },
  ];

  return (
    <nav aria-label="Modo de partilha" className="mb-6 flex gap-1 border-b border-white/10">
      {tabs.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={t.active ? "page" : undefined}
          className={`-mb-px border-b-2 px-4 py-2.5 text-sm transition-colors ${
            t.active ? "border-accent font-medium text-accent" : "border-transparent text-paper/60 hover:text-paper"
          }`}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
