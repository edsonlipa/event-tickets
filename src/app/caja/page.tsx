import type { Metadata, Viewport } from "next";

import { Caja, type EventoCaja } from "@/components/Caja";
import { LoginPuerta } from "@/components/LoginPuerta";
import { obtenerSesionPuerta } from "@/lib/auth-puerta";
import { getDb } from "@/lib/db";

// La sesión y la caja cambian en cada visita: nada se guarda en caché del servidor.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Venta en caja", robots: { index: false, follow: false } };
// `cover` hace que `env(safe-area-inset-bottom)` respete el borde del iPhone.
export const viewport: Viewport = { viewportFit: "cover" };

async function datosYape(): Promise<EventoCaja> {
  try {
    const { data } = await getDb().from("evento").select("yape_numero, yape_titular, yape_qr_url").maybeSingle();
    if (data) return { yapeNumero: data.yape_numero, yapeTitular: data.yape_titular, yapeQrUrl: data.yape_qr_url };
  } catch {
    // La venta no depende de Yape: la confirmación avisa que no hay datos.
  }
  return { yapeNumero: "", yapeTitular: "", yapeQrUrl: null };
}

export default async function CajaPage() {
  if (!(await obtenerSesionPuerta())) {
    return <main className="event-shell grid place-items-center"><section className="event-panel w-full max-w-sm"><p className="event-kicker">Caja</p><h1 className="event-title mt-2">Venta en caja</h1><p className="mt-3 text-sm text-neutral-600">Ingresa el PIN entregado al equipo de entrega.</p><LoginPuerta destino="/caja" /></section></main>;
  }
  return <Caja evento={await datosYape()} />;
}
