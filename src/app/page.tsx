import { EventoFinalizado } from "@/components/EventoFinalizado";
import { FormularioCompra } from "@/components/FormularioCompra";
import { getDb } from "@/lib/db";
import { eventoFinalizado, formatearFechaHora } from "@/lib/fecha";
import { disponibleEnWeb } from "@/lib/pedido";
import { listarProductos, type ProductoResumen } from "@/lib/pedido-data";
import { PieDePagina } from "@/components/PieDePagina";
import { correoSoporte } from "@/lib/contacto";

export const dynamic = "force-dynamic";

export default async function Home() {
  let evento: { nombre: string; fecha: string; lugar: string | null; mapa_url: string | null; yape_numero: string; yape_titular: string; yape_qr_url: string | null } | null = null;
  let productos: ProductoResumen[] = [];

  try {
    const { data } = await getDb()
      .from("evento")
      .select("nombre, fecha, lugar, mapa_url, yape_numero, yape_titular, yape_qr_url")
      .maybeSingle();
    evento = data;
    if (evento && !eventoFinalizado(evento.fecha)) productos = (await listarProductos()).filter((producto) => producto.activo);
  } catch {
    // La configuración local aún no existe.
  }

  if (evento && eventoFinalizado(evento.fecha)) {
    return <EventoFinalizado evento={evento} correoSoporte={correoSoporte()} />;
  }

  if (evento && productos.length > 0) {
    return (
      <FormularioCompra
        correoSoporte={correoSoporte()}
        productos={productos.map((producto) => ({ id: producto.id, nombre: producto.nombre, precio: producto.precio, disponible: disponibleEnWeb(producto) }))}
        evento={{ nombre: evento.nombre, fecha: formatearFechaHora(evento.fecha), lugar: evento.lugar, mapaUrl: evento.mapa_url, yapeNumero: evento.yape_numero, yapeTitular: evento.yape_titular, yapeQrUrl: evento.yape_qr_url }}
      />
    );
  }

  return <main className="event-shell grid place-items-center text-center"><section className="event-panel w-full max-w-md"><p className="event-kicker">Pedidos</p><h1 className="event-title mt-2">Venta aún no disponible</h1><p className="mt-4 text-neutral-600">Estamos terminando la configuración del evento.</p></section><PieDePagina /></main>;
}
