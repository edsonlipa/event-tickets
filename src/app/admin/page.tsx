import { redirect } from "next/navigation";

import { HojaComprobantes } from "@/components/HojaComprobantes";
import { sugerirCorreo } from "@/lib/dominio-correo";
import { etiquetaTipo } from "@/lib/fallo-correo";
import { LogoutAdmin } from "@/components/LogoutAdmin";
import { listarRegistros, obtenerContadores } from "@/lib/admin-data";
import { getAdminUser } from "@/lib/auth-admin";
import { totalesCaja, ventasRecientes } from "@/lib/caja-data";
import { formatearHora } from "@/lib/fecha";
import { moneda, resumirItems } from "@/lib/pedido";
import { listarProductos } from "@/lib/pedido-data";

export const dynamic = "force-dynamic";

const VENTAS_VISIBLES = 200;
const ESTADO_VENTA = { por_entregar: "Por entregar", entregada: "Entregada", anulada: "Anulada" };

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ status?: string; q?: string; pagina?: string }> }) {
  if (!(await getAdminUser())) redirect("/admin/login");
  const params = await searchParams;
  const [lista, contadores, productos, caja] = await Promise.all([
    listarRegistros({ status: params.status, q: params.q, pagina: Number(params.pagina) || 1 }),
    obtenerContadores(),
    listarProductos(),
    // Una falla aquí solo omite esta sección: el panel sigue validando pagos.
    Promise.all([totalesCaja(), ventasRecientes(VENTAS_VISIBLES)]).then(([totales, ventas]) => ({ ...totales, lista: ventas })).catch((error) => { console.error("No se pudo cargar la venta en caja.", error); return null; }),
  ]);
  const queryBase = new URLSearchParams();
  if (params.status) queryBase.set("status", params.status);
  if (params.q) queryBase.set("q", params.q);
  const registrosHoja = lista.registros.map((registro) => ({ id: registro.id, nombrePagador: registro.nombre_pagador, pedido: resumirItems(registro.items), montoEsperado: registro.monto_esperado, status: registro.status, comprobanteUrl: registro.comprobantes[0]?.signedUrl, fallosCorreo: registro.fallosCorreo.map((fallo) => etiquetaTipo(fallo.tipo)), correoSugerido: sugerirCorreo(registro.email) }));

  return <main className="min-h-screen bg-cream px-4 py-6 text-ink sm:px-6"><div className="mx-auto max-w-7xl"><header className="flex items-start justify-between gap-4 border-b-2 border-event-green pb-5"><div><p className="event-kicker">Administración</p><h1 className="event-title mt-1">Registros de compra</h1></div><LogoutAdmin /></header><section className="mt-6 grid grid-cols-3 gap-3">{[{ etiqueta: "Validados", valor: contadores.validados, punto: "bg-emerald-600" }, { etiqueta: "Pendientes", valor: contadores.pendientes, punto: "bg-event-yellow" }, { etiqueta: "Rechazados", valor: contadores.rechazados, punto: "bg-event-red" }].map((dato) => <div key={dato.etiqueta} className="bg-white p-4 rounded-2xl shadow-[0_0_0_1px_rgb(28_43_74/.15)]"><span className="event-label"><span className={`mr-1.5 inline-block h-2.5 w-2.5 rounded-full ${dato.punto}`} aria-hidden />{dato.etiqueta}</span><strong className="block text-2xl font-black">{dato.valor}</strong></div>)}</section>
    <details className="group mt-6 bg-white px-4 rounded-2xl shadow-[0_0_0_1px_rgb(28_43_74/.15)]"><summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 text-lg font-black [&::-webkit-details-marker]:hidden">Resumen de ventas<span aria-hidden className="text-2xl leading-none text-event-green transition-transform group-open:rotate-180">⌄</span></summary>
    <section className="overflow-x-auto border-t-2 border-ink/10 py-4"><h2 className="event-label">Porciones por producto</h2><table className="w-full min-w-[34rem] text-left text-sm"><thead><tr className="border-b-2 border-ink">{["Producto", "Confirmadas", "Entregadas", "Por entregar", "Por validar", "Tope"].map((titulo, index) => <th key={titulo} scope="col" className={`py-2 font-black ${index ? "text-right" : ""}`}>{titulo}</th>)}</tr></thead><tbody>{productos.map((producto) => <tr key={producto.id} className="border-b border-ink/10"><th scope="row" className="py-2 font-bold">{producto.nombre} <span className="font-normal text-neutral-500">S/ {producto.precio.toFixed(2)}</span></th>{[producto.confirmadas, producto.entregadas, producto.confirmadas - producto.entregadas, producto.porValidar, producto.stockMaximo ?? "Sin tope"].map((valor, index) => <td key={index} className="py-2 text-right font-bold tabular-nums">{valor}</td>)}</tr>)}</tbody></table></section>
    {caja && <section className="border-t-2 border-ink/10 py-4"><h2 className="event-label">Venta en caja</h2><div className="grid grid-cols-3 gap-3">{[{ etiqueta: "Efectivo", ...caja.efectivo }, { etiqueta: "Yape", ...caja.yape }, { etiqueta: "Total", ventas: caja.efectivo.ventas + caja.yape.ventas, total: caja.efectivo.total + caja.yape.total }].map((dato) => <div key={dato.etiqueta}><span className="event-label">{dato.etiqueta}</span><strong className="block text-xl font-black tabular-nums sm:text-2xl">{moneda(Math.round(dato.total * 100))}</strong><span className="text-xs text-neutral-600">{dato.ventas} {dato.ventas === 1 ? "venta" : "ventas"}</span></div>)}</div>
      {caja.lista.length === 0 ? <p className="mt-4 text-sm text-neutral-600">Todavía no hay ventas en caja.</p> : <div className="mt-4 max-h-96 overflow-auto"><table className="w-full min-w-[36rem] text-left text-sm"><thead className="sticky top-0 bg-white"><tr className="border-b-2 border-ink">{["N.º", "Hora", "Pedido", "Notas", "Total", "Pago", "Estado"].map((titulo) => <th key={titulo} scope="col" className="py-2 pr-3 font-black">{titulo}</th>)}</tr></thead><tbody>{caja.lista.map((venta) => { const tachada = venta.estado === "anulada" ? "text-neutral-500 line-through" : ""; return <tr key={venta.id} className="border-b border-ink/10"><td className="py-2 pr-3 font-black tabular-nums">{venta.numero}</td><td className="py-2 pr-3 whitespace-nowrap tabular-nums">{formatearHora(venta.createdAt)}</td><td className={`py-2 pr-3 font-bold ${tachada}`}>{venta.pedido}</td><td className="py-2 pr-3 [overflow-wrap:anywhere]">{venta.nota}</td><td className={`py-2 pr-3 font-bold whitespace-nowrap tabular-nums ${tachada}`}>{moneda(Math.round(venta.total * 100))}</td><td className="py-2 pr-3">{venta.medioPago === "yape" ? "Yape" : "Efectivo"}</td><td className={`py-2 pr-3 font-bold ${venta.estado === "anulada" ? "text-event-red" : venta.estado === "entregada" ? "text-emerald-700" : ""}`}>{ESTADO_VENTA[venta.estado]}</td></tr>; })}</tbody></table></div>}{caja.lista.length === VENTAS_VISIBLES && <p className="mt-2 text-xs text-neutral-600">Se muestran las últimas {VENTAS_VISIBLES} ventas. Los totales las incluyen todas.</p>}</section>}
    </details>
    <div className="mt-7 flex justify-end"><a href="/api/admin/export" className="event-button-outline">Exportar CSV</a></div><form className="mt-4 flex flex-wrap gap-3 bg-white p-4 rounded-2xl shadow-[0_0_0_1px_rgb(28_43_74/.15)]"><input aria-label="Buscar registros" name="q" defaultValue={params.q} placeholder="Nombre, celular, email o código histórico" className="event-input min-w-72 flex-1" /><select aria-label="Estado" name="status" defaultValue={params.status ?? ""} className="rounded-xl border-2 border-ink/20 bg-white px-3 py-2 font-bold"><option value="">Todos</option><option value="pendiente">Pendientes</option><option value="pagado">Pagados</option><option value="rechazado">Rechazados</option></select><button className="event-button">Buscar</button></form><HojaComprobantes registros={registrosHoja} /><nav className="mt-8 flex items-center justify-center gap-3">{lista.pagina > 1 && <a className="event-button-outline" href={`?${new URLSearchParams([...queryBase, ["pagina", String(lista.pagina - 1)]]).toString()}`}>Anterior</a>}<span className="px-3 py-2 text-sm font-bold">Página {lista.pagina} de {lista.totalPaginas}</span>{lista.pagina < lista.totalPaginas && <a className="event-button-outline" href={`?${new URLSearchParams([...queryBase, ["pagina", String(lista.pagina + 1)]]).toString()}`}>Siguiente</a>}</nav></div></main>;
}
