import Image from "next/image";

import { PieDePagina } from "@/components/PieDePagina";
import { getDb } from "@/lib/db";
import { eventoFinalizado, formatearFecha, formatearHora } from "@/lib/fecha";
import { CAMPOS_ITEMS, normalizarItems } from "@/lib/pedido-data";
import { generarQrEntradaDataUrl } from "@/lib/qr";

export const dynamic = "force-dynamic";

export default async function EntradaPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = getDb();
  const [{ data: entrada }, { data: evento }] = await Promise.all([
    db.from("entradas").select(`id,anulada,usado,registros(${CAMPOS_ITEMS})`).eq("id", token).maybeSingle(),
    db.from("evento").select("nombre,fecha,lugar,mapa_url").maybeSingle(),
  ]);

  if (!entrada || !evento) {
    return <main className="event-shell grid place-items-center text-center"><section className="event-panel w-full max-w-md"><p className="event-kicker">Código inválido</p><h1 className="event-title mt-2">Vale no encontrado</h1><p className="mt-4 text-neutral-600">Verifica que el enlace esté completo.</p></section><PieDePagina /></main>;
  }

  const compra = entrada.registros as unknown as { registro_items: unknown } | Array<{ registro_items: unknown }> | null;
  const items = normalizarItems((Array.isArray(compra) ? compra[0] : compra)?.registro_items);
  const finalizado = eventoFinalizado(evento.fecha);
  const alerta = entrada.anulada || entrada.usado;
  const estado = entrada.anulada ? "Vale anulado" : "Pedido ya entregado";
  const colorEstado = "bg-event-red text-white";
  const qrDataUrl = await generarQrEntradaDataUrl(entrada.id);

  return (
    <main className="event-shell grid place-items-center text-center">
      <section className="w-full max-w-md overflow-hidden rounded-3xl border-2 border-event-green bg-white">
        <header className="bg-event-green px-4 py-4 text-cream">
          <p className="text-sm font-bold">{evento.nombre}</p>
          <h1 className="mt-1 text-2xl leading-tight font-black">Tu pedido</h1>
          <ul className="mt-2 space-y-0.5 text-xl leading-tight font-extrabold">
            {items.map((item) => <li key={item.productoId} className="[overflow-wrap:anywhere]">{item.cantidad} × {item.nombre}</li>)}
          </ul>
          <p className="mt-2 text-sm font-bold">
            {formatearFecha(evento.fecha)} · {formatearHora(evento.fecha)}
          </p>
          {evento.lugar && <p className="mt-0.5 text-sm">{evento.lugar}</p>}
          {evento.mapa_url && !finalizado && <a href={evento.mapa_url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-sm font-bold underline decoration-2 underline-offset-4">Cómo llegar</a>}
        </header>
        {finalizado && <div className="bg-event-yellow px-4 py-4"><p className="font-black">Evento finalizado</p><p className="mt-1 text-sm">Este vale ya no se puede canjear.</p></div>}
        <div className="border-t-2 border-dashed border-ink/20 p-3">
          <div className="w-full bg-white p-1.5">
            <Image src={qrDataUrl} alt="Vale QR del pedido" width={480} height={480} priority unoptimized className="h-auto w-full" />
          </div>
          {alerta && <p className={`mt-3 rounded-xl p-3 text-lg font-black ${colorEstado}`}>{estado}</p>}
          <p className="mt-3 text-sm text-neutral-600">{finalizado ? "Esta página es una consulta histórica. El evento ya terminó." : "Muestra este QR al recoger y te entregamos todo tu pedido. Se canjea una sola vez."}</p>
        </div>
      </section>
      <PieDePagina />
    </main>
  );
}
