/* eslint-disable @next/next/no-img-element -- las vistas previas usan URLs blob locales */
"use client";

import NextImage from "next/image";
import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { TituloEvento } from "@/components/TituloEvento";
import { PieDePagina } from "@/components/PieDePagina";
import { contarPorciones, SelectorProductos, type Cantidades, type ProductoSelector } from "@/components/SelectorProductos";
import { sugerirCorreo } from "@/lib/dominio-correo";
import { MAX_PORCIONES, moneda, totalCentimos } from "@/lib/pedido";
import { copiarTexto } from "@/lib/portapapeles";

const sinSuscripcion = () => () => {};
const BORRADOR_KEY = "compra:borrador:v2";

// El navegador puede rechazar el almacenamiento por cuota o por bloqueo del
// usuario (Safari con "Bloquear todas las cookies", modo privado, políticas de
// empresa). El borrador es una comodidad, no parte de la compra: si no se puede
// guardar, la compra debe seguir. Incluso el `catch` del efecto de lectura
// necesita esta tolerancia, porque ahí `removeItem` vuelve a lanzar.
function leerBorrador() {
  try { return localStorage.getItem(BORRADOR_KEY); } catch { return null; }
}
function guardarBorrador(valor: string) {
  try { localStorage.setItem(BORRADOR_KEY, valor); } catch { /* se sigue sin borrador */ }
}
function olvidarBorrador() {
  try { localStorage.removeItem(BORRADOR_KEY); } catch { /* se sigue sin borrador */ }
}
const MAX_LADO = 1600;
// Vercel corta en 4,5 MB el cuerpo de la petición y responde antes de llegar a la
// API. Se deja margen para los demás campos.
const MAX_ENVIO_BYTES = 4 * 1024 * 1024;
type Evento = { nombre: string; fecha: string; lugar: string | null; mapaUrl: string | null; yapeNumero: string; yapeTitular: string; yapeQrUrl: string | null };
type Datos = { nombre: string; celular: string; email: string; cantidades: Cantidades };
type Pago = { id: string; monto: string; archivo: File | null; preview: string | null };
const inicio: Datos = { nombre: "", celular: "", email: "", cantidades: {} };
const pagoNuevo = (id: string, monto = ""): Pago => ({ id, monto, archivo: null, preview: null });
const centimos = (valor: string) => Math.round(Number(valor) * 100);

/**
 * Un borrador viejo puede traer productos retirados o más porciones de las que
 * quedan: solo se restaura lo que hoy se puede comprar.
 */
function cantidadesValidas(guardadas: unknown, productos: ProductoSelector[]): Cantidades {
  const origen = (guardadas ?? {}) as Record<string, unknown>;
  const validas: Cantidades = {};
  let restantes = MAX_PORCIONES;
  for (const producto of productos) {
    const cantidad = Math.min(restantes, producto.disponible ?? MAX_PORCIONES, Math.max(0, Math.floor(Number(origen[producto.id]) || 0)));
    if (cantidad > 0) validas[producto.id] = cantidad;
    restantes -= cantidad;
  }
  return validas;
}

async function comprimir(file: File) {
  const url = URL.createObjectURL(file);
  const imagen = await new Promise<HTMLImageElement>((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = url; });
  URL.revokeObjectURL(url);
  const escala = Math.min(1, MAX_LADO / Math.max(imagen.naturalWidth, imagen.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(imagen.naturalWidth * escala)); canvas.height = Math.max(1, Math.round(imagen.naturalHeight * escala));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Tu navegador no pudo preparar el comprobante.");
  context.fillStyle = "#fff"; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(imagen, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", .82));
  if (!blob) throw new Error(`No pudimos comprimir ${file.name}.`);
  return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "comprobante"}.jpg`, { type: "image/jpeg" });
}

function Campo({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="event-label">{label}</span>{children}</label>;
}

export function FormularioCompra({ evento, productos, correoSoporte }: { evento: Evento; productos: ProductoSelector[]; correoSoporte: string }) {
  const router = useRouter();
  const formDatos = useRef<HTMLFormElement>(null);
  const proximoPago = useRef(2);
  const [pasoElegido, setPaso] = useState<1 | 2>(1);
  const [datos, setDatos] = useState<Datos>(inicio);
  const pedido = productos.map((producto) => ({ ...producto, cantidad: datos.cantidades[producto.id] ?? 0 })).filter((item) => item.cantidad > 0);
  const total = totalCentimos(pedido);
  // Sin productos no hay nada que pagar: si el menú cambió con la página abierta,
  // se vuelve a elegir en vez de mostrar un pago de S/ 0.00.
  const paso = pasoElegido === 2 && pedido.length > 0 ? 2 : 1;
  const [pagos, setPagos] = useState<Pago[]>([pagoNuevo("pago-1", "0.00")]);
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [copia, setCopia] = useState<"" | "ok" | "error">("");
  // Los botones de envío nacen deshabilitados en el HTML del servidor y solo se
  // habilitan cuando React toma el control. Si el bundle no carga o la hidratación
  // falla, `Siguiente` haría un envío nativo del form: navegación a la misma URL y
  // pérdida de todo lo escrito. Deshabilitado tampoco dispara el envío implícito
  // al pulsar Enter.
  const hidratado = useSyncExternalStore(sinSuscripcion, () => true, () => false);
  // Por qué hay que volver a adjuntar un comprobante; vacío si no hace falta.
  const [avisoComprobante, setAvisoComprobante] = useState("");
  const [borradorListo, setBorradorListo] = useState(false);
  // Un dominio mal tecleado no falla al enviar: se detecta antes de cobrar.
  const correoSugerido = sugerirCorreo(datos.email);
  const suma = pagos.reduce((acum, pago) => acum + (Number.isFinite(centimos(pago.monto)) ? centimos(pago.monto) : 0), 0);
  const diferencia = total - suma;
  const listo = pedido.length > 0 && pagos.every((p) => p.archivo && Number(p.monto) > 0) && diferencia === 0;

  useEffect(() => {
    // Se restaura una sola vez: repetirlo borraría los comprobantes adjuntos.
    if (borradorListo) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raw = leerBorrador();
      if (!raw) {
        timer = setTimeout(() => setBorradorListo(true), 0);
        return () => { if (timer) clearTimeout(timer); };
      }
      const draft = JSON.parse(raw) as { paso?: number; datos?: Datos; pagos?: { monto: string }[] };
      if (!draft.datos || !Array.isArray(draft.pagos)) {
        olvidarBorrador();
        timer = setTimeout(() => setBorradorListo(true), 0);
        return () => { if (timer) clearTimeout(timer); };
      }
      const cantidades = cantidadesValidas(draft.datos.cantidades, productos);
      const enPago = draft.paso === 2 && contarPorciones(cantidades) > 0;
      timer = setTimeout(() => {
        setDatos({ nombre: String(draft.datos!.nombre ?? ""), celular: String(draft.datos!.celular ?? ""), email: String(draft.datos!.email ?? ""), cantidades });
        setPagos((draft.pagos!.length ? draft.pagos! : [{ monto: "0.00" }]).map((p, i) => ({ ...pagoNuevo(`pago-${i + 1}`), monto: String(p.monto) })));
        setPaso(enPago ? 2 : 1); setAvisoComprobante(enPago ? "Restauramos tus datos. Por seguridad, vuelve a seleccionar cada comprobante." : ""); proximoPago.current = Math.max(2, draft.pagos!.length + 1);
        setBorradorListo(true);
      }, 0);
    } catch {
      olvidarBorrador();
      timer = setTimeout(() => setBorradorListo(true), 0);
    }
    return () => { if (timer) clearTimeout(timer); };
  }, [borradorListo, productos]);

  useEffect(() => {
    if (!borradorListo) return;
    const vacio = paso === 1 && datos.nombre === "" && datos.celular === "" && datos.email === "" && contarPorciones(datos.cantidades) === 0 && pagos.length === 1;
    if (vacio) olvidarBorrador();
    else guardarBorrador(JSON.stringify({ paso, datos, pagos: pagos.map(({ monto }) => ({ monto })) }));
  }, [borradorListo, paso, datos, pagos]);

  useEffect(() => {
    if (pagos.length !== 1) return;
    const automatico = (total / 100).toFixed(2);
    if (pagos[0].monto === automatico) return;
    // El comprobante adjunto correspondía al total anterior: si el pedido cambia
    // se retira, para no registrar un monto que la imagen no respalda.
    const { archivo: adjunto, preview } = pagos[0];
    const timer = setTimeout(() => {
      if (preview) URL.revokeObjectURL(preview);
      setPagos((lista) => [{ ...lista[0], monto: automatico, archivo: null, preview: null }]);
      if (adjunto) setAvisoComprobante(`El total cambió a S/ ${automatico}. Adjunta el comprobante por ese monto.`);
    }, 0);
    return () => clearTimeout(timer);
  }, [pagos, total]);

  function cambiarPago(id: string, cambio: Partial<Pago>) { setPagos((lista) => lista.map((p) => p.id === id ? { ...p, ...cambio } : p)); }
  function archivo(id: string, file: File | null) { setPagos((lista) => lista.map((p) => { if (p.id !== id) return p; if (p.preview) URL.revokeObjectURL(p.preview); return { ...p, archivo: file, preview: file ? URL.createObjectURL(file) : null }; })); setAvisoComprobante(""); }
  function avisarCopia(estado: "ok" | "error") {
    setCopia(estado);
    window.setTimeout(() => setCopia(""), estado === "ok" ? 2200 : 6000);
  }
  async function copiar() {
    avisarCopia((await copiarTexto(evento.yapeNumero)) ? "ok" : "error");
  }
  async function enviar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!listo) return; setEnviando(true); setError("");
    try {
      const body = new FormData(); body.set("nombrePagador", datos.nombre.trim()); body.set("celular", datos.celular.trim()); body.set("email", datos.email.trim());
      body.set("items", JSON.stringify(pedido.map((item) => ({ productoId: item.id, cantidad: item.cantidad }))));
      let pesoTotal = 0;
      for (const p of pagos) {
        const comprobante = await comprimir(p.archivo!);
        pesoTotal += comprobante.size;
        body.append("comprobantes", comprobante); body.append("montosComprobantes", p.monto);
      }
      if (pesoTotal > MAX_ENVIO_BYTES) throw new Error("Las imágenes pesan demasiado. Usa capturas de pantalla del comprobante en lugar de fotos.");
      const response = await fetch("/api/registros", { method: "POST", body }); const result = await response.json().catch(() => ({})) as { id?: string; error?: string };
      if (!response.ok || !result.id) throw new Error(result.error ?? "No pudimos registrar tu compra.");
      olvidarBorrador(); router.push(`/gracias/${result.id}`);
    } catch (e) { setEnviando(false); setError(e instanceof Error ? e.message : "No pudimos registrar tu compra."); }
  }

  return <main data-compra-pasos className="event-compra-shell"><div className="mx-auto max-w-md">
    <header className="mb-4 rounded-3xl border-2 border-event-green bg-white p-5 pt-6"><TituloEvento nombre={evento.nombre} /><dl className="mt-5 grid grid-cols-2 gap-4 border-t-2 border-dashed border-ink/20 pt-4 text-center"><div><dt className="text-sm font-bold text-ink/70">Fecha y hora</dt><dd className="leading-tight font-extrabold text-balance text-event-green">{evento.fecha}</dd></div><div><dt className="text-sm font-bold text-ink/70">Lugar</dt><dd className="leading-tight font-extrabold text-balance [overflow-wrap:anywhere] text-event-green">{evento.lugar ?? "Por confirmar"}{evento.mapaUrl && <a href={evento.mapaUrl} target="_blank" rel="noopener noreferrer" className="mt-1 block text-sm font-bold underline decoration-2 underline-offset-4">Cómo llegar</a>}</dd></div></dl><div className="mt-4 border-t-2 border-dashed border-ink/20 pt-4"><div className="mb-2 flex items-center justify-between gap-3 text-sm font-extrabold"><span>Paso {paso} de 2 — {paso === 1 ? "Tu pedido" : "Pago"}</span><span className="rounded-full bg-event-yellow px-3 py-1 tabular-nums">Total {moneda(total)}</span></div><div className="grid grid-cols-2 gap-2" aria-hidden><span className="h-1.5 rounded-full bg-event-green" /><span className={`h-1.5 rounded-full ${paso === 2 ? "bg-event-green" : "bg-event-snow"}`} /></div></div></header>
    <div key={paso} className="motion-safe:animate-[step-in_.22s_ease-out]">{paso === 1 ?
      <form ref={formDatos} onSubmit={(e) => { e.preventDefault(); if (pedido.length === 0) { setError("Elige al menos una porción para continuar."); return; } if (formDatos.current?.reportValidity()) { setError(""); setPaso(2); } }} className="event-panel space-y-5"><div><h2 className="text-2xl font-black">Elige tu pedido</h2><p className="text-sm text-neutral-600">Recibirás un solo QR para recoger todo. Máximo {MAX_PORCIONES} porciones.</p></div>
        <SelectorProductos productos={productos} cantidades={datos.cantidades} onCambio={(cantidades) => { setError(""); setPaso(1); setDatos({ ...datos, cantidades: cantidadesValidas(cantidades, productos) }); }} />
        <Campo label="Nombre del comprador"><input aria-label="Nombre del comprador" required value={datos.nombre} onChange={(e) => setDatos({ ...datos, nombre: e.target.value })} maxLength={120} autoComplete="name" placeholder="María Fernández" className="ticket-input" /></Campo>
        <Campo label="Celular"><input aria-label="Celular" required value={datos.celular} onChange={(e) => setDatos({ ...datos, celular: e.target.value })} inputMode="tel" maxLength={30} autoComplete="tel" placeholder="999 888 777" className="ticket-input" /></Campo>
        <Campo label="Correo"><input aria-label="Correo" required value={datos.email} onChange={(e) => setDatos({ ...datos, email: e.target.value })} type="email" autoComplete="email" maxLength={254} placeholder="maria@correo.com" className="ticket-input" /><p className="mt-2 text-sm text-neutral-600">Revisa que tu correo esté bien escrito: ahí te enviaremos tu vale.</p></Campo>
        {error && <p role="alert" className="rounded-xl bg-event-red px-3 py-2 text-sm font-semibold text-white">{error}</p>}
        <div className="grid gap-3 pt-2"><button type="submit" disabled={!hidratado} className="event-button">{hidratado ? "Siguiente" : "Cargando…"}</button>{!hidratado && <p role="status" className="text-center text-xs font-bold text-neutral-600">Estamos preparando el formulario. Si este aviso no desaparece, revisa tu conexión y recarga la página.</p>}</div></form> :
      <form onSubmit={enviar} className="overflow-hidden rounded-3xl border-2 border-event-green bg-white"><section className="border-b-2 border-dashed border-ink/20 p-5"><div className="flex items-start justify-between gap-3"><div><h2 className="text-2xl font-black">Revisa tu compra</h2><p className="text-sm text-neutral-600">Confirma tus datos antes de pagar.</p></div><button type="button" onClick={() => setPaso(1)} className="text-xs font-black text-event-green underline decoration-2 underline-offset-4">Editar pedido</button></div><dl className="mt-5 grid gap-3 text-sm"><div><dt className="event-label">Comprador</dt><dd className="font-bold">{datos.nombre}</dd></div><div><dt className="event-label">Pedido</dt>{pedido.map((item) => <dd key={item.id} className="flex justify-between gap-3 font-bold"><span>{item.cantidad} × {item.nombre}</span><span>{moneda(totalCentimos([item]))}</span></dd>)}</div><div><dt className="event-label">Celular</dt><dd className="font-bold">{datos.celular}</dd></div><div><dt className="event-label">Correo</dt><dd className="break-all font-bold">{datos.email}</dd>{correoSugerido && <div role="alert" className="mt-2 rounded-xl border-2 border-event-red bg-white px-3 py-2 text-sm"><strong className="block font-black">¿Quisiste decir {correoSugerido}?</strong><span className="mt-1 block text-neutral-700">Si el correo está mal, tu vale no te llegará.</span><span className="mt-2 flex gap-4"><button type="button" onClick={() => { setDatos({ ...datos, email: correoSugerido }); }} className="font-black text-event-green underline decoration-2 underline-offset-4">Usar el corregido</button><button type="button" onClick={() => setPaso(1)} className="font-black text-neutral-600 underline decoration-2 underline-offset-4">Escribirlo yo</button></span></div>}</div></dl></section>
        <section className="p-5"><p className="event-kicker">Paga con Yape</p><h2 className="mb-5 text-xl font-black">Sigue estos pasos</h2><div className="mb-5 grid grid-cols-[7.25rem_1fr] gap-3 border-2 border-ink/10 p-3"><div className="grid aspect-square place-items-center bg-white p-1 text-center text-[.62rem] font-bold ring-1 ring-ink/10">{evento.yapeQrUrl ? <NextImage src={evento.yapeQrUrl} alt={`QR de Yape de ${evento.yapeTitular}`} width={116} height={116} className="h-full w-full object-contain" /> : <span>QR YAPE<br />NO DISPONIBLE</span>}</div><div className="min-w-0 self-center"><span className="event-label">Número Yape</span><strong className="block break-all text-xl">{evento.yapeNumero}</strong><button type="button" onClick={copiar} data-copia={copia || undefined} aria-label={copia === "ok" ? "Número copiado" : "Copiar número"} className="text-xs font-black text-event-green underline underline-offset-4">{copia === "ok" ? "Número copiado" : "Copiar número"}</button><span role="status" aria-live="polite" className={`ml-2 align-middle text-xs font-black ${copia === "error" ? "text-event-red" : "text-emerald-700"}`}>{copia === "ok" ? "¡Copiado!" : copia === "error" ? "Copia no permitida" : ""}</span><span className="event-label mt-3">Monto exacto</span><strong className="text-2xl">{moneda(total)}</strong><p className="text-xs text-neutral-600">{evento.yapeTitular}</p></div></div>{!evento.yapeQrUrl && <p className="event-note mb-5">El QR aún no está disponible. Yapea al número mostrado.</p>}
        <div className="space-y-4">{pagos.map((p, i) => <fieldset key={p.id} className="rounded-2xl border-2 border-ink/15 p-4"><legend className="px-1 text-sm font-extrabold">Pago {i + 1}</legend><div className="space-y-4"><Campo label="Monto pagado"><input aria-label={i ? `Monto pagado ${i + 1}` : "Monto pagado"} value={p.monto} onChange={(e) => cambiarPago(p.id, { monto: e.target.value })} readOnly={pagos.length === 1} inputMode="decimal" className="ticket-input read-only:text-neutral-600" /></Campo><label className="block"><span className="event-label">Comprobante</span><span onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); archivo(p.id, e.dataTransfer.files[0] ?? null); }} className="grid min-h-28 cursor-pointer grid-cols-[1fr_4.5rem] items-center gap-3 rounded-xl border-2 border-dashed border-event-green/50 p-3"><span className="text-sm font-bold">{p.archivo ? "Reemplazar imagen" : "Toma una foto o selecciona tu archivo"}<small className="mt-1 block font-normal text-neutral-600">JPG, PNG o WebP · máx. 5 MB</small></span>{p.preview ? <img src={p.preview} alt="Vista previa del comprobante" className="h-16 w-16 rounded-lg object-cover" /> : <span className="grid h-16 w-16 place-items-center rounded-lg bg-event-snow/60 text-3xl text-event-green" aria-hidden>↑</span>}<input aria-label={i ? `Comprobante ${i + 1}` : "Comprobante(s)"} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={(e) => archivo(p.id, e.target.files?.[0] ?? null)} /></span></label></div>{pagos.length > 1 && <button type="button" onClick={() => { if (p.preview) URL.revokeObjectURL(p.preview); setPagos((lista) => lista.filter((item) => item.id !== p.id)); }} className="mt-3 text-xs font-black text-event-red underline underline-offset-4">Quitar pago</button>}</fieldset>)}</div>
        <button type="button" onClick={() => setPagos((lista) => [...lista, pagoNuevo(`pago-${proximoPago.current++}`)])} className="mt-4 text-xs font-semibold text-neutral-600 underline decoration-1 underline-offset-4">¿Necesitas dividir el pago?</button>{avisoComprobante && <p role="status" className="mt-4 rounded-xl bg-event-yellow/40 p-3 text-sm font-semibold">{avisoComprobante}</p>}{diferencia !== 0 && <p role="status" className="mt-4 text-center text-sm font-bold text-event-red">{diferencia > 0 ? `Falta declarar ${moneda(diferencia)}.` : `El monto excede el total por ${moneda(Math.abs(diferencia))}.`}</p>}{error && <p role="alert" className="mt-4 rounded-xl bg-event-red px-3 py-2 text-sm font-semibold text-white">{error}</p>}<div className="mt-5 grid gap-3"><button type="submit" disabled={!hidratado || enviando || !listo} className="event-button">{!hidratado ? "Cargando…" : enviando ? "Preparando comprobantes…" : "Registrar compra"}</button></div><p className="mt-4 text-center text-xs text-neutral-600">Revisaremos tu pago y enviaremos un correo de recepción. La confirmación con tu vale llegará después.</p></section></form>}
    </div><div className="mt-4 rounded-3xl border-2 border-event-green bg-white px-5 py-4"><p className="text-center text-sm text-neutral-600">¿Tienes problemas con el registro? Escríbenos a <a href={`mailto:${correoSoporte}`} className="font-bold text-event-green underline decoration-2 underline-offset-4">{correoSoporte}</a></p><a href="/reenviar" className="mt-3 block text-center text-sm font-semibold text-event-green underline decoration-2 underline-offset-4">¿No llegó tu correo? Reenviar vale</a></div></div><PieDePagina /></main>;
}
