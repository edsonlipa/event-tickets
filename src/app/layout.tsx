import type { Metadata } from "next";
import { Instrument_Serif, Lobster, Nunito } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";

const cuerpo = Nunito({ subsets: ["latin"], variable: "--font-cuerpo" });
const alta = Instrument_Serif({ subsets: ["latin"], weight: "400", variable: "--font-alta" });
const manuscrita = Lobster({ subsets: ["latin"], weight: "400", variable: "--font-manuscrita" });

export const metadata: Metadata = {
  title: "Pedidos del evento",
  description: "Haz tu pedido y recógelo con tu vale QR",
  manifest: "/manifest.json",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="es" className={`h-full ${cuerpo.variable} ${alta.variable} ${manuscrita.variable}`} suppressHydrationWarning>
      <body className="min-h-full flex flex-col" suppressHydrationWarning>{children}</body>
    </html>
  );
}
