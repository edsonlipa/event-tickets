"use client";

import { MAX_PORCIONES, moneda } from "@/lib/pedido";

export type ProductoSelector = {
  id: string;
  nombre: string;
  precio: number;
  /** Máximo que se puede elegir de este producto; `null` si no tiene tope. */
  disponible: number | null;
};

export type Cantidades = Record<string, number>;

export function contarPorciones(cantidades: Cantidades) {
  return Object.values(cantidades).reduce((total, cantidad) => total + cantidad, 0);
}

export function SelectorProductos({ productos, cantidades, onCambio }: { productos: ProductoSelector[]; cantidades: Cantidades; onCambio: (cantidades: Cantidades) => void }) {
  const lleno = contarPorciones(cantidades) >= MAX_PORCIONES;

  function cambiar(id: string, cantidad: number) {
    onCambio({ ...cantidades, [id]: cantidad });
  }

  return (
    <ul className="space-y-3">
      {productos.map((producto) => {
        const cantidad = cantidades[producto.id] ?? 0;
        const agotado = producto.disponible === 0;
        const sinMas = producto.disponible !== null && cantidad >= producto.disponible;
        return (
          <li key={producto.id} className={`flex items-center justify-between gap-3 rounded-2xl border-2 py-3 pr-3 pl-4 transition-colors ${cantidad > 0 ? "border-event-green bg-event-snow/30" : "border-ink/15"}`}>
            <div className="min-w-0">
              <p className="[overflow-wrap:anywhere] text-lg leading-tight font-extrabold">{producto.nombre}</p>
              <p className="font-bold text-event-green tabular-nums">{moneda(Math.round(producto.precio * 100))}</p>
              {agotado ? (
                <p className="text-sm font-extrabold text-event-red">Agotado</p>
              ) : sinMas ? (
                <p className="text-sm font-semibold text-neutral-600">No quedan más porciones</p>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center">
              <button type="button" aria-label={`Quitar ${producto.nombre}`} onClick={() => cambiar(producto.id, cantidad - 1)} disabled={cantidad === 0} className="h-11 w-11 rounded-full border-2 border-event-green text-xl font-black text-event-green transition active:scale-95 disabled:opacity-25">−</button>
              <output aria-label={`Cantidad de ${producto.nombre}`} className="w-9 text-center text-lg font-black tabular-nums">{cantidad}</output>
              <button type="button" aria-label={`Agregar ${producto.nombre}`} onClick={() => cambiar(producto.id, cantidad + 1)} disabled={lleno || sinMas} className="h-11 w-11 rounded-full bg-event-green text-xl font-black text-white transition active:scale-95 disabled:opacity-25">+</button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
