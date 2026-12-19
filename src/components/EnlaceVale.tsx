"use client";

import { useState } from "react";

import { copiarTexto } from "@/lib/portapapeles";

/**
 * Enlace del vale ya emitido. Va arriba de los comprobantes porque en una compra
 * confirmada el comprobante ya se revisó y lo que el operador necesita es
 * entregar el vale; abajo de la imagen quedaba fuera de la primera pantalla.
 */
export function EnlaceVale({ url, usado }: { url: string; usado: boolean }) {
  const [copia, setCopia] = useState<"" | "ok" | "error">("");

  async function copiar() {
    const copiado = await copiarTexto(url);
    setCopia(copiado ? "ok" : "error");
    window.setTimeout(() => setCopia(""), copiado ? 2200 : 6000);
  }

  return (
    <section className="mt-6">
      <h2 className="event-label">Vale del pedido</h2>
      <div className="rounded-2xl border border-ink/15 bg-white p-4">
        {usado && <p className="mb-2 inline-block rounded-full bg-event-green px-3 py-0.5 text-sm font-extrabold text-white">Ya entregado</p>}
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="block [overflow-wrap:anywhere] text-sm font-semibold text-event-green underline decoration-2 underline-offset-4"
        >
          {url}
        </a>
        <p className="mt-3">
          <button type="button" onClick={() => void copiar()} className="text-sm font-black text-event-green underline underline-offset-4">
            Copiar enlace
          </button>
          <span role="status" aria-live="polite" className={`ml-2 align-middle text-sm font-black ${copia === "error" ? "text-event-red" : "text-emerald-700"}`}>
            {copia === "ok" ? "¡Copiado!" : copia === "error" ? "Copia no permitida" : ""}
          </span>
        </p>
      </div>
    </section>
  );
}
