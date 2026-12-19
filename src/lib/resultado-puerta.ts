import { formatearHora } from "@/lib/fecha";
import type { ItemPedido } from "@/lib/pedido";

export type ResultadoPuerta = {
  resultado: "admitido" | "ya_usado" | "anulada" | "no_existe";
  /** Todo lo que hay que entregar, en el orden del menú. */
  pedido?: ItemPedido[] | null;
  nombre_comprador?: string | null;
  ingreso_at?: string | null;
};

const MOTIVOS: Record<Exclude<ResultadoPuerta["resultado"], "admitido">, string> = {
  ya_usado: "Pedido ya entregado",
  anulada: "Vale anulado",
  no_existe: "Vale no válido",
};

export function presentarResultadoPuerta(resultado: ResultadoPuerta) {
  const admitido = resultado.resultado === "admitido";
  return {
    admitido,
    titulo: admitido ? "ENTREGAR" : "NO ENTREGAR",
    pedido: resultado.pedido ?? [],
    nombre: resultado.nombre_comprador ?? null,
    motivo: resultado.resultado === "admitido" ? null : MOTIVOS[resultado.resultado],
    hora: resultado.ingreso_at ? `Entregado a las ${formatearHora(resultado.ingreso_at)}` : null,
  };
}
