/**
 * Lógica pura del pedido, compartida por el formulario, el panel, los correos y
 * la entrega. No importa nada a propósito: se verifica con `npm run test:pedido`
 * sin levantar Next ni Supabase.
 */

/** Tope por pedido. La base lo vuelve a comprobar en `crear_registro`. */
export const MAX_PORCIONES = 20;

/**
 * Porciones que la página ofrece en total, contando pagadas, pendientes y las de caja. Solo
 * limita el formulario (decisión de Edson, 20/12/2026): el servidor no lo comprueba.
 */
const TOPES_WEB: Record<string, number> = { "Papa rellena": 40, Torta: 36 };

/** Lo que el formulario deja elegir: el menor entre el tope de la base y el de la página. */
export function disponibleEnWeb(producto: { nombre: string; disponible: number | null; confirmadas: number; porValidar: number; enCaja?: number }) {
  const tope = TOPES_WEB[producto.nombre];
  if (tope === undefined) return producto.disponible;
  const quedan = Math.max(0, tope - producto.confirmadas - producto.porValidar - (producto.enCaja ?? 0));
  return producto.disponible === null ? quedan : Math.min(quedan, producto.disponible);
}

export type ItemPedido = { nombre: string; cantidad: number };

/** Los importes se suman en céntimos para no arrastrar errores de coma flotante. */
export function totalCentimos(items: Array<{ precio: number; cantidad: number }>) {
  return items.reduce((total, item) => total + Math.round(item.precio * 100) * item.cantidad, 0);
}

export function moneda(centimos: number) {
  return `S/ ${(centimos / 100).toFixed(2)}`;
}

/** «2 Chuletada · 1 Torta» */
export function resumirItems(items: ItemPedido[]) {
  return items.filter((item) => item.cantidad > 0).map((item) => `${item.cantidad} ${item.nombre}`).join(" · ");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Lee `[{ productoId, cantidad }]` de una fuente no confiable. Devuelve `null` si
 * algo no cuadra; las cantidades en cero se descartan.
 */
export function leerItems(valor: unknown): Array<{ productoId: string; cantidad: number }> | null {
  if (!Array.isArray(valor) || valor.length > 50) return null;
  const items: Array<{ productoId: string; cantidad: number }> = [];
  for (const entrada of valor) {
    const { productoId: recibido, cantidad } = (entrada ?? {}) as { productoId?: unknown; cantidad?: unknown };
    const productoId = typeof recibido === "string" ? recibido.toLowerCase() : "";
    if (!UUID.test(productoId)) return null;
    if (typeof cantidad !== "number" || !Number.isInteger(cantidad) || cantidad < 0 || cantidad > MAX_PORCIONES) return null;
    if (items.some((item) => item.productoId === productoId)) return null;
    if (cantidad > 0) items.push({ productoId, cantidad });
  }
  const total = items.reduce((suma, item) => suma + item.cantidad, 0);
  return total >= 1 && total <= MAX_PORCIONES ? items : null;
}
