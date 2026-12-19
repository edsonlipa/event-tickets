import Link from "next/link";

import { FormularioReenvio } from "@/components/FormularioReenvio";
import { PieDePagina } from "@/components/PieDePagina";

export default function ReenviarPage() {
  return <main className="event-shell grid place-items-center"><section className="event-panel w-full max-w-md"><p className="event-kicker">Vale QR</p><h1 className="event-title mt-2">Reenviar mi vale</h1><p className="mt-3 text-neutral-600">Ingresa el mismo correo que usaste al comprar.</p><FormularioReenvio /><Link href="/" className="mt-6 block text-center text-sm font-bold text-event-green underline decoration-2 underline-offset-4">Volver al evento</Link></section><PieDePagina /></main>;
}
