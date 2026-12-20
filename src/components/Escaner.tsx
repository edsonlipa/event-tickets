"use client";

import type { IScannerControls } from "@zxing/browser";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";

import { coincide } from "@/lib/busqueda";
import { resumirItems, type ItemPedido } from "@/lib/pedido";
import { presentarResultadoPuerta, type ResultadoPuerta } from "@/lib/resultado-puerta";

/** `numero` y `nota` son de las ventas en caja; las compras web no los tienen. */
type Precargada = { token: string; pedido: ItemPedido[]; nombreComprador: string; numero?: number; nota?: string | null; usado: boolean; ingresoAt: string | null };
type BarcodeDetectorLike = { detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>> };
type WakeLockLike = { release(): Promise<void> };
const CLAVE_LISTA = "puerta:precarga:v2";
const CLAVE_COLA = "puerta:cola:v1";
// Máximo de vales por petición que acepta `/api/puerta/marcar`.
const MAX_LOTE = 100;
// Las ventas en caja se cobran en otro celular: la lista se vuelve a leer sola.
const ACTUALIZAR_CADA_MS = 15000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function leerLocal<T>(key: string, fallback: T): T { try { return JSON.parse(localStorage.getItem(key) ?? "") as T; } catch { return fallback; } }
// El navegador puede rechazar la escritura por cuota o por bloqueo del usuario.
// La realimentación al guardia nunca debe depender de que esto funcione, así que
// se devuelve el resultado en vez de dejar escapar la excepción.
function guardarLocal(key: string, valor: string) { try { localStorage.setItem(key, valor); return true; } catch { return false; } }
function sonido(ok: boolean) { try { const context = new AudioContext(); const oscillator = context.createOscillator(); oscillator.frequency.value = ok ? 880 : 220; oscillator.connect(context.destination); oscillator.start(); oscillator.stop(context.currentTime + (ok ? 0.12 : 0.3)); } catch { /* la señal visual sigue funcionando */ } }
function marcarLocalUsado(token: string, ingresoAt?: string | null) { const lista = leerLocal<Precargada[]>(CLAVE_LISTA, []); return guardarLocal(CLAVE_LISTA, JSON.stringify(lista.map((item) => item.token === token ? { ...item, usado: true, ingresoAt: ingresoAt ?? item.ingresoAt } : item))); }
/** Ventas en caja que faltan entregar, por número. Lo que espera en la cola ya se entregó. */
function ventasPorRecoger(lista: Precargada[]) {
  const cola = new Set(leerLocal<string[]>(CLAVE_COLA, []));
  return lista.filter((item) => item.numero && !item.usado && !cola.has(item.token)).sort((a, b) => a.numero! - b.numero!);
}
async function prepararShellOffline() {
  if (!("serviceWorker" in navigator)) return;
  await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  const registration = await navigator.serviceWorker.ready;
  const worker = registration.active;
  if (!worker) return;
  const urls = performance.getEntriesByType("resource").map((entry) => entry.name).filter((url) => url.startsWith(location.origin) && (url.includes("/_next/") || url.endsWith("/manifest.json")));
  await new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    const timeout = window.setTimeout(resolve, 3000);
    channel.port1.onmessage = () => { window.clearTimeout(timeout); resolve(); };
    worker.postMessage({ type: "CACHE_URLS", urls }, [channel.port2]);
  });
}

export function Escaner({ siteUrl }: { siteUrl: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const procesando = useRef(false);
  const sincronizando = useRef(false);
  const controlesRef = useRef<IScannerControls | null>(null);
  // Cuenta las entregas hechas aquí: una lista pedida antes de una entrega ya no sirve.
  const entregas = useRef(0);
  const [resultado, setResultado] = useState<ResultadoPuerta | null>(null);
  const [modoOffline, setModoOffline] = useState(false);
  const [sinAlmacenamiento, setSinAlmacenamiento] = useState(false);
  const [torch, setTorch] = useState(false);
  const [torchDisponible, setTorchDisponible] = useState(false);
  const [track, setTrack] = useState<MediaStreamTrack | null>(null);
  const [errorCamara, setErrorCamara] = useState("");
  const [resultadosBusqueda, setResultadosBusqueda] = useState<Array<Record<string, unknown>>>([]);
  const [porRecoger, setPorRecoger] = useState<Precargada[]>([]);

  const cerrar = useCallback(() => { setResultado(null); procesando.current = false; }, []);
  // ENTREGAR se queda hasta que el personal lo cierre: ahí está la lista de lo que
  // falta poner en manos del comprador y el vale ya se consumió. El rechazo no
  // exige nada, así que se retira solo.
  const mostrar = useCallback((value: ResultadoPuerta) => { setResultado(value); const admitido = value.resultado === "admitido"; sonido(admitido); if (!admitido) window.setTimeout(cerrar, 2200); }, [cerrar]);
  const extraerToken = useCallback((texto: string) => { try { const actual = new URL(texto); const esperado = new URL(siteUrl); const token = actual.pathname.match(/^\/v\/([0-9a-f-]+)$/i)?.[1]; return actual.origin === esperado.origin && token && UUID.test(token) ? token : null; } catch { return UUID.test(texto) ? texto : null; } }, [siteUrl]);

  const quitar = useCallback((token: string) => { entregas.current += 1; setPorRecoger((lista) => lista.filter((item) => item.token !== token)); }, []);

  const precargar = useCallback(async () => {
    const antes = entregas.current;
    try {
      const response = await fetch("/api/puerta/precarga", { cache: "no-store" });
      if (!response.ok) return;
      const { entradas } = await response.json() as { entradas: Precargada[] };
      if (antes !== entregas.current) return;
      if (!guardarLocal(CLAVE_LISTA, JSON.stringify(entradas))) setSinAlmacenamiento(true);
      setPorRecoger(ventasPorRecoger(entradas));
      setModoOffline(false);
    } catch { setModoOffline(true); }
  }, []);

  const sincronizar = useCallback(async () => {
    if (sincronizando.current) return;
    sincronizando.current = true;
    try {
      for (;;) {
        const lote = leerLocal<string[]>(CLAVE_COLA, []).slice(0, MAX_LOTE);
        if (lote.length === 0) break;
        const response = await fetch("/api/puerta/marcar", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tokens: lote }) });
        if (!response.ok) break;
        const body = await response.json() as { resultados: Array<{ token: string; ingreso_at?: string | null }> };
        body.resultados.forEach((item) => { marcarLocalUsado(item.token, item.ingreso_at); quitar(item.token); });
        // Se quita solo lo enviado: mientras tanto pudo encolarse otro vale.
        const enviados = new Set(lote);
        if (!guardarLocal(CLAVE_COLA, JSON.stringify(leerLocal<string[]>(CLAVE_COLA, []).filter((token) => !enviados.has(token))))) { setSinAlmacenamiento(true); break; }
        setModoOffline(false);
      }
    } catch { setModoOffline(true); } finally { sincronizando.current = false; }
  }, [quitar]);

  const procesar = useCallback(async (texto: string) => {
    if (procesando.current) return; procesando.current = true;
    const token = extraerToken(texto); if (!token) return mostrar({ resultado: "no_existe" });
    quitar(token);
    if (navigator.onLine) { try { const response = await fetch("/api/puerta/marcar", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) }); if (response.ok) { const value = await response.json() as ResultadoPuerta; if (value.resultado === "admitido" || value.resultado === "ya_usado") marcarLocalUsado(token, value.ingreso_at); quitar(token); setModoOffline(false); void sincronizar(); return mostrar(value); } } catch { /* usa precarga */ } }
    setModoOffline(true);
    const lista = leerLocal<Precargada[]>(CLAVE_LISTA, []); const entrada = lista.find((item) => item.token === token); const cola = leerLocal<string[]>(CLAVE_COLA, []);
    if (!entrada) return mostrar({ resultado: "no_existe" });
    const vale = { pedido: entrada.pedido, nombre_comprador: entrada.nombreComprador };
    if (entrada.usado || cola.includes(token)) return mostrar({ resultado: "ya_usado", ...vale, ingreso_at: entrada.ingresoAt });
    // El aviso al guardia va siempre: si la cola no se puede persistir, el
    // vale es válido igualmente y lo que corresponde es advertirlo, no callar.
    if (!guardarLocal(CLAVE_COLA, JSON.stringify([...cola, token]))) setSinAlmacenamiento(true);
    mostrar({ resultado: "admitido", ...vale });
  }, [extraerToken, mostrar, quitar, sincronizar]);

  useEffect(() => {
    let stream: MediaStream | undefined; let controls: IScannerControls | undefined; let frame = 0; let wake: WakeLockLike | undefined;
    const iniciar = async () => {
      await prepararShellOffline();
      setPorRecoger(ventasPorRecoger(leerLocal<Precargada[]>(CLAVE_LISTA, [])));
      await precargar();
      await sincronizar();
      try { wake = await (navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<WakeLockLike> } }).wakeLock?.request("screen"); } catch { /* opcional */ }
      const video = videoRef.current; if (!video) return;
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setErrorCamara("La cámara necesita HTTPS. Abre el despliegue seguro; mientras tanto puedes usar la búsqueda manual.");
        return;
      }
      const Detector = (window as unknown as { BarcodeDetector?: new (options: { formats: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
      if (Detector) {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }); video.srcObject = stream; await video.play();
        const currentTrack = stream.getVideoTracks()[0]; setTrack(currentTrack); const caps = currentTrack.getCapabilities() as MediaTrackCapabilities & { torch?: boolean }; setTorchDisponible(caps.torch === true);
        const detector = new Detector({ formats: ["qr_code"] }); const loop = async () => { const found = await detector.detect(video); if (found[0]) void procesar(found[0].rawValue); frame = requestAnimationFrame(loop); }; frame = requestAnimationFrame(loop);
      } else {
        const { BrowserQRCodeReader } = await import("@zxing/browser"); controls = await new BrowserQRCodeReader().decodeFromConstraints({ video: { facingMode: "environment" } }, video, (found) => { if (found) void procesar(found.getText()); }); controlesRef.current = controls; setTorchDisponible(Boolean(controls.switchTorch));
      }
    };
    void iniciar().catch((error: unknown) => {
      setModoOffline(true);
      const nombre = error instanceof DOMException ? error.name : "";
      setErrorCamara(nombre === "NotAllowedError" ? "Permite el acceso a la cámara en la configuración del navegador y vuelve a abrir el escáner." : nombre === "NotFoundError" ? "No se encontró una cámara disponible en este dispositivo." : "No se pudo iniciar la cámara. Recarga la vista o utiliza la búsqueda manual.");
    }); window.addEventListener("online", sincronizar);
    return () => { cancelAnimationFrame(frame); controls?.stop(); controlesRef.current = null; stream?.getTracks().forEach((item) => item.stop()); void wake?.release(); window.removeEventListener("online", sincronizar); };
  }, [precargar, procesar, sincronizar]);

  useEffect(() => {
    const refrescar = () => { if (document.visibilityState === "visible") void sincronizar().then(precargar); };
    const periodico = setInterval(refrescar, ACTUALIZAR_CADA_MS);
    document.addEventListener("visibilitychange", refrescar);
    return () => { clearInterval(periodico); document.removeEventListener("visibilitychange", refrescar); };
  }, [precargar, sincronizar]);

  // Mismo camino que un QR escaneado, también sin conexión. El resultado sale sobre la
  // cámara, que puede haber quedado fuera de la vista.
  function entregarVenta(token: string) { videoRef.current?.scrollIntoView({ block: "center" }); void procesar(token); }

  async function cambiarTorch() { const next = !torch; if (track) await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] }); else await controlesRef.current?.switchTorch?.(next); setTorch(next); }
  async function buscarManual(event: FormEvent<HTMLFormElement>) { event.preventDefault(); const q = String(new FormData(event.currentTarget).get("q") ?? ""); if (navigator.onLine) { try { const response = await fetch(`/api/puerta/buscar?q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(1200) }); if (response.ok) { setResultadosBusqueda(((await response.json()) as { resultados: Array<Record<string, unknown>> }).resultados); return; } } catch { /* busca en precarga */ } } const lista = leerLocal<Precargada[]>(CLAVE_LISTA, []).filter((item) => coincide(q, [item.nombreComprador])); setResultadosBusqueda(lista.map((item) => ({ id: item.token, nombreComprador: item.nombreComprador, celularUltimos3: "---", pedido: resumirItems(item.pedido), entregado: item.usado }))); }

  const presentacion = resultado ? presentarResultadoPuerta(resultado) : null;

  return <main className="min-h-screen bg-ink p-4 text-cream"><header className="mx-auto flex max-w-3xl items-center justify-between border-b-2 border-event-yellow pb-4"><div><p className="text-sm font-extrabold text-event-yellow">Control de entrega</p><h1 className="text-3xl font-black">Escáner</h1></div><span className={`rounded-full px-3 py-1 text-sm font-extrabold ${modoOffline ? "bg-event-yellow text-ink" : "bg-emerald-600 text-white"}`}>{modoOffline ? "Modo degradado" : "En línea"}</span></header>{sinAlmacenamiento && <p role="alert" className="mx-auto mt-4 max-w-3xl border-l-8 border-event-red bg-event-red px-4 py-3 text-sm font-black text-white uppercase">Sin almacenamiento: anota las entregas a mano</p>}{errorCamara && <p role="alert" className="mx-auto mt-4 max-w-3xl border-l-8 border-event-yellow bg-white p-4 font-bold text-ink">{errorCamara}</p>}<section className="relative mx-auto mt-4 max-w-3xl overflow-hidden rounded-3xl border-4 border-cream bg-black"><video ref={videoRef} muted playsInline className="aspect-[3/4] max-h-[65vh] w-full object-cover" />{torchDisponible && <button onClick={cambiarTorch} className="absolute right-3 top-3 bg-ink/90 px-4 py-2 font-black text-event-yellow uppercase">{torch ? "Apagar linterna" : "Encender linterna"}</button>}{presentacion && <div role="status" className={`absolute inset-0 grid place-items-center overflow-y-auto p-6 text-center ${presentacion.admitido ? "bg-emerald-600" : "bg-red-700"}`}><div><strong className="text-5xl font-black">{presentacion.titulo}</strong>{presentacion.motivo && <p className="mt-3 text-2xl font-black">{presentacion.motivo}</p>}{presentacion.pedido.length > 0 && <ul className={presentacion.admitido ? "mt-4 space-y-1 text-3xl leading-tight font-black" : "mt-3 text-base font-semibold"}>{presentacion.pedido.map((item) => <li key={item.nombre}>{item.cantidad} × {item.nombre}</li>)}</ul>}{presentacion.nombre && <p className="mt-3 text-xl font-bold uppercase">{presentacion.nombre}</p>}{presentacion.hora && <p className="mt-2 text-lg font-semibold">{presentacion.hora}</p>}{presentacion.admitido && !presentacion.hora && modoOffline && <p className="mt-2 text-sm font-bold uppercase">Pendiente de sincronización</p>}{presentacion.admitido && <button type="button" onClick={cerrar} className="mt-6 min-h-14 rounded-full bg-white px-10 text-xl font-black text-emerald-800 active:scale-[.98]">Siguiente</button>}</div></div>}</section><section aria-labelledby="titulo-por-recoger" className="mx-auto mt-7 max-w-3xl rounded-3xl bg-white p-5 text-ink"><p className="event-kicker">Venta en caja</p><h2 id="titulo-por-recoger" className="text-xl font-black">Por recoger{porRecoger.length > 0 && ` (${porRecoger.length})`}</h2>{porRecoger.length === 0 ? <p className="mt-2 text-sm text-neutral-600">No hay ventas en caja por recoger.</p> : <ul className="mt-4 space-y-2">{porRecoger.map((venta) => <li key={venta.token} className="flex flex-wrap items-center gap-3 rounded-2xl border-2 border-event-green bg-cream p-3"><strong className="min-w-10 text-center text-3xl leading-none font-black tabular-nums">{venta.numero}</strong><div className="min-w-0 flex-[999_1_7rem]"><p className="leading-tight font-black [overflow-wrap:anywhere]">{resumirItems(venta.pedido)}</p>{venta.nota && <p className="text-sm [overflow-wrap:anywhere]">{venta.nota}</p>}</div><button type="button" aria-label={`Entregar la venta n.º ${venta.numero}`} onClick={() => entregarVenta(venta.token)} className="min-h-12 shrink-0 grow rounded-full bg-event-green px-4 font-extrabold text-white active:scale-[.98]">Entregar</button></li>)}</ul>}</section><section className="mx-auto mt-7 max-w-3xl rounded-3xl bg-white p-5 text-ink"><p className="event-kicker">Respaldo</p><h2 className="text-xl font-black">Búsqueda manual</h2><form suppressHydrationWarning onSubmit={buscarManual} className="mt-4 flex gap-2"><input suppressHydrationWarning name="q" required minLength={2} placeholder="Nombre o celular" className="event-input min-w-0 flex-1" /><button className="event-button-dark">Buscar</button></form><div className="mt-4 space-y-2">{resultadosBusqueda.map((item) => <div key={String(item.id)} className="rounded-2xl border-2 border-event-green bg-cream p-3"><strong className="[overflow-wrap:anywhere]">{String(item.nombreComprador)}</strong><p className="text-sm">{item.numero ? `N.º ${String(item.numero)} · ` : ""}Cel. ***{String(item.celularUltimos3)}</p>{item.estadoPago === "pendiente" ? <p className="text-sm font-black text-event-red">Pago sin validar</p> : item.estadoPago === "rechazado" ? <p className="text-sm font-black text-event-red">Pago rechazado</p> : <p className="text-sm font-bold">{item.entregado ? "Pedido ya entregado" : `Por entregar: ${String(item.pedido)}`}</p>}</div>)}</div></section></main>;
}
