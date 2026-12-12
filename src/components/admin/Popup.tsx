"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { createPortal } from "react-dom";

/** Fecha o popup onde se está (null fora de um popup). */
const PopupClose = createContext<(() => void) | null>(null);
export function usePopupClose() {
  return useContext(PopupClose);
}

/**
 * Janela por cima da página: Esc ou clicar fora fecha. No telemóvel ocupa o
 * ecrã de baixo para cima, como numa app.
 */
export function Popup({
  title,
  subtitle,
  onClose,
  wide = false,
  children,
}: {
  title: string;
  subtitle?: React.ReactNode;
  onClose: () => void;
  /** Para formulários grandes (dados da viatura, fotos). */
  wide?: boolean;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-ink-muted text-paper shadow-2xl sm:rounded-3xl ${
          wide ? "sm:max-w-5xl" : "sm:max-w-lg"
        }`}
      >
        <header className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">{title}</h2>
            {subtitle && <div className="mt-0.5 text-sm text-paper/60">{subtitle}</div>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="-mr-2 shrink-0 rounded-full px-3 py-1 text-xl leading-none text-paper/50 hover:bg-white/10 hover:text-paper"
          >
            ×
          </button>
        </header>
        <div className="overflow-y-auto overscroll-contain px-5 py-5">
          <PopupClose.Provider value={onClose}>{children}</PopupClose.Provider>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Um cartão simples (título + valor) que abre um popup com o detalhe e os
 * formulários. Os filhos podem vir do servidor.
 */
export function PopupTile({
  label,
  value,
  hint,
  title,
  subtitle,
  wide,
  tone = "default",
  icon,
  children,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  /** Título do popup (por defeito, o do cartão). */
  title?: string;
  subtitle?: React.ReactNode;
  wide?: boolean;
  tone?: "default" | "good" | "bad" | "muted";
  icon?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const color =
    tone === "good" ? "text-emerald-300" : tone === "bad" ? "text-red-300" : tone === "muted" ? "text-paper/40" : "text-paper";
  const body = (
    <>
      <span className="flex items-center justify-between gap-2 text-xs font-medium uppercase tracking-wider text-paper/50">
        <span className="flex items-center gap-1.5 truncate">
          {icon && <span aria-hidden>{icon}</span>}
          {label}
        </span>
        {children && <span aria-hidden className="text-paper/30 transition-colors group-hover:text-accent">›</span>}
      </span>
      <span className={`mt-2 block truncate text-xl font-semibold ${color}`}>{value}</span>
      {hint && <span className="mt-1 block truncate text-xs text-paper/50">{hint}</span>}
    </>
  );
  if (!children) return <div className="card p-4">{body}</div>;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="card group block w-full p-4 text-left transition-colors hover:border-accent/50 focus-visible:border-accent"
      >
        {body}
      </button>
      {open && (
        <Popup title={title ?? label} subtitle={subtitle} wide={wide} onClose={() => setOpen(false)}>
          {children}
        </Popup>
      )}
    </>
  );
}

/** Um botão qualquer que abre um popup. */
export function PopupButton({
  label,
  title,
  subtitle,
  wide,
  className = "btn-ghost",
  children,
}: {
  label: React.ReactNode;
  title: string;
  subtitle?: React.ReactNode;
  wide?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && (
        <Popup title={title} subtitle={subtitle} wide={wide} onClose={() => setOpen(false)}>
          {children}
        </Popup>
      )}
    </>
  );
}
