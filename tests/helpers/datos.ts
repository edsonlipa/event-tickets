import type { APIRequestContext } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

/** PNG de 1x1 píxel: el comprobante más pequeño que acepta el servidor. */
export const PNG_MINIMO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL9QAAAAABJRU5ErkJggg==",
  "base64",
);

export const NOMBRES = ["Chuletada", "Papa rellena", "Torta"] as const;
export type NombreProducto = (typeof NOMBRES)[number];
export type Producto = { id: string; nombre: string; precio: number; orden: number; activo: boolean; stock_maximo: number | null };
export type Cantidades = Partial<Record<NombreProducto, number>>;

export function db() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Faltan variables de Supabase para las pruebas E2E.");
  return createClient(url, key, { auth: { persistSession: false } });
}

export function clienteAnon() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Falta la anon key para las pruebas E2E.");
  return createClient(url, key, { auth: { persistSession: false } });
}

/** Catálogo vigente, por nombre. Falla si falta alguno de los tres productos fijos. */
export async function productos() {
  const { data, error } = await db().from("productos").select("id,nombre,precio,orden,activo,stock_maximo");
  if (error) throw error;
  const filas = (data ?? []).map((fila) => ({ ...fila, precio: Number(fila.precio) })) as Producto[];
  const porNombre = {} as Record<NombreProducto, Producto>;
  for (const nombre of NOMBRES) {
    const producto = filas.find((fila) => fila.nombre === nombre);
    if (!producto) throw new Error(`Falta el producto ${nombre} en la base local.`);
    porNombre[nombre] = producto;
  }
  return porNombre;
}

/**
 * Foto de precio, nombre, `activo` y `stock_maximo` de los productos. Devuelve la
 * función que los restaura; llamarla siempre desde un `finally` o `afterAll`.
 */
export async function guardarProductos() {
  const antes = Object.values(await productos());
  return async () => {
    for (const producto of antes) {
      const { error } = await db().from("productos").update({ precio: producto.precio, activo: producto.activo, stock_maximo: producto.stock_maximo, nombre: producto.nombre }).eq("id", producto.id);
      if (error) throw error;
    }
  };
}

export async function actualizarProducto(id: string, cambios: { precio?: number; activo?: boolean; stock_maximo?: number | null }) {
  const { error } = await db().from("productos").update(cambios).eq("id", id);
  if (error) throw error;
}

/** Porciones que ya no se pueden vender: vales vigentes más todo pedido pendiente. */
export async function comprometidas(productoId: string) {
  const { data, error } = await db().rpc("porciones_comprometidas", { p_producto_id: productoId });
  if (error) throw error;
  return Number(data);
}

/**
 * Deja la fecha del evento en el futuro para que ninguna suite dependa de la fecha
 * del seed. Devuelve la función que restaura la original.
 */
export async function fijarFechaEvento(fecha = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString()) {
  const cliente = db();
  const { data, error } = await cliente.from("evento").select("id,fecha").single();
  if (error) throw error;
  const original = data.fecha as string;
  const actualizado = await cliente.from("evento").update({ fecha }).eq("id", data.id);
  if (actualizado.error) throw actualizado.error;
  return async () => {
    const restaurado = await db().from("evento").update({ fecha: original }).eq("id", data.id);
    if (restaurado.error) throw restaurado.error;
  };
}

export async function evento() {
  const { data, error } = await db().from("evento").select("id,nombre,fecha,lugar,mapa_url").single();
  if (error) throw error;
  return data as { id: string; nombre: string; fecha: string; lugar: string | null; mapa_url: string | null };
}

// Solo se borra lo que creó esta suite: la base la comparte el servidor de vista
// previa del usuario.
const creados = new Set<string>();
const rutas = new Set<string>();

export function rastrear(registroId: string) {
  creados.add(registroId);
}

export function totalDe(cantidades: Cantidades, catalogo: Record<NombreProducto, Producto>) {
  return NOMBRES.reduce((suma, nombre) => suma + Math.round(catalogo[nombre].precio * 100) * (cantidades[nombre] ?? 0), 0) / 100;
}

export function itemsApi(cantidades: Cantidades, catalogo: Record<NombreProducto, Producto>) {
  return NOMBRES.filter((nombre) => (cantidades[nombre] ?? 0) > 0).map((nombre) => ({ productoId: catalogo[nombre].id, cantidad: cantidades[nombre]! }));
}

export type PedidoDirecto = {
  id?: string;
  nombre: string;
  celular?: string;
  email?: string;
  items: Cantidades;
  /** `pagado` confirma con la misma función que usa el panel y emite los vales. */
  status?: "pendiente" | "pagado";
  createdAt?: string;
  comprobante?: boolean;
};

/**
 * Inserta un pedido saltándose la API (sin correo, sin rate limit). Pensado para
 * preparar escenarios del panel, del correo y de entrega.
 */
export async function insertarPedido(pedido: PedidoDirecto) {
  const cliente = db();
  const catalogo = await productos();
  const id = pedido.id ?? randomUUID();
  const cantidadTotal = NOMBRES.reduce((suma, nombre) => suma + (pedido.items[nombre] ?? 0), 0);
  const monto = totalDe(pedido.items, catalogo);
  rastrear(id);
  const registro = await cliente.from("registros").insert({
    id,
    nombre_pagador: pedido.nombre,
    celular: pedido.celular ?? "999999999",
    email: pedido.email ?? `${id}@example.test`,
    cantidad_total: cantidadTotal,
    monto_esperado: monto,
    ...(pedido.createdAt ? { created_at: pedido.createdAt } : {}),
  });
  if (registro.error) throw registro.error;
  const lineas = NOMBRES.filter((nombre) => (pedido.items[nombre] ?? 0) > 0).map((nombre) => ({
    registro_id: id,
    producto_id: catalogo[nombre].id,
    producto_nombre: nombre,
    precio_unitario: catalogo[nombre].precio,
    cantidad: pedido.items[nombre]!,
  }));
  const items = await cliente.from("registro_items").insert(lineas);
  if (items.error) throw items.error;
  if (pedido.comprobante !== false) {
    const ruta = `e2e-${id}.png`;
    rutas.add(ruta);
    const subida = await cliente.storage.from("comprobantes").upload(ruta, PNG_MINIMO, { contentType: "image/png" });
    if (subida.error) throw subida.error;
    const fila = await cliente.from("comprobantes").insert({ registro_id: id, storage_path: ruta, monto });
    if (fila.error) throw fila.error;
  }
  if (pedido.status === "pagado") {
    const confirmado = await cliente.rpc("confirmar_registros", { p_ids: [id], p_admin_id: null });
    if (confirmado.error) throw confirmado.error;
  }
  return { id, monto, cantidadTotal };
}

/** Todos los vales de un pedido, vigentes o anulados. Hoy hay uno vigente por pedido. */
export async function valesDe(registroId: string) {
  const { data, error } = await db().from("entradas").select("id,usado,usado_at,usado_por,anulada,anulada_at,anulada_por,created_at").eq("registro_id", registroId).order("created_at").order("id");
  if (error) throw error;
  return data ?? [];
}

/** El único vale vigente (no anulado) del pedido, o `null` si aún no se confirmó. */
export async function valeVigente(registroId: string) {
  return (await valesDe(registroId)).find((vale) => !vale.anulada) ?? null;
}

/** Lo que debe entregarse, en el orden del menú: `[{ nombre, cantidad }]`. */
export function pedidoEsperado(cantidades: Cantidades) {
  return NOMBRES.filter((nombre) => (cantidades[nombre] ?? 0) > 0).map((nombre) => ({ nombre, cantidad: cantidades[nombre]! }));
}

/** «2 Chuletada · 1 Torta» */
export function resumenEsperado(cantidades: Cantidades) {
  return pedidoEsperado(cantidades).map((linea) => `${linea.cantidad} ${linea.nombre}`).join(" · ");
}

/**
 * Pedido pagado cuyo único vale tiene un uuid conocido. Con `anulada` el vale existe
 * pero ya no sirve. Es la base de las pruebas de entrega, donde cada QR es un pedido.
 */
export async function insertarPedidoConVale(pedido: Omit<PedidoDirecto, "status"> & { valeId: string; usado?: boolean; anulada?: boolean }) {
  const { valeId, usado, anulada, ...resto } = pedido;
  const creado = await insertarPedido({ ...resto, status: "pendiente" });
  const cliente = db();
  const pagado = await cliente.from("registros").update({ status: "pagado", confirmado_at: new Date().toISOString() }).eq("id", creado.id);
  if (pagado.error) throw pagado.error;
  const vale = await cliente.from("entradas").insert({ id: valeId, registro_id: creado.id, anulada: anulada ?? false, usado: usado ?? false, ...(usado ? { usado_at: new Date().toISOString(), usado_por: "e2e" } : {}) });
  if (vale.error) throw vale.error;
  return creado;
}

export async function itemsDe(registroId: string) {
  const { data, error } = await db().from("registro_items").select("producto_id,producto_nombre,precio_unitario,cantidad").eq("registro_id", registroId);
  if (error) throw error;
  return (data ?? []).map((fila) => ({ ...fila, precio_unitario: Number(fila.precio_unitario) })).sort((a, b) => a.producto_nombre.localeCompare(b.producto_nombre, "es"));
}

/** Borra pedidos por lotes: una lista larga en `in()` desborda la URL de PostgREST. */
export async function borrarRegistros(ids: string[]) {
  for (let desde = 0; desde < ids.length; desde += 100) {
    const { error } = await db().from("registros").delete().in("id", ids.slice(desde, desde + 100));
    if (error) throw error;
  }
}

/** Borra los pedidos creados por esta suite, con sus comprobantes en Storage. */
export async function limpiar() {
  const cliente = db();
  const ids = [...creados];
  for (const id of ids) {
    const carpeta = await cliente.storage.from("comprobantes").list(id);
    const archivos = (carpeta.data ?? []).map((archivo) => `${id}/${archivo.name}`);
    if (archivos.length > 0) await cliente.storage.from("comprobantes").remove(archivos);
  }
  if (rutas.size > 0) await cliente.storage.from("comprobantes").remove([...rutas]);
  await borrarRegistros(ids);
  creados.clear();
  rutas.clear();
}

/** Cuenta registros, comprobantes y pedidos para comprobar que un rechazo no guardó nada. */
export async function fotoTablas() {
  const cliente = db();
  const cuentas: number[] = [];
  for (const tabla of ["registros", "registro_items", "comprobantes", "entradas", "email_envios"]) {
    const { count, error } = await cliente.from(tabla).select("id", { count: "exact", head: true });
    if (error) throw error;
    cuentas.push(count ?? 0);
  }
  return cuentas;
}

export function ipUnica() {
  return `e2e-${randomUUID()}`;
}

export function compraMultipart(items: unknown, monto: number | string, extra: Record<string, string> = {}) {
  return {
    nombrePagador: "Comprador de prueba",
    celular: "999999999",
    email: `${randomUUID()}@example.test`,
    items: typeof items === "string" ? items : JSON.stringify(items),
    montosComprobantes: typeof monto === "number" ? monto.toFixed(2) : monto,
    comprobantes: { name: "comprobante.png", mimeType: "image/png", buffer: PNG_MINIMO },
    ...extra,
  };
}

export const MAILPIT = "http://127.0.0.1:55424";

/**
 * Compra por la API pública con una IP nueva (para no tropezar con el rate limit).
 * Si el servidor la acepta, el pedido queda rastreado para la limpieza final.
 */
export async function comprar(
  request: APIRequestContext,
  items: unknown,
  monto: number | string,
  opciones: { extra?: Record<string, string>; ip?: string } = {},
) {
  const respuesta = await request.post("/api/registros", {
    headers: { "x-forwarded-for": opciones.ip ?? ipUnica() },
    multipart: compraMultipart(items, monto, opciones.extra),
  });
  const cuerpo = (await respuesta.json().catch(() => ({}))) as { id?: string; error?: string };
  if (cuerpo.id) rastrear(cuerpo.id);
  return { status: respuesta.status(), cuerpo };
}

/** Formulario con varios comprobantes: `multipart` de Playwright no admite campos repetidos. */
export function formularioConPagos(items: unknown, montos: string[]) {
  const form = new FormData();
  form.set("nombrePagador", "Pago dividido");
  form.set("celular", "999999999");
  form.set("email", `${randomUUID()}@example.test`);
  form.set("items", JSON.stringify(items));
  for (const [indice, monto] of montos.entries()) {
    form.append("montosComprobantes", monto);
    form.append("comprobantes", new File([new Uint8Array(PNG_MINIMO)], `pago-${indice + 1}.png`, { type: "image/png" }));
  }
  return form;
}
