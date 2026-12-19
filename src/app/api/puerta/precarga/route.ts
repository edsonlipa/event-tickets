import { NextResponse } from "next/server";

import { obtenerSesionPuerta } from "@/lib/auth-puerta";
import { getDb } from "@/lib/db";
import { CAMPOS_ITEMS, normalizarItems } from "@/lib/pedido-data";

const POR_PAGINA = 1000;

type Compra = { nombre_pagador: string; registro_items: unknown };

// La API de Supabase corta en 1000 filas sin avisar. Un vale que quedara fuera
// saldría como «no válido» sin conexión, así que la lista se lee por páginas.
async function leerVales() {
  const vales = [];
  let ultimo = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const { data, error } = await getDb()
      .from("entradas")
      .select(`id,usado,usado_at,registros(nombre_pagador,${CAMPOS_ITEMS})`)
      .eq("anulada", false)
      .gt("id", ultimo)
      .order("id")
      .limit(POR_PAGINA);
    if (error) return null;
    if (data.length === 0) return vales;
    vales.push(...data);
    ultimo = data[data.length - 1].id;
  }
}

export async function GET() {
  if (!(await obtenerSesionPuerta())) return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  const vales = await leerVales();
  if (!vales) return NextResponse.json({ error: "No se pudo preparar la lista." }, { status: 500 });
  return NextResponse.json({ entradas: vales.map((vale) => {
    const relacion = vale.registros as unknown as Compra | Compra[] | null;
    const compra = Array.isArray(relacion) ? relacion[0] : relacion;
    const pedido = normalizarItems(compra?.registro_items).map(({ nombre, cantidad }) => ({ nombre, cantidad }));
    return { token: vale.id, pedido, nombreComprador: compra?.nombre_pagador, usado: vale.usado, ingresoAt: vale.usado_at };
  }) });
}
