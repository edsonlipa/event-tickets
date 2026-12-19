import { NextResponse } from "next/server";

import { obtenerSesionPuerta } from "@/lib/auth-puerta";
import { palabrasDeBusqueda } from "@/lib/busqueda";
import { getDb } from "@/lib/db";
import { resumirItems } from "@/lib/pedido";
import { CAMPOS_ITEMS, normalizarItems } from "@/lib/pedido-data";

type Pedido = {
  id: string;
  nombre_pagador: string;
  celular: string;
  status: string;
  entradas: Array<{ usado: boolean; anulada: boolean }>;
  registro_items: unknown;
};

export async function GET(request: Request) {
  if (!(await obtenerSesionPuerta())) return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  const q = new URL(request.url).searchParams.get("q")?.trim() ?? "";
  if (q.length < 2 || q.length > 80) return NextResponse.json({ resultados: [] });
  const { data, error } = await getDb()
    .rpc("buscar_registros", { p_palabras: palabrasDeBusqueda(q) })
    .select(`id,nombre_pagador,celular,status,entradas(usado,anulada),${CAMPOS_ITEMS}`);
  if (error) return NextResponse.json({ error: "No se pudo buscar." }, { status: 500 });
  return NextResponse.json({
    resultados: ((data ?? []) as unknown as Pedido[]).map((registro) => ({
      id: registro.id,
      nombreComprador: registro.nombre_pagador,
      celularUltimos3: registro.celular.slice(-3),
      estadoPago: registro.status,
      pedido: resumirItems(normalizarItems(registro.registro_items)),
      entregado: registro.entradas.some((vale) => vale.usado && !vale.anulada),
    })),
  });
}
