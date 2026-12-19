import { NextResponse } from "next/server";

import { getAdminUser } from "@/lib/auth-admin";
import { getDb } from "@/lib/db";
import { leerItems, MAX_PORCIONES } from "@/lib/pedido";

/** Recibe el pedido completo como debe quedar; un producto ausente queda en cero. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  const body = await request.json().catch(() => null) as { items?: unknown } | null;
  const items = leerItems(body?.items);
  if (!items) {
    return NextResponse.json({ error: `El pedido debe tener entre 1 y ${MAX_PORCIONES} porciones.` }, { status: 400 });
  }
  const { id } = await params;
  const { data, error } = await getDb().rpc("ajustar_compra_pagada", {
    p_id: id,
    p_items: items.map((item) => ({ producto_id: item.productoId, cantidad: item.cantidad })),
    p_admin_id: admin.id,
  });
  if (error) {
    const esperado = error.code === "22023" || error.code === "P0001";
    return NextResponse.json({ error: esperado ? error.message : "No se pudo ajustar el pedido." }, { status: esperado ? 409 : 500 });
  }
  return NextResponse.json({ ajuste: data?.[0] ?? null });
}
