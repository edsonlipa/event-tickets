import { NextResponse } from "next/server";

import { obtenerSesionPuerta } from "@/lib/auth-puerta";
import { MEDIOS_PAGO, productosCaja, totalesCaja, ventasCaja, type MedioPago } from "@/lib/caja-data";
import { getDb } from "@/lib/db";
import { leerItems } from "@/lib/pedido";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SIN_CACHE = { "cache-control": "no-store" };

export async function GET() {
  if (!(await obtenerSesionPuerta())) return NextResponse.json({ error: "No autorizado." }, { status: 401, headers: SIN_CACHE });
  try {
    const [productos, totales, ventas] = await Promise.all([productosCaja(), totalesCaja(), ventasCaja()]);
    return NextResponse.json({ productos, totales, ventas }, { headers: SIN_CACHE });
  } catch (error) {
    console.error("No se pudo cargar la caja.", error);
    return NextResponse.json({ error: "No se pudo cargar la caja." }, { status: 500, headers: SIN_CACHE });
  }
}

export async function POST(request: Request) {
  if (!(await obtenerSesionPuerta())) return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { id?: unknown; nota?: unknown; medioPago?: unknown; items?: unknown; total?: unknown } | null;
  const invalido = (mensaje: string) => NextResponse.json({ error: mensaje }, { status: 400 });

  const id = typeof body?.id === "string" && UUID.test(body.id) ? body.id.toLowerCase() : null;
  if (!id) return invalido("La venta no tiene un identificador válido.");
  const nota = typeof body?.nota === "string" ? body.nota.trim() : "";
  if (nota.length > 120) return invalido("La nota puede tener hasta 120 letras.");
  const medioPago = MEDIOS_PAGO.find((medio) => medio === body?.medioPago) as MedioPago | undefined;
  if (!medioPago) return invalido("Elige efectivo o Yape.");
  const items = leerItems(body?.items);
  if (!items) return invalido("La venta debe tener entre 1 y 20 porciones.");
  const total = body?.total;
  if (typeof total !== "number" || !Number.isFinite(total) || total <= 0 || total > 100000 || Math.abs(total * 100 - Math.round(total * 100)) > 1e-6) return invalido("El total de la venta no es válido.");

  const { data, error } = await getDb().rpc("registrar_venta_caja", {
    p_id: id,
    p_nota: nota,
    p_medio_pago: medioPago,
    p_items: items.map((item) => ({ producto_id: item.productoId, cantidad: item.cantidad })),
    p_total: Math.round(total * 100) / 100,
  });
  if (error) {
    // P0001 trae un mensaje pensado para mostrarse; 22xxx y 23514 son datos inválidos.
    if (error.code === "P0001") return NextResponse.json({ error: error.message }, { status: 409 });
    if (error.code === "23514" || error.code?.startsWith("22")) return invalido("La venta no es válida. Revisa el pedido.");
    console.error("No se pudo registrar la venta en caja.", error);
    return NextResponse.json({ error: "No se pudo registrar la venta." }, { status: 500 });
  }
  const venta = (data as Array<{ id: string; numero: number; total: number | string }> | null)?.[0];
  if (!venta) return NextResponse.json({ error: "No se pudo registrar la venta." }, { status: 500 });
  return NextResponse.json({ id: venta.id, numero: venta.numero, total: Number(venta.total) }, { status: 201 });
}
