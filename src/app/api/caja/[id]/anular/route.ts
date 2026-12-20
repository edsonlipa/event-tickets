import { NextResponse } from "next/server";

import { obtenerSesionPuerta } from "@/lib/auth-puerta";
import { getDb } from "@/lib/db";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await obtenerSesionPuerta())) return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "La venta no tiene un identificador válido." }, { status: 400 });
  const { data, error } = await getDb().rpc("anular_venta_caja", { p_id: id });
  if (error) {
    console.error("No se pudo anular la venta en caja.", error);
    return NextResponse.json({ error: "No se pudo anular la venta." }, { status: 500 });
  }
  if (data !== true) return NextResponse.json({ error: "La venta ya estaba anulada." }, { status: 409 });
  return NextResponse.json({ ok: true });
}
