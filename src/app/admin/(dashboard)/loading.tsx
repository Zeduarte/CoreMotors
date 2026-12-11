/**
 * Mostrado logo ao tocar num separador, enquanto o servidor prepara a página:
 * a navegação responde no mesmo instante (o Next pré-carrega este esqueleto
 * com os <Link>) e o conteúdo entra quando chega. Só blocos neutros, para
 * servir a qualquer ecrã do backoffice.
 */
export default function AdminLoading() {
  return (
    <div aria-busy="true" aria-live="polite" className="admin-skeleton space-y-5">
      <span className="sr-only">A carregar…</span>
      <div className="h-8 w-48 rounded-xl" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-24 rounded-3xl" />
        ))}
      </div>
      <div className="space-y-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="h-16 rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
