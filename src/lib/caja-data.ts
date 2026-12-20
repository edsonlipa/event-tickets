import "server-only";

import { getDb } from "@/lib/db";
import { disponibleEnWeb, resumirItems, type ItemPedido } from "@/lib/pedido";
import { listarProductos, normalizarItems } from "@/lib/pedido-data";

export type MedioPago = "efectivo" | "yape";
export const MEDIOS_PAGO: readonly MedioPago[] = ["efectivo", "yape"];

export type ProductoCaja = { id: string; nombre: string; precio: number; quedan: number | null };
export type TotalesCaja = Record<MedioPago, { ventas: number; total: number }>;
export type EstadoVenta = "por_entregar" | "entregada" | "anulada";
export type VentaCaja = { id: string; numero: number; nota: string | null; medioPago: MedioPago; total: number; createdAt: string; items: ItemPedido[]; pedido: string; estado: EstadoVenta };

const CAMPOS_VENTA = "id,numero,nota,medio_pago,total,created_at,entregada_at,anulada_at,venta_caja_items(producto_id,producto_nombre,precio_unitario,cantidad,productos(orden))";

/** Productos activos en el orden del menú, con lo mismo que queda en la página de compra. */
export async function productosCaja(): Promise<ProductoCaja[]> {
  const productos = await listarProductos();
  return productos
    .filter((producto) => producto.activo)
    .map((producto) => ({ id: producto.id, nombre: producto.nombre, precio: producto.precio, quedan: disponibleEnWeb(producto) }));
}

/** Ventas y total por medio de pago, sin las anuladas. */
export async function totalesCaja(): Promise<TotalesCaja> {
  const { data, error } = await getDb().rpc("totales_venta_caja");
  if (error) throw new Error("No se pudieron cargar los totales de la caja.");
  const totales: TotalesCaja = { efectivo: { ventas: 0, total: 0 }, yape: { ventas: 0, total: 0 } };
  for (const fila of (data ?? []) as Array<{ medio_pago: string; ventas: number; total: number }>) {
    if (fila.medio_pago === "efectivo" || fila.medio_pago === "yape") totales[fila.medio_pago] = { ventas: Number(fila.ventas), total: Number(fila.total) };
  }
  return totales;
}

function normalizarVenta(fila: Record<string, unknown>): VentaCaja {
  const items = normalizarItems(fila.venta_caja_items).map(({ nombre, cantidad }) => ({ nombre, cantidad }));
  return {
    id: String(fila.id),
    numero: Number(fila.numero),
    nota: fila.nota ? String(fila.nota) : null,
    medioPago: fila.medio_pago === "yape" ? "yape" : "efectivo",
    total: Number(fila.total),
    createdAt: String(fila.created_at),
    items,
    pedido: resumirItems(items),
    estado: fila.anulada_at ? "anulada" : fila.entregada_at ? "entregada" : "por_entregar",
  };
}

/** Las que faltan entregar, por número. */
export async function ventasPorEntregar(): Promise<VentaCaja[]> {
  const { data, error } = await getDb().from("ventas_caja").select(CAMPOS_VENTA).is("entregada_at", null).is("anulada_at", null).order("numero");
  if (error) throw new Error("No se pudieron cargar las ventas por entregar.");
  return (data as unknown as Array<Record<string, unknown>>).map(normalizarVenta);
}

/** Las últimas, con entregadas y anuladas; la más nueva primero. */
export async function ventasRecientes(limite: number): Promise<VentaCaja[]> {
  const { data, error } = await getDb().from("ventas_caja").select(CAMPOS_VENTA).order("numero", { ascending: false }).limit(limite);
  if (error) throw new Error("No se pudieron cargar las últimas ventas.");
  return (data as unknown as Array<Record<string, unknown>>).map(normalizarVenta);
}

/** Todas las que faltan entregar más las últimas 20; la más nueva primero. */
export async function ventasCaja(): Promise<VentaCaja[]> {
  const [pendientes, recientes] = await Promise.all([ventasPorEntregar(), ventasRecientes(20)]);
  const unicas = new Map([...pendientes, ...recientes].map((venta) => [venta.id, venta]));
  return [...unicas.values()].sort((a, b) => b.numero - a.numero);
}
