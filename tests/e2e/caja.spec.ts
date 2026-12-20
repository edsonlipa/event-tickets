import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

import {
  actualizarProducto, clienteAnon, comprometidas, db, fijarFechaEvento, guardarProductos, insertarPedido, insertarPedidoConVale, itemsApi,
  limpiar, productos, resumenEsperado, totalDe, type Cantidades, type NombreProducto, type Producto,
} from "../helpers/datos";

const prefijo = `Caja E2E ${randomUUID().slice(0, 6)}`;
const nota = `${prefijo} sin ají`;
const notaApi = `${prefijo} API`;
const PIN = "123456";
const emailAdmin = `admin-caja-${randomUUID()}@example.test`;
const passwordAdmin = "Admin-E2E-2026!";
let adminId = "";
let catalogo: Record<NombreProducto, Producto>;
let restaurarFecha: () => Promise<void>;
let restaurarProductos: () => Promise<void>;

// Solo se borran las ventas que creó esta suite.
const creadas = new Set<string>();

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  restaurarFecha = await fijarFechaEvento();
  restaurarProductos = await guardarProductos();
  for (const producto of Object.values(await productos())) await actualizarProducto(producto.id, { stock_maximo: null, activo: true });
  catalogo = await productos();
  const { data, error } = await db().auth.admin.createUser({ email: emailAdmin, password: passwordAdmin, email_confirm: true, app_metadata: { role: "admin" } });
  if (error || !data.user) throw error ?? new Error("No se creó el admin E2E.");
  adminId = data.user.id;
});

test.afterAll(async () => {
  const { error } = await db().from("ventas_caja").delete().in("id", [...creadas]);
  await limpiar();
  await restaurarProductos();
  await restaurarFecha();
  if (adminId) await db().auth.admin.deleteUser(adminId);
  if (error) throw error;
});

type Cuerpo = Record<string, unknown>;
const ipUnica = () => `e2e-${randomUUID()}`;

/** Inicia la sesión de /puerta (misma cookie que usa /caja) en el contexto dado. */
async function sesion(request: APIRequestContext) {
  const respuesta = await request.post("/api/puerta/session", { headers: { "x-forwarded-for": ipUnica() }, data: { pin: PIN } });
  expect(respuesta.status()).toBe(200);
}

function venta(items: Cantidades, extra: Cuerpo = {}): Cuerpo & { id: string } {
  return { id: randomUUID(), nota: notaApi, medioPago: "efectivo", items: itemsApi(items, catalogo), total: totalDe(items, catalogo), ...extra };
}

async function vender(request: APIRequestContext, cuerpo: Cuerpo) {
  if (typeof cuerpo.id === "string" && /^[0-9a-f-]{36}$/.test(cuerpo.id)) creadas.add(cuerpo.id);
  const respuesta = await request.post("/api/caja", { data: cuerpo });
  return { status: respuesta.status(), cuerpo: (await respuesta.json().catch(() => ({}))) as Record<string, unknown> };
}

// Lecturas directas de la base: nunca pasan por las funciones que se prueban.
const CAMPOS = "id,numero,nota,medio_pago,total,entregada_at,entregada_por,anulada_at";
const conTotal = <T extends { total: unknown }>(fila: T) => ({ ...fila, total: Number(fila.total) });
async function guardada(id: string) {
  const { data, error } = await db().from("ventas_caja").select(CAMPOS).eq("id", id).maybeSingle();
  if (error) throw error;
  return data ? conTotal(data) : null;
}
async function ventasDe(nota: string) {
  const { data, error } = await db().from("ventas_caja").select(CAMPOS).eq("nota", nota).order("numero");
  if (error) throw error;
  return (data ?? []).map(conTotal);
}
async function lineasDe(id: string) {
  const { data, error } = await db().from("venta_caja_items").select("producto_nombre,precio_unitario,cantidad").eq("venta_id", id).order("producto_nombre");
  if (error) throw error;
  return (data ?? []).map((linea) => [linea.producto_nombre, linea.cantidad, Number(linea.precio_unitario)]);
}
async function contarVentas() {
  const { count, error } = await db().from("ventas_caja").select("id", { count: "exact", head: true });
  if (error) throw error;
  return count;
}
async function porcionesCaja(productoId: string) {
  const { data, error } = await db().from("venta_caja_items").select("cantidad,ventas_caja!inner(anulada_at)").eq("producto_id", productoId).is("ventas_caja.anulada_at", null);
  if (error) throw error;
  return (data ?? []).reduce((suma, linea) => suma + linea.cantidad, 0);
}
async function totalesPropios() {
  const { data, error } = await db().from("ventas_caja").select("medio_pago,total").is("anulada_at", null);
  if (error) throw error;
  const de = (medio: string) => {
    const suyas = (data ?? []).filter((fila) => fila.medio_pago === medio);
    return { ventas: suyas.length, total: suyas.reduce((suma, fila) => suma + Math.round(Number(fila.total) * 100), 0) / 100 };
  };
  return { efectivo: de("efectivo"), yape: de("yape") };
}

type CajaJson = {
  productos: Array<{ id: string; nombre: string; precio: number; quedan: number | null }>;
  totales: { efectivo: { ventas: number; total: number }; yape: { ventas: number; total: number } };
  ventas: Array<{ id: string; numero: number; nota: string | null; medioPago: string; total: number; estado: string; pedido: string }>;
};
async function leerCaja(request: APIRequestContext) {
  const respuesta = await request.get("/api/caja");
  expect(respuesta.status()).toBe(200);
  return (await respuesta.json()) as CajaJson;
}
const quedan = (caja: CajaJson, nombre: NombreProducto) => caja.productos.find((producto) => producto.nombre === nombre)!.quedan;

async function abrirCaja(page: Page) {
  // Las ventas de la pantalla se borran por el id que manda el navegador.
  page.on("request", (peticion) => {
    if (peticion.method() === "POST" && peticion.url().endsWith("/api/caja")) creadas.add((peticion.postDataJSON() as { id: string }).id);
  });
  await page.setExtraHTTPHeaders({ "x-forwarded-for": ipUnica() });
  await sesion(page.request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/caja");
  await expect(page.getByRole("heading", { name: "Venta en caja" })).toBeVisible();
}

const campoNota = (page: Page) => page.getByLabel("Notas (opcional)");

async function leerCantidad(page: Page, nombre: string) {
  return page.getByLabel(`Cantidad de ${nombre}`).evaluate((el) => {
    const campo = el as HTMLInputElement;
    return Number(campo.value !== undefined && campo.value !== "" ? campo.value : campo.textContent);
  });
}

async function agregar(page: Page, items: Cantidades) {
  for (const [nombre, cantidad] of Object.entries(items)) {
    for (let i = 0; i < (cantidad ?? 0); i += 1) await page.getByRole("button", { name: `Agregar ${nombre}`, exact: true }).click();
    await expect.poll(() => leerCantidad(page, nombre)).toBe(cantidad);
  }
}

const cobrar = (page: Page) => page.getByRole("button", { name: "Pago recibido" });
const registrada = (page: Page, total?: number) => page.getByText(new RegExp(`Venta n\\.º \\d+ registrada: S/ ${total === undefined ? "" : total.toFixed(2).replace(".", "\\.")}`));
const lista = (page: Page, titulo: "Por entregar" | "Últimas ventas") => page.locator("section").filter({ has: page.getByRole("heading", { name: new RegExp(`^${titulo}`) }) });
const fila = (page: Page, titulo: "Por entregar" | "Últimas ventas", texto: string | RegExp) => lista(page, titulo).locator("li").filter({ hasText: texto });

async function esperarVentas(nombre: string, cantidad: number) {
  await expect.poll(async () => (await ventasDe(nombre)).length).toBe(cantidad);
  return ventasDe(nombre);
}

// ---------------------------------------------------------------- API

test("las rutas responden 401 sin sesión", async ({ request }) => {
  const intento = venta({ Torta: 1 });
  const alta = await vender(request, intento);
  expect(alta).toEqual({ status: 401, cuerpo: { error: "No autorizado." } });
  for (const respuesta of [await request.get("/api/caja"), await request.post(`/api/caja/${intento.id}/anular`), await request.post(`/api/caja/${intento.id}/entregar`)]) {
    expect(respuesta.status()).toBe(401);
    expect(await respuesta.json()).toEqual({ error: "No autorizado." });
  }
  expect(await guardada(intento.id)).toBeNull();
});

test("datos inválidos responden 400 y no guardan nada", async ({ request }) => {
  await sesion(request);
  const antes = await contarVentas();
  const base = venta({ Torta: 1 });
  const casos: Array<[string, Cuerpo]> = [
    ["medio inválido", { ...base, id: randomUUID(), medioPago: "tarjeta" }],
    ["nota de más de 120 letras", { ...base, id: randomUUID(), nota: "a".repeat(121) }],
    ["items vacíos", { ...base, id: randomUUID(), items: [], total: 0 }],
    ["más de 20 porciones", venta({ Torta: 21 })],
    ["más de 20 sumando productos", venta({ Torta: 10, "Papa rellena": 11 })],
    ["id no uuid", { ...base, id: "no-es-uuid" }],
    ["cantidad cero", { ...base, id: randomUUID(), items: [{ productoId: catalogo.Torta.id, cantidad: 0 }], total: 0 }],
  ];
  for (const [nombre, cuerpo] of casos) expect((await vender(request, cuerpo)).status, nombre).toBe(400);
  for (const ruta of ["anular", "entregar"]) expect((await request.post(`/api/caja/no-es-uuid/${ruta}`)).status(), ruta).toBe(400);
  expect(await contarVentas()).toBe(antes);
});

test("409 con total distinto al de la base o con producto inactivo; no guarda nada", async ({ request }) => {
  await sesion(request);
  const antes = await contarVentas();
  const distinto = venta({ Torta: 1 }, { total: totalDe({ Torta: 1 }, catalogo) + 1 });
  const respuesta = await vender(request, distinto);
  expect(respuesta.status).toBe(409);
  expect(typeof respuesta.cuerpo.error).toBe("string");
  expect(await guardada(distinto.id)).toBeNull();

  await actualizarProducto(catalogo.Torta.id, { activo: false });
  try {
    const inactivo = venta({ Torta: 1, "Papa rellena": 1 });
    const rechazo = await vender(request, inactivo);
    expect(rechazo.status).toBe(409);
    expect(await guardada(inactivo.id)).toBeNull();
    const caja = await leerCaja(request);
    expect(caja.productos.map((producto) => producto.nombre)).not.toContain("Torta");
  } finally {
    await actualizarProducto(catalogo.Torta.id, { activo: true });
  }
  expect(await contarVentas()).toBe(antes);
});

test("una venta nace pagada y por entregar, con número corto y precio congelado", async ({ request }) => {
  await sesion(request);
  const items: Cantidades = { "Papa rellena": 2, Torta: 1 };
  const antes = await leerCaja(request);
  const cuerpo = venta(items, { items: [
    { productoId: catalogo["Papa rellena"].id, cantidad: 2, precio: 0.01, precioUnitario: 0.01 },
    { productoId: catalogo.Torta.id, cantidad: 1, precio: 0.01, precioUnitario: 0.01 },
  ] });
  const respuesta = await vender(request, cuerpo);
  expect(respuesta.status).toBe(201);
  const fila = (await guardada(cuerpo.id))!;
  expect(fila).toMatchObject({ nota: notaApi, medio_pago: "efectivo", total: totalDe(items, catalogo), entregada_at: null, anulada_at: null });
  expect(respuesta.cuerpo).toEqual({ id: cuerpo.id, numero: fila.numero, total: totalDe(items, catalogo) });
  expect(await lineasDe(cuerpo.id)).toEqual([["Papa rellena", 2, catalogo["Papa rellena"].precio], ["Torta", 1, catalogo.Torta.precio]]);

  const despues = await leerCaja(request);
  expect(despues.totales.efectivo.ventas).toBe(antes.totales.efectivo.ventas + 1);
  expect(despues.totales.efectivo.total).toBeCloseTo(antes.totales.efectivo.total + totalDe(items, catalogo), 2);
  expect(despues.ventas[0]).toMatchObject({ id: cuerpo.id, numero: fila.numero, nota: notaApi, medioPago: "efectivo", estado: "por_entregar", pedido: resumenEsperado(items) });

  // Repetir el mismo id responde igual y no duplica.
  expect(await vender(request, cuerpo)).toEqual(respuesta);
  expect(await lineasDe(cuerpo.id)).toHaveLength(2);

  // Sin nota, o solo con espacios, queda vacía. Los números salen seguidos.
  let siguiente = fila.numero as number;
  for (const nota of [undefined, "   "]) {
    const anonima = venta({ Torta: 1 }, { nota });
    const { status, cuerpo: creada } = await vender(request, anonima);
    expect(status).toBe(201);
    expect((await guardada(anonima.id))!.nota).toBeNull();
    expect(creada.numero).toBe((siguiente += 1));
  }
});

test("cuatro envíos simultáneos del mismo id dejan una sola venta", async ({ request }) => {
  await sesion(request);
  const cuerpo = venta({ Chuletada: 1, Torta: 1 });
  const respuestas = await Promise.all([1, 2, 3, 4].map(() => vender(request, cuerpo)));
  for (const respuesta of respuestas) expect(respuesta).toEqual(respuestas[0]);
  expect(respuestas[0].status).toBe(201);
  expect(await lineasDe(cuerpo.id)).toHaveLength(2);
});

test("se entrega una sola vez, aunque lo toquen cuatro a la vez, y anular dos veces da 409", async ({ request }) => {
  await sesion(request);
  const cuerpo = venta({ Torta: 2 });
  await vender(request, cuerpo);
  const entregas = await Promise.all([1, 2, 3, 4].map(() => request.post(`/api/caja/${cuerpo.id}/entregar`)));
  expect(entregas.map((respuesta) => respuesta.status()).sort()).toEqual([200, 409, 409, 409]);
  expect(await entregas.find((respuesta) => respuesta.status() === 409)!.json()).toEqual({ error: "Esta venta ya estaba entregada." });
  const entregada = (await guardada(cuerpo.id))!;
  expect(entregada.entregada_at).not.toBeNull();
  expect(entregada.entregada_por).toBeTruthy();
  expect((await leerCaja(request)).ventas.find((item) => item.id === cuerpo.id)?.estado).toBe("entregada");

  const antes = await totalesPropios();
  expect(await (await request.post(`/api/caja/${cuerpo.id}/anular`)).json()).toEqual({ ok: true });
  const segunda = await request.post(`/api/caja/${cuerpo.id}/anular`);
  expect(segunda.status()).toBe(409);
  expect(await segunda.json()).toEqual({ error: "La venta ya estaba anulada." });
  expect((await guardada(cuerpo.id))!.anulada_at).not.toBeNull();
  const { totales, ventas } = await leerCaja(request);
  expect(ventas.find((item) => item.id === cuerpo.id)?.estado).toBe("anulada");
  expect(totales.efectivo.total).toBeCloseTo(antes.efectivo.total - totalDe({ Torta: 2 }, catalogo), 2);
  // Una venta anulada antes de entregarse ya no se entrega.
  const otra = venta({ Torta: 1 });
  await vender(request, otra);
  expect((await request.post(`/api/caja/${otra.id}/anular`)).status()).toBe(200);
  expect((await request.post(`/api/caja/${otra.id}/entregar`)).status()).toBe(409);
  expect((await guardada(otra.id))!.entregada_at).toBeNull();
});

test("la caja no toca las compras web", async ({ request }) => {
  await sesion(request);
  const valeId = randomUUID();
  const { id: web } = await insertarPedidoConVale({ nombre: `${prefijo} Web`, items: { Torta: 1 }, valeId });
  const estado = async () => ({ registro: (await db().from("registros").select("*").eq("id", web).single()).data, vale: (await db().from("entradas").select("*").eq("id", valeId).single()).data });
  const antes = await estado();
  for (const id of [web, valeId]) for (const ruta of ["anular", "entregar"]) expect((await request.post(`/api/caja/${id}/${ruta}`)).status(), ruta).toBe(409);
  expect((await leerCaja(request)).ventas.map((item) => item.id)).not.toContain(web);
  expect(await estado()).toEqual(antes);
});

test("cobrar desde varios celulares a la vez no repite ni salta números", async ({ request }) => {
  await sesion(request);
  const respuestas = await Promise.all(Array.from({ length: 8 }, () => vender(request, venta({ Torta: 1 }))));
  const numeros = respuestas.map((respuesta) => respuesta.cuerpo.numero as number).sort((a, b) => a - b);
  expect(numeros).toEqual(numeros.map((_, indice) => numeros[0] + indice));
});

// ---------------------------------------------------------------- Permisos

test("anon no lee las tablas ni ejecuta las funciones de la caja", async ({ request }) => {
  await sesion(request);
  const anon = clienteAnon();
  const sembrada = venta({ Torta: 1 }, { medioPago: "yape" });
  expect((await vender(request, sembrada)).status).toBe(201);
  for (const tabla of ["ventas_caja", "venta_caja_items"]) {
    expect((await anon.from(tabla).select("*")).data ?? []).toHaveLength(0);
    expect((await anon.from(tabla).insert({ id: randomUUID() })).error).not.toBeNull();
  }
  const llamadas = [
    anon.rpc("registrar_venta_caja", { p_id: randomUUID(), p_nota: "x", p_medio_pago: "efectivo", p_items: [{ producto_id: catalogo.Torta.id, cantidad: 1 }], p_total: catalogo.Torta.precio }),
    anon.rpc("anular_venta_caja", { p_id: sembrada.id }),
    anon.rpc("entregar_venta_caja", { p_id: sembrada.id, p_entregada_por: "x" }),
    anon.rpc("porciones_venta_caja"),
    anon.rpc("totales_venta_caja"),
  ];
  for (const respuesta of await Promise.all(llamadas)) {
    expect(respuesta.error).not.toBeNull();
    expect(respuesta.data).toBeNull();
  }
  expect(await guardada(sembrada.id)).toMatchObject({ entregada_at: null, anulada_at: null });
});

// ---------------------------------------------------------------- Pantalla

test("sin sesión /caja pide el PIN y al entrar vuelve a /caja", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": ipUnica() });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/caja");
  await expect(page.getByLabel("PIN")).toBeVisible();
  await page.getByLabel("PIN").fill(PIN);
  await page.getByLabel("PIN").press("Enter");
  await expect(page).toHaveURL(/\/caja$/);
  await expect(page.getByRole("heading", { name: "Venta en caja" })).toBeVisible();
});

test("venta en efectivo: da el número, pasa por «Por entregar» y al entregarla baja a «Últimas ventas»", async ({ page }) => {
  await abrirCaja(page);
  const items: Cantidades = { "Papa rellena": 2, Torta: 1 };
  const total = totalDe(items, catalogo);
  await expect(page.getByRole("button", { name: "Efectivo", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Yape", exact: true })).toBeDisabled();
  await agregar(page, items);
  await campoNota(page).fill(nota);
  await page.getByRole("button", { name: "Efectivo", exact: true }).click();
  await expect(page.getByRole("dialog").getByText(`S/ ${total.toFixed(2)}`)).toBeVisible();
  await cobrar(page).click();
  const [creada] = await esperarVentas(nota, 1);
  await expect(page.getByText(`Venta n.º ${creada.numero} registrada: S/ ${total.toFixed(2)}`)).toBeVisible();
  expect(creada).toMatchObject({ medio_pago: "efectivo", total, entregada_at: null });
  expect(await leerCantidad(page, "Papa rellena")).toBe(0);
  expect(await leerCantidad(page, "Torta")).toBe(0);
  await expect(campoNota(page)).toHaveValue("");
  await expect(page.getByRole("button", { name: "Efectivo", exact: true })).toBeDisabled();

  const pendiente = fila(page, "Por entregar", nota);
  await expect(pendiente).toContainText(`N.º ${creada.numero}`);
  await expect(pendiente).toContainText(resumenEsperado(items));
  expect((await guardada(creada.id))!.entregada_at).toBeNull();
  await page.reload();
  await pendiente.getByRole("button", { name: "Entregar" }).click();
  await expect(fila(page, "Últimas ventas", nota)).toContainText("Entregada");
  await expect(pendiente).toHaveCount(0);
  expect((await guardada(creada.id))!.entregada_at).not.toBeNull();
});

test("si otro celular la entregó antes, avisa y no la entrega dos veces", async ({ page }) => {
  await abrirCaja(page);
  const nombre = `${prefijo} Otra`;
  const cuerpo = venta({ Torta: 1 }, { nota: nombre });
  await vender(page.request, cuerpo);
  await page.reload();
  const pendiente = fila(page, "Por entregar", nombre);
  await expect(pendiente).toBeVisible();
  // La lista de este celular se queda vieja mientras el otro entrega.
  await page.route("**/api/caja", (ruta) => ruta.abort());
  expect((await page.request.post(`/api/caja/${cuerpo.id}/entregar`)).status()).toBe(200);
  await pendiente.getByRole("button", { name: "Entregar" }).click();
  await expect(pendiente).toContainText("Esta venta ya estaba entregada.");
  await page.unroute("**/api/caja");
  await page.reload();
  await expect(fila(page, "Últimas ventas", nombre)).toContainText("Entregada");
});

test("venta con Yape sin nota: muestra número y titular del evento; «Volver» no registra", async ({ page }) => {
  await abrirCaja(page);
  const datos = await db().from("evento").select("yape_numero,yape_titular").single();
  expect(datos.error).toBeNull();
  const antes = await contarVentas();
  await agregar(page, { Chuletada: 1 });
  await page.getByRole("button", { name: "Yape", exact: true }).click();
  await expect(page.getByText(datos.data!.yape_numero as string).first()).toBeVisible();
  await expect(page.getByText(datos.data!.yape_titular as string).first()).toBeVisible();
  await page.getByRole("button", { name: "Volver" }).click();
  await expect(cobrar(page)).toHaveCount(0);
  expect(await leerCantidad(page, "Chuletada")).toBe(1);
  expect(await contarVentas()).toBe(antes);

  await page.getByRole("button", { name: "Yape", exact: true }).click();
  const [respuesta] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/caja") && r.request().method() === "POST"), cobrar(page).click()]);
  const { id, numero } = (await respuesta.json()) as { id: string; numero: number };
  expect(await guardada(id)).toMatchObject({ nota: null, medio_pago: "yape", total: totalDe({ Chuletada: 1 }, catalogo) });
  await expect(lista(page, "Por entregar").locator("li").filter({ has: page.getByText(`N.º ${numero}`, { exact: true }) })).toContainText("Yape");
});

test("doble toque en «Pago recibido» registra una sola venta", async ({ page }) => {
  const nombre = `${prefijo} Doble`;
  await abrirCaja(page);
  await agregar(page, { Torta: 1 });
  await campoNota(page).fill(nombre);
  await page.getByRole("button", { name: "Efectivo", exact: true }).click();
  await cobrar(page).dblclick({ noWaitAfter: true }).catch(() => undefined);
  await expect(registrada(page)).toBeVisible();
  await page.waitForTimeout(1000);
  expect(await ventasDe(nombre)).toHaveLength(1);
});

test("un fallo de red y un 500 conservan el pedido y el reintento usa el mismo id sin duplicar", async ({ page }) => {
  const nombre = `${prefijo} Red`;
  await abrirCaja(page);
  const ids: string[] = [];
  let modo: "abortar" | "perder-respuesta" | "error500" | "normal" = "abortar";
  await page.route("**/api/caja", async (route) => {
    const peticion = route.request();
    if (peticion.method() !== "POST") return route.continue();
    ids.push((peticion.postDataJSON() as { id: string }).id);
    if (modo === "abortar") return route.abort("connectionfailed");
    if (modo === "error500") return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Fallo interno" }) });
    if (modo === "perder-respuesta") {
      await route.fetch(); // el servidor sí guarda, pero la respuesta no llega
      return route.abort("connectionfailed");
    }
    return route.continue();
  });
  const items: Cantidades = { "Papa rellena": 1, Torta: 1 };
  await agregar(page, items);
  await campoNota(page).fill(nombre);
  await page.getByRole("button", { name: "Yape", exact: true }).click();
  const aviso = page.getByText(/No se registró la venta\. Revisa tu conexión/);

  await cobrar(page).click();
  await expect(aviso).toBeVisible();
  expect(await ventasDe(nombre)).toHaveLength(0);
  await expect(cobrar(page)).toBeVisible();

  modo = "error500";
  await cobrar(page).click();
  await expect(aviso).toBeVisible();
  expect(await ventasDe(nombre)).toHaveLength(0);

  modo = "perder-respuesta";
  await cobrar(page).click();
  await expect(aviso).toBeVisible();
  expect(await esperarVentas(nombre, 1)).toHaveLength(1);

  modo = "normal";
  await cobrar(page).click();
  await expect(registrada(page)).toBeVisible();
  expect(new Set(ids).size).toBe(1);
  expect(ids).toHaveLength(4);
  const ventas = await esperarVentas(nombre, 1);
  expect(ventas[0].id).toBe(ids[0]);
  expect(ventas[0].medio_pago).toBe("yape");
  expect(await lineasDe(ventas[0].id)).toHaveLength(2);
  expect(await leerCantidad(page, "Torta")).toBe(0);
});

test("si se pierde la respuesta, «Volver» aclara si la venta quedó registrada y no se duplica", async ({ page }) => {
  const nombre = `${prefijo} Dudosa`;
  await abrirCaja(page);
  // La base guarda la venta, pero la respuesta no llega; la lectura sí funciona.
  await page.route("**/api/caja", async (ruta) => {
    if (ruta.request().method() !== "POST") return ruta.continue();
    await ruta.fetch();
    return ruta.abort();
  });
  await agregar(page, { Torta: 1 });
  await campoNota(page).fill(nombre);
  await page.getByRole("button", { name: "Efectivo", exact: true }).click();
  await cobrar(page).click();
  await expect(page.getByText("No se registró la venta.")).toBeVisible();
  await page.getByRole("button", { name: "Volver" }).click();
  await expect(page.getByText(/La venta anterior sí quedó registrada: n\.º \d+ · S\/ 5\.00/)).toBeVisible();
  await expect(page.getByLabel("Cantidad de Torta")).toHaveText("0");
  expect(await ventasDe(nombre)).toHaveLength(1);

  // Tampoco se puede leer: cobrar lo mismo reutiliza el id.
  await page.unroute("**/api/caja");
  await page.route("**/api/caja", async (ruta) => {
    if (ruta.request().method() === "POST") await ruta.fetch();
    return ruta.abort();
  });
  await agregar(page, { "Papa rellena": 1 });
  await campoNota(page).fill(nombre);
  await page.getByRole("button", { name: "Yape", exact: true }).click();
  await cobrar(page).click();
  await expect(page.getByText("No se registró la venta.")).toBeVisible();
  await page.getByRole("button", { name: "Volver" }).click();
  await expect(page.getByText("La venta anterior pudo quedar registrada.")).toBeVisible();
  await page.unroute("**/api/caja");
  await page.getByRole("button", { name: "Yape", exact: true }).click();
  await cobrar(page).click();
  await expect(registrada(page, 8)).toBeVisible();
  expect(await ventasDe(nombre)).toHaveLength(2);
});

test("sin red, el PIN avisa y permite reintentar", async ({ page }) => {
  await page.route("**/api/puerta/session", (ruta) => ruta.abort());
  await page.goto("/caja");
  await page.getByLabel("PIN").fill(PIN);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByText("No se pudo ingresar. Revisa tu conexión e inténtalo de nuevo.")).toBeVisible();
  await page.unroute("**/api/puerta/session");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Pedido" })).toBeVisible();
});

test("anular pide confirmación en la fila; «No» conserva y «Sí, anular» anula y tacha", async ({ page }) => {
  const nombre = `${prefijo} Anula`;
  await abrirCaja(page);
  page.on("dialog", () => { throw new Error("No debe haber diálogos del navegador."); });
  await agregar(page, { Torta: 2 });
  await campoNota(page).fill(nombre);
  await page.getByRole("button", { name: "Efectivo", exact: true }).click();
  await cobrar(page).click();
  const [creada] = await esperarVentas(nombre, 1);
  const pendiente = fila(page, "Por entregar", nombre);
  await expect(pendiente).toContainText("2 Torta");
  await pendiente.getByRole("button", { name: "Anular" }).click();
  await pendiente.getByRole("button", { name: "No", exact: true }).click();
  expect((await guardada(creada.id))!.anulada_at).toBeNull();
  await pendiente.getByRole("button", { name: "Anular" }).click();
  await pendiente.getByRole("button", { name: "Sí, anular" }).click();
  const anulada = fila(page, "Últimas ventas", nombre);
  await expect(anulada).toContainText("Anulada");
  await expect(anulada.getByRole("button")).toHaveCount(0);
  expect((await guardada(creada.id))!.anulada_at).not.toBeNull();
});

test("con «Quedan 0» sigue permitiendo vender y avisa «Agotado según el sistema»", async ({ page }) => {
  const nombre = `${prefijo} Agotado`;
  await abrirCaja(page);
  await actualizarProducto(catalogo.Torta.id, { stock_maximo: (await comprometidas(catalogo.Torta.id)) + (await porcionesCaja(catalogo.Torta.id)) });
  try {
    await page.reload();
    await expect.poll(async () => quedan(await leerCaja(page.request), "Torta")).toBe(0);
    await expect(page.getByText("Agotado según el sistema")).toBeVisible();
    await agregar(page, { Torta: 1 });
    await campoNota(page).fill(nombre);
    await page.getByRole("button", { name: "Efectivo", exact: true }).click();
    await cobrar(page).click();
    await esperarVentas(nombre, 1);
  } finally {
    await actualizarProducto(catalogo.Torta.id, { stock_maximo: null });
  }
});

test("la pantalla no desborda horizontalmente a 320 px", async ({ page }) => {
  await abrirCaja(page);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Venta en caja" })).toBeVisible();
  const desborde = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await desborde()).toBeLessThanOrEqual(0);
  await agregar(page, { Chuletada: 1 });
  await page.getByRole("button", { name: "Yape", exact: true }).click();
  await expect(cobrar(page)).toBeVisible();
  expect(await desborde()).toBeLessThanOrEqual(0);
});

// ---------------------------------------------------------------- Escáner

test("el escáner lista las ventas en caja por recoger en orden y las entrega, con y sin conexión", async ({ page, context }) => {
  await sesion(page.request);
  const crear = async (items: Cantidades, nombre: string) => {
    const cuerpo = venta(items, { nota: `${prefijo} ${nombre}` });
    return { id: cuerpo.id, nombre: `${prefijo} ${nombre}`, numero: (await vender(page.request, cuerpo)).cuerpo.numero as number };
  };
  const primera = await crear({ Chuletada: 2, Torta: 1 }, "Recoge A");
  const segunda = await crear({ "Papa rellena": 1 }, "Recoge B");
  await page.goto("/puerta/escaner");
  const porRecoger = page.locator("section").filter({ has: page.getByRole("heading", { name: /^Por recoger/ }) });
  const renglon = (nombre: string) => porRecoger.locator("li").filter({ hasText: nombre });
  await expect(renglon(primera.nombre)).toContainText("2 Chuletada · 1 Torta");
  const enPantalla = (await porRecoger.locator("li > strong").allTextContents()).map(Number);
  expect(enPantalla).toEqual([...enPantalla].sort((a, b) => a - b));
  expect(enPantalla).toEqual(expect.arrayContaining([primera.numero, segunda.numero]));

  await page.getByRole("button", { name: `Entregar la venta n.º ${primera.numero}`, exact: true }).click();
  const pantalla = page.getByRole("status").filter({ hasText: "ENTREGAR" });
  await expect(pantalla).toContainText("2 × Chuletada");
  await expect(pantalla).toContainText(`Venta n.º ${primera.numero} · ${primera.nombre}`);
  await expect(pantalla).toBeInViewport();
  await page.getByRole("button", { name: "Siguiente" }).click();
  await expect(renglon(primera.nombre)).toHaveCount(0);
  expect((await guardada(primera.id))!.entregada_at).not.toBeNull();

  // Sin conexión se entrega igual y se sincroniza al volver.
  await context.setOffline(true);
  await page.getByRole("button", { name: `Entregar la venta n.º ${segunda.numero}`, exact: true }).click();
  await expect(pantalla).toContainText("Pendiente de sincronización");
  await expect(pantalla).toContainText(`Venta n.º ${segunda.numero} · ${segunda.nombre}`);
  await page.getByRole("button", { name: "Siguiente" }).click();
  await expect(renglon(segunda.nombre)).toHaveCount(0);
  expect((await guardada(segunda.id))!.entregada_at).toBeNull();
  await context.setOffline(false);
  await expect.poll(async () => (await guardada(segunda.id))!.entregada_at).not.toBeNull();

  // Una venta cobrada en otro celular aparece sola.
  const tercera = await crear({ Torta: 1 }, "Recoge C");
  await expect(renglon(tercera.nombre)).toBeVisible({ timeout: 20_000 });
});

// ---------------------------------------------------------------- Web y panel

test("vender en caja baja lo que ofrece la página de compra y anular lo devuelve", async ({ browser, request }) => {
  await sesion(request);
  // El tope de la página (36 tortas) menos lo vendido en web y caja. Se deja justo en 3 con pedidos de relleno.
  const libres = 36 - (await comprometidas(catalogo.Torta.id)) - (await porcionesCaja(catalogo.Torta.id));
  test.skip(libres < 3, "La base local ya tiene menos de 3 tortas libres en la web.");
  for (let falta = libres - 3; falta > 0; falta -= 20) await insertarPedido({ nombre: `${prefijo} Relleno`, items: { Torta: Math.min(20, falta) } });

  // Cuántas tortas deja agregar la página de compra.
  const ofrecidas = async () => {
    // El formulario recuerda el pedido en el navegador: cada lectura usa uno limpio.
    const contexto = await browser.newContext();
    const page = await contexto.newPage();
    await page.goto("/");
    const agregarTorta = page.getByRole("button", { name: "Agregar Torta" });
    let n = 0;
    await expect(agregarTorta).toBeVisible();
    await page.waitForTimeout(300);
    const cantidad = page.getByLabel("Cantidad de Torta");
    while (n < 6 && (await agregarTorta.isEnabled())) {
      await agregarTorta.click();
      n += 1;
      await expect(cantidad).toHaveText(String(n));
    }
    await contexto.close();
    return n;
  };
  expect(await ofrecidas()).toBe(3);

  const vendida = venta({ Torta: 2 });
  expect((await vender(request, vendida)).status).toBe(201);
  expect(await ofrecidas()).toBe(1);

  const anulada = await request.post(`/api/caja/${vendida.id}/anular`);
  expect(anulada.status()).toBe(200);
  expect(await ofrecidas()).toBe(3);
});

test("el panel muestra los totales de la caja y cada venta con su número y su estado", async ({ page, request }) => {
  await sesion(request);
  const yape = venta({ Chuletada: 1, "Papa rellena": 1 }, { medioPago: "yape", nota: `${prefijo} Panel` });
  const numero = (await vender(request, yape)).cuerpo.numero as number;

  await page.goto("/admin/login");
  await page.getByLabel("Correo").fill(emailAdmin);
  await page.getByLabel("Contraseña").fill(passwordAdmin);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/admin$/);
  // El resumen llega cerrado: solo se ven las tarjetas.
  await expect(page.getByText("Validados", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Venta en caja" })).toBeHidden();
  await page.getByText("Resumen de ventas").click();
  await expect(page.getByRole("heading", { name: "Venta en caja" })).toBeVisible();

  const propios = await totalesPropios();
  const seccion = page.locator("section").filter({ has: page.getByRole("heading", { name: "Venta en caja", includeHidden: true }) });
  for (const total of [propios.efectivo.total, propios.yape.total, Math.round((propios.efectivo.total + propios.yape.total) * 100) / 100]) await expect(seccion).toContainText(`S/ ${total.toFixed(2)}`);
  const renglon = seccion.locator("tbody tr").filter({ hasText: `${prefijo} Panel` });
  const celdas = async () => (await renglon.locator("td").allTextContents()).filter((_, indice) => indice !== 1);
  expect(await celdas()).toEqual([String(numero), "1 Chuletada · 1 Papa rellena", `${prefijo} Panel`, "S/ 28.00", "Yape", "Por entregar"]);
  await request.post(`/api/caja/${yape.id}/entregar`);
  await page.reload();
  expect((await celdas()).at(-1)).toBe("Entregada");
  await request.post(`/api/caja/${yape.id}/anular`);
  await page.reload();
  expect((await celdas()).at(-1)).toBe("Anulada");
});
