"use client";

import NextImage from "next/image";
import { ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { LoginPuerta } from "@/components/LoginPuerta";
import { formatearHora } from "@/lib/fecha";
import { MAX_PORCIONES, moneda, resumirItems, totalCentimos } from "@/lib/pedido";

type MedioPago = "efectivo" | "yape";
type Producto = { id: string; nombre: string; precio: number; quedan: number | null };
type Totales = Record<MedioPago, { ventas: number; total: number }>;
type Venta = { id: string; numero: number; nota: string | null; medioPago: MedioPago; total: number; createdAt: string; pedido: string; estado: "por_entregar" | "entregada" | "anulada" };
type DatosCaja = { productos: Producto[]; totales: Totales; ventas: Venta[] };
type Confirmacion = { id: string; nota: string; medio: MedioPago; lineas: Array<{ productoId: string; nombre: string; precio: number; cantidad: number }>; centimos: number };
type Mensaje = { tipo: "ok" | "error"; texto: string };
/** Entrega o anulación en curso sobre una venta de la lista. */
type Accion = { id: string; tipo: "entregar" | "anular"; enviando: boolean; error: string };

export type EventoCaja = { yapeNumero: string; yapeTitular: string; yapeQrUrl: string | null };

const ETIQUETA: Record<MedioPago, string> = { efectivo: "Efectivo", yape: "Yape" };
const ERROR_RED = "No se registró la venta. Revisa tu conexión y vuelve a tocar «Pago recibido».";
const AVISO_DUDOSA = "La venta anterior pudo quedar registrada. Míralo en «Por entregar» antes de volver a cobrar.";
const ESPERA_MAXIMA_MS = 20000;
// Quien entrega puede usar otro celular: así ve las ventas nuevas sin recargar.
const ACTUALIZAR_CADA_MS = 15000;

/** `crypto.randomUUID` solo existe en contextos seguros; por IP en la red local hace falta el respaldo. */
function nuevoId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Compara el pedido de una confirmación con otro: mismo producto, misma cantidad, mismo precio. */
function mismoPedido(a: Confirmacion["lineas"], b: Confirmacion["lineas"]) {
  return a.length === b.length && a.every((linea) => b.some((otra) => otra.productoId === linea.productoId && otra.cantidad === linea.cantidad && otra.precio === linea.precio));
}

async function enviarJson(url: string, cuerpo: unknown = {}) {
  const control = new AbortController();
  const temporizador = setTimeout(() => control.abort(), ESPERA_MAXIMA_MS);
  try {
    return await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cuerpo), signal: control.signal });
  } finally { clearTimeout(temporizador); }
}

async function mensajeDe(respuesta: Response, porDefecto: string) {
  const cuerpo = (await respuesta.json().catch(() => null)) as { error?: unknown } | null;
  return typeof cuerpo?.error === "string" && cuerpo.error ? cuerpo.error : porDefecto;
}

function Ventana({ titulo, children, pie, onCerrar, nivel = 50 }: { titulo: string; children: ReactNode; pie?: ReactNode; onCerrar?: () => void; nivel?: number }) {
  const panel = useRef<HTMLDivElement>(null);
  const cerrar = useRef(onCerrar);
  useEffect(() => { cerrar.current = onCerrar; });
  useEffect(() => {
    const anterior = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.focus();
    const teclado = (event: KeyboardEvent) => { if (event.key === "Escape") cerrar.current?.(); };
    document.addEventListener("keydown", teclado);
    return () => { document.removeEventListener("keydown", teclado); document.body.style.overflow = overflow; anterior?.focus?.(); };
  }, []);
  return (
    <div className="fixed inset-0 flex items-end justify-center bg-ink/60 sm:items-center sm:p-4" style={{ zIndex: nivel }}>
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={titulo} className="flex max-h-[94dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-white outline-none sm:rounded-3xl">
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 bajo:px-4 bajo:py-3">{children}</div>
        {pie && <div className="shrink-0 space-y-2 border-t-2 border-ink/10 bg-white px-5 pt-3 bajo:px-4 bajo:pt-2" style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))" }}>{pie}</div>}
      </div>
    </div>
  );
}

export function Caja({ evento }: { evento: EventoCaja }) {
  const [nota, setNota] = useState("");
  const [datos, setDatos] = useState<DatosCaja | null>(null);
  const [errorCarga, setErrorCarga] = useState(false);
  const [cantidades, setCantidades] = useState<Record<string, number>>({});
  const [mensaje, setMensaje] = useState<Mensaje | null>(null);
  const [confirmacion, setConfirmacion] = useState<Confirmacion | null>(null);
  const [errorConfirmacion, setErrorConfirmacion] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [sesionVencida, setSesionVencida] = useState(false);
  const [accion, setAccion] = useState<Accion | null>(null);
  const secuencia = useRef(0);
  const enviandoRef = useRef(false);
  const accionandoRef = useRef(false);
  const avisoRef = useRef<HTMLParagraphElement>(null);
  // Cobro cuya respuesta se perdió: no se sabe si la base lo guardó. La siguiente
  // lectura lo aclara y, mientras tanto, cobrar lo mismo reutiliza su `id`.
  const dudosa = useRef<Confirmacion | null>(null);

  // Cada lectura lleva un número: si una respuesta lenta llega después de otra
  // más reciente (p. ej. tras registrar una venta), se descarta. Nunca toca el
  // pedido en curso, salvo para quitar productos que ya no existen.
  const cargar = useCallback(async () => {
    const mia = ++secuencia.current;
    try {
      const respuesta = await fetch("/api/caja", { cache: "no-store" });
      if (mia !== secuencia.current) return;
      if (respuesta.status === 401) { setSesionVencida(true); return; }
      if (!respuesta.ok) throw new Error("lectura");
      const nuevos = (await respuesta.json()) as DatosCaja;
      if (mia !== secuencia.current) return;
      setDatos(nuevos);
      setErrorCarga(false);
      setCantidades((previas) => {
        const ids = new Set(nuevos.productos.map((producto) => producto.id));
        const vigentes = Object.entries(previas).filter(([id]) => ids.has(id));
        return vigentes.length === Object.keys(previas).length ? previas : Object.fromEntries(vigentes);
      });
      const pendiente = dudosa.current;
      const guardada = pendiente && !enviandoRef.current ? nuevos.ventas.find((venta) => venta.id === pendiente.id) : undefined;
      if (pendiente && guardada) {
        dudosa.current = null;
        setConfirmacion((abierta) => (abierta?.id === pendiente.id ? null : abierta));
        setCantidades((previas) => {
          const elegidas = Object.entries(previas).filter(([, cantidad]) => cantidad > 0);
          const igual = elegidas.length === pendiente.lineas.length && pendiente.lineas.every((linea) => previas[linea.productoId] === linea.cantidad);
          return igual ? {} : previas;
        });
        setNota((actual) => (actual.trim() === pendiente.nota ? "" : actual));
        setMensaje({ tipo: "ok", texto: `La venta anterior sí quedó registrada: n.º ${guardada.numero} · ${moneda(pendiente.centimos)}` });
      }
    } catch {
      if (mia === secuencia.current) setErrorCarga(true);
    }
  }, []);

  useEffect(() => {
    const inicio = setTimeout(() => void cargar(), 0);
    const periodico = setInterval(() => { if (document.visibilityState === "visible") void cargar(); }, ACTUALIZAR_CADA_MS);
    const alVolver = () => { if (document.visibilityState === "visible") void cargar(); };
    const alMostrar = (event: PageTransitionEvent) => { if (event.persisted) void cargar(); };
    document.addEventListener("visibilitychange", alVolver);
    window.addEventListener("pageshow", alMostrar);
    return () => { clearTimeout(inicio); clearInterval(periodico); document.removeEventListener("visibilitychange", alVolver); window.removeEventListener("pageshow", alMostrar); };
  }, [cargar]);

  // Al cerrar la confirmación, el resultado tiene que quedar a la vista.
  useEffect(() => { avisoRef.current?.scrollIntoView({ block: "nearest" }); }, [mensaje]);

  const productos = datos?.productos ?? [];
  const lineas = productos.filter((producto) => (cantidades[producto.id] ?? 0) > 0).map((producto) => ({ productoId: producto.id, nombre: producto.nombre, precio: producto.precio, cantidad: cantidades[producto.id] }));
  const porciones = lineas.reduce((suma, linea) => suma + linea.cantidad, 0);
  const centimos = totalCentimos(lineas);
  const lleno = porciones >= MAX_PORCIONES;
  const ventas = datos?.ventas ?? [];
  // Se entrega por orden de llegada; lo ya resuelto va debajo, lo último primero.
  const porEntregar = ventas.filter((venta) => venta.estado === "por_entregar").reverse();
  const resueltas = ventas.filter((venta) => venta.estado !== "por_entregar");

  function cambiar(id: string, cantidad: number) {
    setMensaje(null);
    setCantidades((previas) => ({ ...previas, [id]: cantidad }));
  }

  function abrirConfirmacion(medio: MedioPago) {
    if (porciones === 0) return;
    setMensaje(null);
    setErrorConfirmacion("");
    const anterior = dudosa.current;
    const id = anterior && anterior.medio === medio && mismoPedido(anterior.lineas, lineas) ? anterior.id : nuevoId();
    setConfirmacion({ id, nota: nota.trim(), medio, lineas, centimos });
  }

  // Tras un fallo de red no se sabe si la venta llegó: volver sin avisar invitaría a
  // cobrarla otra vez con un id nuevo.
  function volver() {
    if (dudosa.current) { setMensaje({ tipo: "error", texto: AVISO_DUDOSA }); void cargar(); }
    setErrorConfirmacion("");
    setConfirmacion(null);
  }

  async function cobrar() {
    if (enviandoRef.current || !confirmacion) return;
    enviandoRef.current = true;
    setEnviando(true);
    setErrorConfirmacion("");
    const venta = confirmacion;
    try {
      const respuesta = await enviarJson("/api/caja", {
        id: venta.id,
        nota: venta.nota,
        medioPago: venta.medio,
        items: venta.lineas.map((linea) => ({ productoId: linea.productoId, cantidad: linea.cantidad })),
        total: venta.centimos / 100,
      });
      if (respuesta.ok) {
        dudosa.current = null;
        const cuerpo = (await respuesta.json().catch(() => null)) as { numero?: unknown; total?: unknown } | null;
        const cobrado = typeof cuerpo?.total === "number" ? Math.round(cuerpo.total * 100) : venta.centimos;
        setCantidades({});
        setNota("");
        setConfirmacion(null);
        setMensaje({ tipo: "ok", texto: `Venta n.º ${cuerpo?.numero ?? ""} registrada: ${moneda(cobrado)}. Dale ese número al cliente.` });
        void cargar();
      } else if (respuesta.status === 401) {
        setErrorConfirmacion("Tu sesión venció. Ingresa el PIN y vuelve a tocar «Pago recibido».");
        setSesionVencida(true);
      } else if (respuesta.status >= 500) {
        dudosa.current = venta;
        setErrorConfirmacion(ERROR_RED);
      } else {
        // La venta no se registró: se muestra el motivo y la próxima usa otro id.
        if (dudosa.current?.id === venta.id) dudosa.current = null;
        setMensaje({ tipo: "error", texto: await mensajeDe(respuesta, "No se pudo registrar la venta.") });
        setConfirmacion(null);
        void cargar();
      }
    } catch {
      dudosa.current = venta;
      setErrorConfirmacion(ERROR_RED);
    } finally {
      enviandoRef.current = false;
      setEnviando(false);
    }
  }

  async function accionar(id: string, tipo: Accion["tipo"]) {
    if (accionandoRef.current) return;
    accionandoRef.current = true;
    setAccion({ id, tipo, enviando: true, error: "" });
    const fallo = `No se pudo ${tipo} la venta. Revisa tu conexión e inténtalo de nuevo.`;
    const fallar = (error: string) => setAccion({ id, tipo, enviando: false, error });
    try {
      const respuesta = await enviarJson(`/api/caja/${id}/${tipo}`);
      if (respuesta.ok) {
        // Los botones siguen bloqueados hasta que la lista muestre el cambio.
        await cargar();
        setAccion(null);
      } else if (respuesta.status === 401) {
        fallar("Tu sesión venció. Ingresa el PIN y vuelve a intentar.");
        setSesionVencida(true);
      } else {
        fallar(respuesta.status >= 500 ? fallo : await mensajeDe(respuesta, fallo));
        if (respuesta.status < 500) void cargar();
      }
    } catch {
      fallar(fallo);
    } finally {
      accionandoRef.current = false;
    }
  }

  function fila(venta: Venta) {
    const propia = accion?.id === venta.id ? accion : null;
    const anulada = venta.estado === "anulada";
    return (
      <li key={venta.id} className={`rounded-2xl border-2 bg-white p-3 ${venta.estado === "por_entregar" ? "border-event-green" : "border-ink/15"}`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className={`text-xl leading-tight font-black [overflow-wrap:anywhere] ${anulada ? "text-neutral-500 line-through" : ""}`}>N.º {venta.numero}</p>
            <p className={`font-bold [overflow-wrap:anywhere] ${anulada ? "text-neutral-500 line-through" : ""}`}>{venta.pedido}</p>
            {venta.nota && <p className="text-sm font-semibold [overflow-wrap:anywhere]">{venta.nota}</p>}
            <p className="text-sm text-neutral-600">{formatearHora(venta.createdAt)} · {ETIQUETA[venta.medioPago]}</p>
          </div>
          <div className="shrink-0 text-right">
            <p className={`font-black tabular-nums ${anulada ? "text-neutral-500 line-through" : ""}`}>{moneda(Math.round(venta.total * 100))}</p>
            {anulada && <span className="mt-1 inline-block rounded-full bg-red-50 px-2 py-0.5 text-xs font-extrabold text-event-red">Anulada</span>}
            {venta.estado === "entregada" && <span className="mt-1 inline-block rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-extrabold text-emerald-800">Entregada</span>}
          </div>
        </div>
        {!anulada && (propia?.tipo === "anular" ? (
          <div className="mt-3 space-y-2">
            <p className="text-sm font-bold">¿Anular esta venta?</p>
            <div className="flex gap-3">
              <button type="button" disabled={propia.enviando} onClick={() => void accionar(venta.id, "anular")} className="min-h-11 flex-1 rounded-full bg-event-red px-4 text-sm font-extrabold text-white disabled:opacity-50">{propia.enviando ? "Anulando…" : "Sí, anular"}</button>
              <button type="button" disabled={propia.enviando} onClick={() => setAccion(null)} className="min-h-11 flex-1 rounded-full border-2 border-event-green px-4 text-sm font-extrabold text-event-green disabled:opacity-50">No</button>
            </div>
          </div>
        ) : (
          <div className="mt-3 flex gap-3">
            {venta.estado === "por_entregar" && <button type="button" disabled={accion?.enviando} onClick={() => void accionar(venta.id, "entregar")} className="min-h-12 flex-1 rounded-full bg-event-green px-4 font-extrabold text-white disabled:opacity-50">{propia?.enviando ? "Entregando…" : "Entregar"}</button>}
            <button type="button" disabled={accion?.enviando} onClick={() => setAccion({ id: venta.id, tipo: "anular", enviando: false, error: "" })} className="min-h-11 rounded-full border-2 border-event-red px-4 text-sm font-extrabold text-event-red disabled:opacity-40">Anular</button>
          </div>
        ))}
        {!anulada && propia?.error && <p role="alert" className="mt-2 rounded-xl bg-red-50 p-2 text-sm font-semibold text-red-800">{propia.error}</p>}
      </li>
    );
  }

  const totales = datos?.totales;
  const centimosDe = (medio: MedioPago) => Math.round((totales?.[medio].total ?? 0) * 100);

  return (
    <main className="min-h-dvh bg-cream px-4 pt-4 text-ink sm:px-6" style={{ paddingBottom: "calc(2rem + env(safe-area-inset-bottom))" }}>
      <div className="mx-auto max-w-xl space-y-4">
        <header>
          <h1 className="text-2xl font-black">Venta en caja</h1>
        </header>

        <section aria-labelledby="titulo-pedido">
          <h2 id="titulo-pedido" className="sr-only">Pedido</h2>
          {lleno && <p className="text-sm font-semibold text-neutral-600">Máximo {MAX_PORCIONES} porciones por venta.</p>}
          {errorCarga && (
            <p role="alert" className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">
              <span>{datos ? "No se pudo actualizar. Se muestran los últimos datos." : "No se pudieron cargar los productos. Revisa tu conexión."}</span>
              <button type="button" onClick={() => void cargar()} className="min-h-11 shrink-0 font-extrabold underline underline-offset-4">Reintentar</button>
            </p>
          )}
          {!datos && !errorCarga && <p className="mt-3 text-sm font-semibold text-neutral-600">Cargando productos…</p>}
          <ul className="space-y-2">
            {productos.map((producto) => {
              const cantidad = cantidades[producto.id] ?? 0;
              const agotado = producto.quedan !== null && producto.quedan <= 0;
              return (
                <li key={producto.id} className={`flex items-center justify-between gap-3 rounded-2xl border-2 bg-white py-2 pr-3 pl-4 transition-colors ${cantidad > 0 ? "border-event-green" : "border-ink/15"}`}>
                  <div className="min-w-0">
                    <p className="[overflow-wrap:anywhere] text-lg leading-tight font-extrabold">{producto.nombre}</p>
                    <p className="font-bold text-event-green tabular-nums">{moneda(Math.round(producto.precio * 100))}</p>
                    {producto.quedan !== null && (agotado ? <p className="text-sm font-extrabold text-event-red">Agotado según el sistema</p> : <p className="text-sm font-semibold text-neutral-600">Quedan {producto.quedan}</p>)}
                  </div>
                  <div className="flex shrink-0 items-center">
                    <button type="button" aria-label={`Quitar ${producto.nombre}`} onClick={() => cambiar(producto.id, cantidad - 1)} disabled={cantidad === 0} className="h-11 w-11 rounded-full border-2 border-event-green text-xl font-black text-event-green transition active:scale-95 disabled:opacity-25">−</button>
                    <output aria-label={`Cantidad de ${producto.nombre}`} className="w-9 text-center text-lg font-black tabular-nums">{cantidad}</output>
                    <button type="button" aria-label={`Agregar ${producto.nombre}`} onClick={() => cambiar(producto.id, cantidad + 1)} disabled={lleno} className="h-11 w-11 rounded-full bg-event-green text-xl font-black text-white transition active:scale-95 disabled:opacity-25">+</button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <section aria-label="Cobro" className="space-y-3 rounded-3xl border-2 border-event-green bg-white p-4">
          {mensaje && <p ref={avisoRef} role={mensaje.tipo === "ok" ? "status" : "alert"} className={`rounded-xl p-3 text-sm font-extrabold ${mensaje.tipo === "ok" ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{mensaje.texto}</p>}
          <label className="block"><span className="event-label">Notas (opcional)</span><input value={nota} onChange={(event) => setNota(event.target.value)} maxLength={120} autoComplete="off" autoCapitalize="sentences" className="event-input min-h-12" /></label>
          <p className="flex flex-wrap items-baseline justify-between gap-x-3"><span className="text-sm font-bold text-ink/70">{porciones === 0 ? "Elige productos para cobrar" : `Total · ${porciones} ${porciones === 1 ? "porción" : "porciones"}`}</span><strong className="text-3xl leading-tight font-black whitespace-nowrap tabular-nums">{moneda(centimos)}</strong></p>
          <div className="grid grid-cols-2 gap-3">
            <button type="button" disabled={porciones === 0} onClick={() => abrirConfirmacion("efectivo")} className="event-button-dark min-h-14 px-2 text-lg">Efectivo</button>
            <button type="button" disabled={porciones === 0} onClick={() => abrirConfirmacion("yape")} className="event-button min-h-14 px-2 text-lg">Yape</button>
          </div>
        </section>

        <section aria-labelledby="titulo-por-entregar">
          <h2 id="titulo-por-entregar" className="text-xl font-black">Por entregar{porEntregar.length > 0 && ` (${porEntregar.length})`}</h2>
          {datos && porEntregar.length === 0 && <p className="mt-2 text-sm text-neutral-600">No hay ventas por entregar.</p>}
          <ul className="mt-3 space-y-3">{porEntregar.map(fila)}</ul>
        </section>

        <section aria-labelledby="titulo-recientes">
          <h2 id="titulo-recientes" className="text-xl font-black">Últimas ventas</h2>
          {datos && resueltas.length === 0 && <p className="mt-2 text-sm text-neutral-600">Aquí quedan las entregadas y las anuladas.</p>}
          <ul className="mt-3 space-y-3">{resueltas.map(fila)}</ul>
        </section>

        <section aria-labelledby="titulo-totales">
          <h2 id="titulo-totales" className="text-xl font-black">Totales del día</h2>
          <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
            {[{ nombre: "Efectivo", valor: centimosDe("efectivo"), ventas: totales?.efectivo.ventas }, { nombre: "Yape", valor: centimosDe("yape"), ventas: totales?.yape.ventas }, { nombre: "Suma", valor: centimosDe("efectivo") + centimosDe("yape"), ventas: totales ? totales.efectivo.ventas + totales.yape.ventas : undefined }].map((dato) => (
              <div key={dato.nombre} className="min-w-0 rounded-2xl bg-white p-3 shadow-[0_0_0_1px_rgb(28_43_74/.15)]">
                <dt className="text-sm font-bold text-ink/70">{dato.nombre}</dt>
                <dd className="mt-1 text-base font-black tabular-nums [overflow-wrap:anywhere] min-[360px]:text-lg">{moneda(dato.valor)}</dd>
                <dd className="text-xs text-neutral-600">{dato.ventas ?? 0} {dato.ventas === 1 ? "venta" : "ventas"}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>

      {confirmacion && (
        <Ventana
          titulo="Confirmar venta"
          onCerrar={enviando || sesionVencida ? undefined : volver}
          pie={<>
            {errorConfirmacion && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">{errorConfirmacion}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={enviando} onClick={volver} className="event-button-outline min-h-14 shrink-0 px-4 bajo:min-h-11">Volver</button>
              <button type="button" disabled={enviando} onClick={() => void cobrar()} className="event-button-dark min-h-14 min-w-40 flex-1 px-3 text-[clamp(0.95rem,4.4vw,1.125rem)] leading-tight bajo:min-h-11">{enviando ? "Registrando…" : "Pago recibido"}</button>
            </div>
          </>}
        >
          <h2 className="text-lg font-black text-event-green">Cobra con {ETIQUETA[confirmacion.medio]}</h2>
          <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-4">
            <p className="text-[clamp(2rem,min(12vw,9dvh),3rem)] leading-tight font-black whitespace-nowrap tabular-nums">{moneda(confirmacion.centimos)}</p>
            <p className="font-bold [overflow-wrap:anywhere]">{resumirItems(confirmacion.lineas)}</p>
          </div>
          {confirmacion.medio === "yape" && (
            // El cliente lo escanea desde este celular: el QR va tan grande como deje la
            // altura, y en pantallas bajas los datos pasan a su lado.
            <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 rounded-2xl border-2 border-ink/10 p-2 text-center bajo:mt-2">
              {evento.yapeQrUrl ? <NextImage src={evento.yapeQrUrl} alt={`QR de Yape de ${evento.yapeTitular}`} width={256} height={256} className="aspect-square w-[clamp(8.5rem,36dvh,16rem)] max-w-full object-contain" /> : <p className="text-sm font-bold">QR de Yape no disponible</p>}
              <div className="min-w-0 basis-40 grow">
                <strong className="block text-2xl leading-tight break-all">{evento.yapeNumero || "No disponible"}</strong>
                <p className="text-sm leading-tight text-neutral-600 [overflow-wrap:anywhere]">{evento.yapeTitular}</p>
              </div>
            </div>
          )}
        </Ventana>
      )}

      {sesionVencida && (
        <Ventana titulo="Sesión vencida" nivel={60}>
          <p className="event-kicker">Sesión vencida</p>
          <h2 className="mt-1 text-xl font-black">Vuelve a ingresar el PIN</h2>
          <p className="mt-2 text-sm text-neutral-600">Tu pedido sigue aquí. Al ingresar podrás continuar donde estabas.</p>
          <LoginPuerta alIngresar={() => { setSesionVencida(false); void cargar(); }} />
        </Ventana>
      )}
    </main>
  );
}
