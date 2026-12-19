import { redirect } from "next/navigation";

import { LoginPuerta } from "@/components/LoginPuerta";
import { obtenerSesionPuerta } from "@/lib/auth-puerta";

export default async function PuertaPage() {
  if (await obtenerSesionPuerta()) redirect("/puerta/escaner");
  return <main className="event-shell grid place-items-center"><section className="event-panel w-full max-w-sm"><p className="event-kicker">Control de entrega</p><h1 className="event-title mt-2">Entrega</h1><p className="mt-3 text-sm text-neutral-600">Ingresa el PIN entregado al equipo de entrega.</p><LoginPuerta /></section></main>;
}
