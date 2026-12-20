import "server-only";

import { getDb } from "@/lib/db";

export type ProductoResumen = {
  id: string;
  nombre: string;
  precio: number;
  activo: boolean;
  /** Porciones que todavía se pueden vender; `null` si el producto no tiene tope. */
  disponible: number | null;
  stockMaximo: number | null;
  confirmadas: number;
  entregadas: number;
  porValidar: number;
  /** Porciones vendidas en caja, sin anuladas: es la misma comida. */
  enCaja: number;
};

/** Si falla se cuenta 0: la compra web no puede caerse por la caja. */
async function porcionesEnCaja() {
  try {
    const { data, error } = await getDb().rpc("porciones_venta_caja");
    if (error) throw error;
    return new Map(((data ?? []) as Array<{ producto_id: string; vendidas: number }>).map((fila) => [fila.producto_id, Number(fila.vendidas)]));
  } catch (error) {
    console.error("No se pudieron cargar las porciones vendidas en caja; se usa 0.", error);
    return new Map<string, number>();
  }
}

export async function listarProductos(): Promise<ProductoResumen[]> {
  const [{ data, error }, vendidas] = await Promise.all([getDb().rpc("resumen_productos"), porcionesEnCaja()]);
  if (error) throw new Error("No se pudieron cargar los productos.");
  return ((data ?? []) as Array<Record<string, unknown>>).map((fila) => {
    const stockMaximo = fila.stock_maximo === null ? null : Number(fila.stock_maximo);
    const confirmadas = Number(fila.confirmadas);
    const porValidar = Number(fila.por_validar);
    const enCaja = vendidas.get(String(fila.id)) ?? 0;
    return {
      id: String(fila.id),
      nombre: String(fila.nombre),
      precio: Number(fila.precio),
      activo: Boolean(fila.activo),
      disponible: stockMaximo === null ? null : Math.max(0, stockMaximo - confirmadas - porValidar - enCaja),
      stockMaximo,
      confirmadas,
      entregadas: Number(fila.entregadas),
      porValidar,
      enCaja,
    };
  });
}

/** Columnas de los productos de un pedido, para incrustar en un `select`. */
export const CAMPOS_ITEMS = "registro_items(producto_id,producto_nombre,precio_unitario,cantidad,productos(orden))";

export type ItemRegistro = { productoId: string; nombre: string; precio: number; cantidad: number };

function ordenDe(relacion: unknown) {
  const producto = (Array.isArray(relacion) ? relacion[0] : relacion) as { orden: number } | null | undefined;
  return producto?.orden ?? 0;
}

/** Deja los productos de un pedido en el orden del menú. El panel, el correo y la entrega usan esta misma lista. */
export function normalizarItems(filas: unknown): ItemRegistro[] {
  return ((filas ?? []) as Array<Record<string, unknown>>)
    .map((fila) => ({
      orden: ordenDe(fila.productos),
      item: {
        productoId: String(fila.producto_id),
        nombre: String(fila.producto_nombre),
        precio: Number(fila.precio_unitario),
        cantidad: Number(fila.cantidad),
      },
    }))
    .sort((a, b) => a.orden - b.orden || a.item.nombre.localeCompare(b.item.nombre, "es"))
    .map(({ item }) => item);
}

export type Vale = { id: string; usado: boolean };

/** El QR vigente de una compra pagada; `null` si todavía no se emitió. */
export async function obtenerVale(registroId: string): Promise<Vale | null> {
  const { data, error } = await getDb()
    .from("entradas")
    .select("id,usado")
    .eq("registro_id", registroId)
    .eq("anulada", false)
    .maybeSingle();
  if (error) throw new Error("No se pudo cargar el vale de la compra.");
  return data ? { id: data.id as string, usado: Boolean(data.usado) } : null;
}
