import { THEME_INIT_SCRIPT } from "@/components/admin/theme-init";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { Toaster } from "sonner";
import { site } from "@/lib/site";
import { getBranding, getFavicon, getSiteVehicleTypes } from "@/lib/queries";
import { siteDescription, vehiclesLabel } from "@/lib/site-types";
import { SiteRuntime } from "@/components/site/SiteRuntime";
import { BrandIdentityProvider } from "@/components/layout/BrandIdentity";

// A letra vem do próprio projeto (src/fonts, Inter variável 300–700, latim),
// não do Google Fonts: com `next/font/google` o build ia buscá-la à internet
// e falhava quando o Google não respondia. Exposta como CSS var e consumida
// pelo Tailwind (font-sans).
const inter = localFont({
  src: "../fonts/inter-latin-wght-normal.woff2",
  variable: "--font-inter",
  display: "swap",
  weight: "300 700",
});

// O título e a descrição dizem o que o stand vende (Definições → Tipo de site);
// o nome é o das Definições (o de `site.ts` é só o recurso, sem BD). Os dois
// vêm da cache pública, por isso não custam uma consulta por página.
//
// O `openGraph` daqui só tem o que é igual em todas as páginas (tipo, língua,
// nome do site): o endereço, o título e a descrição são os de cada página
// (ver `pageMetadata`). Com o `url` aqui, todas se partilhavam como a página
// inicial.
export async function generateMetadata(): Promise<Metadata> {
  const [types, branding, favicon] = await Promise.all([getSiteVehicleTypes(), getBranding(), getFavicon()]);
  const name = branding.companyName || site.name;
  const label = vehiclesLabel(types);
  const description = siteDescription(types);
  return {
  metadataBase: new URL(site.url),
  title: {
    default: `${name} — ${label} em Portugal`,
    template: `%s · ${name}`,
  },
  description,
  openGraph: {
    type: "website",
    locale: "pt_PT",
    siteName: name,
  },
  robots: { index: true, follow: true },
  // Ver src/app/manifest.webmanifest/route.ts (o backoffice tem o seu).
  manifest: "/manifest.webmanifest",
  // O SVG para os browsers; o iOS só aceita PNG no ecrã principal. O
  // /favicon.ico (public/) é para quem o pede diretamente (Google, leitores).
  // O ícone escolhido em Definições → Marca, se houver.
  icons: {
    icon: favicon ?? "/icon.svg",
    shortcut: favicon ?? "/icon.svg",
    apple: { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
  },
  };
}

export const viewport: Viewport = {
  themeColor: "#0A0A0A",
  colorScheme: "dark",
};

/**
 * Root layout mínimo: apenas `<html>/<body>`, fontes e o Toaster global.
 * A "chrome" do site público (Header/Footer/Lenis) vive em `(public)/layout`;
 * o backoffice tem a sua própria em `admin/layout`.
 */
export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const branding = await getBranding();

  // `data-admin-theme` é posto no <html> por um script antes da 1.ª pintura (backoffice);
  // o React não o conhece, por isso a diferença é esperada (suppressHydrationWarning).
  return (
    <html lang="pt-PT" className={inter.variable} suppressHydrationWarning>
      <head>
        {/* Tema do backoffice antes da 1.ª pintura (também depois de um login sem recarregar). */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-ink font-sans antialiased">
        {/* Cores da marca escolhidas no backoffice — sobrepõem os defaults. */}
        <style
          dangerouslySetInnerHTML={{
            __html: `:root{--accent:${branding.accent};--accent-soft:${branding.accentSoft};}`,
          }}
        />
        {/* A marca para as páginas de erro, que correm no browser. */}
        <BrandIdentityProvider
          value={{ companyName: branding.companyName, logoUrl: branding.logoUrl }}
        >
          {children}
        </BrandIdentityProvider>
        <SiteRuntime ga4Id={branding.ga4Id} pixelId={branding.pixelId} />
        <Toaster
          theme="dark"
          position="top-right"
          toastOptions={{
            style: {
              background: "#111112",
              border: "1px solid rgba(255,255,255,0.1)",
              color: "#F5F5F4",
            },
          }}
        />
      </body>
    </html>
  );
}
