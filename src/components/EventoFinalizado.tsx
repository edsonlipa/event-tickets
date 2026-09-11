import Image from "next/image";

import { LogoIllapa } from "@/components/LogoIllapa";
import { formatearFecha } from "@/lib/fecha";

type Props = {
  evento: { nombre: string; fecha: string; lugar: string | null };
  correoSoporte: string;
};

export function EventoFinalizado({ evento, correoSoporte }: Props) {
  return (
    <main className="event-shell">
      <div className="mx-auto w-full max-w-xl">
        <div className="overflow-hidden shadow-brutal-sm">
          <Image src="/evento-banner.png" alt={evento.nombre} width={719} height={344} priority className="h-auto w-full" />
        </div>
        <section className="mt-6 overflow-hidden bg-white shadow-brutal-sm">
          <header className="bg-ink p-6 text-cream sm:p-8">
            <p className="text-xs font-black tracking-[.18em] text-event-yellow uppercase">Evento finalizado</p>
            <h1 className="event-title mt-4">¡Gracias por ser parte!</h1>
            <p className="mt-4 text-lg font-bold [overflow-wrap:anywhere]">{evento.nombre}</p>
          </header>
          <div className="space-y-6 p-6 sm:p-8">
            <p className="text-base leading-relaxed text-neutral-700">Gracias a participantes, familias y público por acompañarnos y hacer de este encuentro un recuerdo especial.</p>
            <dl className="grid gap-4 border-y-2 border-dashed border-ink/20 py-5 text-sm">
              <div><dt className="event-label">Fecha del evento</dt><dd className="font-bold">{formatearFecha(evento.fecha)}</dd></div>
              {evento.lugar && <div><dt className="event-label">Lugar</dt><dd className="font-bold">{evento.lugar}</dd></div>}
            </dl>
            <p className="border-l-4 border-event-yellow bg-cream px-4 py-3 text-sm font-bold">La venta de entradas está cerrada.</p>
            <aside aria-label="Organiza tu evento con Illapa Systems" className="border-l-4 border-event-yellow bg-cream p-4 sm:p-5">
              <div className="flex items-center gap-2 text-[.65rem] font-black tracking-[.14em] text-ink/70 uppercase">
                <LogoIllapa className="h-6 w-6 shrink-0" />
                <span>Illapa Systems</span>
              </div>
              <h2 className="mt-3 text-lg font-black tracking-tight">¿Organizas un evento?</h2>
              <p className="mt-1 text-sm leading-relaxed text-neutral-600">Conversemos sobre las entradas y el acceso de tu próximo evento.</p>
              <a href="mailto:admin@illapasystems.com" className="mt-3 inline-block break-all text-sm font-bold text-event-blue underline decoration-2 underline-offset-4">admin@illapasystems.com</a>
            </aside>
            <div className="space-y-3">
              <p className="text-sm text-neutral-600">Si tienes una consulta sobre tu compra, estamos para ayudarte.</p>
              <a href={`mailto:${correoSoporte}`} className="event-button w-full text-center">Consultar sobre mi compra</a>
              <p className="break-all text-center text-xs text-neutral-600">{correoSoporte}</p>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
