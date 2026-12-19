import { getAdminUser } from "@/lib/auth-admin";
import { getDb } from "@/lib/db";
import { formatearFechaCsv } from "@/lib/fecha";
import { CAMPOS_ITEMS, listarProductos, normalizarItems } from "@/lib/pedido-data";

export const dynamic = "force-dynamic";

function celda(value: unknown) {
  let texto = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@]/.test(texto)) texto = `'${texto}`;
  return `"${texto.replaceAll('"', '""')}"`;
}

export async function GET() {
  if (!(await getAdminUser())) return Response.json({ error: "No autorizado." }, { status: 401 });
  const [{ data, error }, productos] = await Promise.all([
    getDb().from("registros").select(`id,nombre_pagador,celular,email,cantidad_total,monto_esperado,status,email_enviado,created_at,entradas(usado,anulada),${CAMPOS_ITEMS}`).order("created_at", { ascending: true }),
    listarProductos().catch(() => null),
  ]);
  if (error || !productos) return Response.json({ error: "No se pudo generar la exportación." }, { status: 500 });
  const encabezado = ["id", "nombre_pagador", "celular", "email", ...productos.map((producto) => producto.nombre), "cantidad_total", "monto_esperado", "status", "email_enviado", "entregado", "created_at", "created_at_peru"];
  const filas = ((data ?? []) as unknown as Array<Record<string, unknown>>).map((registro) => {
    const vales = (registro.entradas ?? []) as Array<{ usado: boolean; anulada: boolean }>;
    const cantidades = new Map(normalizarItems(registro.registro_items).map((item) => [item.productoId, item.cantidad]));
    return [
      registro.id, registro.nombre_pagador, registro.celular, registro.email,
      ...productos.map((producto) => cantidades.get(producto.id) ?? 0),
      registro.cantidad_total, registro.monto_esperado, registro.status, registro.email_enviado,
      vales.some((vale) => vale.usado && !vale.anulada) ? "si" : "no",
      registro.created_at, formatearFechaCsv(String(registro.created_at)),
    ];
  });
  const csv = `\uFEFF${[encabezado, ...filas].map((fila) => fila.map(celda).join(",")).join("\r\n")}\r\n`;
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=pedidos-evento.csv", "cache-control": "private, no-store" } });
}
