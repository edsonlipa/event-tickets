import { NextResponse } from "next/server";

import { obtenerSesionPuerta } from "@/lib/auth-puerta";
import { getDb } from "@/lib/db";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Entrega una venta en caja. La misma operación atómica que usa el escáner. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const sesion = await obtenerSesionPuerta();
  if (!sesion) return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "La venta no tiene un identificador válido." }, { status: 400 });
  const { data, error } = await getDb().rpc("entregar_venta_caja", { p_id: id, p_entregada_por: sesion.dispositivo });
  if (error) {
    console.error("No se pudo entregar la venta en caja.", error);
    return NextResponse.json({ error: "No se pudo entregar la venta." }, { status: 500 });
  }
  const resultado = (data as Array<{ resultado: string }> | null)?.[0]?.resultado;
  if (resultado === "ya_usado") return NextResponse.json({ error: "Esta venta ya estaba entregada." }, { status: 409 });
  if (resultado !== "admitido") return NextResponse.json({ error: "La venta está anulada o no existe." }, { status: 409 });
  return NextResponse.json({ ok: true });
}
