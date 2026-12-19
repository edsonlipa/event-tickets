import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

import {
  actualizarProducto, borrarRegistros, db, fijarFechaEvento, guardarProductos, insertarPedido, insertarPedidoConVale, itemsApi, limpiar, pedidoEsperado,
  productos, resumenEsperado, valeVigente, valesDe, type Cantidades,
} from "../helpers/datos";

const prefijo = `Guardia E2E ${randomUUID().slice(0, 6)}`;
const celular = "987654321";
const sitio = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
const pendienteId = randomUUID();
const compradorPendiente = `Pendiente E2E ${randomUUID().slice(0, 6)}`;

// Cada vale es un pedido distinto: un QR por compra.
const COMPLETO: Cantidades = { Chuletada: 2, "Papa rellena": 1, Torta: 1 };
type Caso = { id: string; registroId: string; comprador: string; items: Cantidades; anulada?: boolean; usado?: boolean };
const casos: Record<string, Caso> = {};
function caso(clave: string, items: Cantidades = COMPLETO, extra: Partial<Caso> = {}) {
  casos[clave] = { id: randomUUID(), registroId: randomUUID(), comprador: `${prefijo} ${clave}`, items, ...extra };
}
for (const clave of ["concurrente", "objeto", "offline", "lote1", "lote2", "rafaga", "uno", "visual", "siguiente", "cola", "cola2", "enLinea", "sw", "ajustable"]) caso(clave);
// El pedido ajustable es pequeño para que el cambio se note.
caso("ajustable", { Chuletada: 1 });
caso("anulado", { "Papa rellena": 1 }, { anulada: true });
caso("entregado", { Chuletada: 1, Torta: 2 }, { usado: true });

let restaurarFecha: () => Promise<void>;
let restaurarProductos: () => Promise<void>;

async function login(page: Page) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `e2e-${randomUUID()}` });
  await page.goto("/puerta");
  await page.getByLabel("PIN").fill("123456");
  await page.getByRole("button", { name: "Entrar a entrega" }).click();
  await expect(page).toHaveURL(/\/puerta\/escaner$/);
  await expect(page.getByRole("heading", { name: "Escáner" })).toBeVisible();
}

/** Sustituye la cámara por un detector que lee `window.__qrE2e` y lo consume. */
async function instalarDetector(page: Page) {
  await page.addInitScript(() => {
    class DetectorE2e {
      async detect() {
        const estado = window as unknown as { __qrE2e?: string };
        if (!estado.__qrE2e) return [];
        const rawValue = estado.__qrE2e;
        delete estado.__qrE2e;
        return [{ rawValue }];
      }
    }
    Object.defineProperty(window, "BarcodeDetector", { configurable: true, value: DetectorE2e });
    const track = { applyConstraints: async () => undefined, getCapabilities: () => ({}), stop: () => undefined };
    const stream = new MediaStream();
    Object.defineProperty(stream, "getVideoTracks", { value: () => [track] });
    Object.defineProperty(stream, "getTracks", { value: () => [track] });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => stream } });
    HTMLMediaElement.prototype.play = async () => undefined;
  });
}

async function escanear(page: Page, id: string) {
  // El QR real codifica NEXT_PUBLIC_SITE_URL, no el origen desde el que se abre el escáner.
  await page.evaluate((valor) => { (window as unknown as { __qrE2e?: string }).__qrE2e = valor; }, `${sitio}/v/${id}`);
}

async function marcar(page: Page, cuerpo: unknown) {
  return page.evaluate(async (datos) => {
    const respuesta = await fetch("/api/puerta/marcar", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(datos) });
    return { status: respuesta.status, cuerpo: await respuesta.json() as Record<string, unknown> };
  }, cuerpo);
}

function horaLima(iso: string) {
  const partes = new Intl.DateTimeFormat("en-US", { timeZone: "America/Lima", hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(new Date(iso));
  const dato = (tipo: string) => partes.find((parte) => parte.type === tipo)!.value;
  return { hora: Number(dato("hour")), minuto: dato("minute"), meridiano: dato("dayPeriod").toLowerCase() };
}

async function leerUsado(id: string) {
  return (await db().from("entradas").select("usado").eq("id", id).single()).data?.usado;
}

/** Cada línea «2 × Chuletada» del pedido completo debe verse en la pantalla de entrega. */
async function esperarPedido(estado: ReturnType<Page["getByRole"]>, items: Cantidades) {
  for (const linea of pedidoEsperado(items)) await expect(estado).toContainText(`${linea.cantidad} × ${linea.nombre}`);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  restaurarFecha = await fijarFechaEvento();
  restaurarProductos = await guardarProductos();
  for (const producto of Object.values(await productos())) await actualizarProducto(producto.id, { stock_maximo: null, activo: true });
  for (const valor of Object.values(casos)) {
    await insertarPedidoConVale({
      id: valor.registroId, nombre: valor.comprador, celular, email: `guardia-${valor.registroId}@example.test`,
      items: valor.items, valeId: valor.id, anulada: valor.anulada, usado: valor.usado,
    });
  }
  await insertarPedido({ id: pendienteId, nombre: compradorPendiente, celular: "955555123", items: { Torta: 2 } });
});

test.afterAll(async () => {
  await limpiar();
  await restaurarProductos();
  await restaurarFecha();
});

test("protege APIs, bloquea fuerza bruta y no expone el PIN en la cookie, que vence en unas 48 horas", async ({ request }) => {
  expect((await request.get("/api/puerta/precarga")).status()).toBe(401);
  expect((await request.get(`/api/puerta/buscar?q=${encodeURIComponent(prefijo)}`)).status()).toBe(401);
  const sinSesion = await request.post("/api/puerta/marcar", { data: { token: casos.concurrente.id } });
  expect(sinSesion.status()).toBe(401);
  expect(await leerUsado(casos.concurrente.id)).toBe(false);

  const ipBloqueada = `e2e-${randomUUID()}`;
  for (let index = 0; index < 5; index += 1) {
    const response = await request.post("/api/puerta/session", { headers: { "x-forwarded-for": ipBloqueada }, data: { pin: "000000" } });
    expect(response.status()).toBe(401);
  }
  const bloqueada = await request.post("/api/puerta/session", { headers: { "x-forwarded-for": ipBloqueada }, data: { pin: "123456" } });
  expect(bloqueada.status()).toBe(429);
  const antes = Date.now();
  const correcta = await request.post("/api/puerta/session", { headers: { "x-forwarded-for": `e2e-${randomUUID()}` }, data: { pin: "123456" } });
  expect(correcta.status()).toBe(200);
  const cookie = correcta.headers()["set-cookie"];
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("puerta_session=");
  expect(cookie).not.toContain("123456");
  const vence = new Date(/[Ee]xpires=([^;]+)/.exec(cookie)![1]).getTime();
  const horas = (vence - antes) / 3_600_000;
  expect(horas).toBeGreaterThan(47.5);
  expect(horas).toBeLessThan(48.5);
});

test("la sesión de puerta queda en el navegador con vencimiento en el futuro", async ({ page, context }) => {
  await login(page);
  const sesion = (await context.cookies()).find((cookie) => cookie.name === "puerta_session");
  expect(sesion).toBeTruthy();
  expect(sesion!.httpOnly).toBe(true);
  const horas = (sesion!.expires * 1000 - Date.now()) / 3_600_000;
  expect(horas).toBeGreaterThan(47);
  expect(horas).toBeLessThan(48.5);
});

test("un pedido de cuatro porciones tiene un solo vale", async () => {
  for (const clave of ["concurrente", "visual", "rafaga"]) {
    const vales = await valesDe(casos[clave].registroId);
    expect(vales, clave).toHaveLength(1);
    expect(vales[0].id).toBe(casos[clave].id);
  }
});

test("dos validaciones simultáneas comparten el pedido, el comprador y la hora autoritativa", async ({ page }) => {
  await login(page);
  const resultados = await page.evaluate(async (token) => {
    const responses = await Promise.all([
      fetch("/api/puerta/marcar", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) }),
      fetch("/api/puerta/marcar", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) }),
    ]);
    return Promise.all(responses.map(async (response) => response.json() as Promise<{ token: string; resultado: string; pedido: Array<{ nombre: string; cantidad: number }> | null; nombre_comprador: string | null; ingreso_at: string | null }>));
  }, casos.concurrente.id);
  expect(resultados.map((item) => item.resultado).sort()).toEqual(["admitido", "ya_usado"]);
  const pedido = pedidoEsperado(COMPLETO);
  expect(resultados.every((item) => item.token === casos.concurrente.id && item.nombre_comprador === casos.concurrente.comprador && item.ingreso_at === resultados[0].ingreso_at)).toBe(true);
  expect(resultados.every((item) => JSON.stringify(item.pedido) === JSON.stringify(pedido))).toBe(true);
  const { data: persistida } = await db().from("entradas").select("usado,usado_at,usado_por").eq("id", casos.concurrente.id).single();
  expect(persistida).toMatchObject({ usado: true, usado_at: resultados[0].ingreso_at });
  expect(persistida?.usado_por).toBeTruthy();

  const anulado = (await marcar(page, { token: casos.anulado.id })).cuerpo;
  expect(anulado).toMatchObject({ resultado: "anulada", nombre_comprador: casos.anulado.comprador, ingreso_at: null });
  expect(anulado.pedido).toEqual([{ nombre: "Papa rellena", cantidad: 1 }]);
  expect(await leerUsado(casos.anulado.id)).toBe(false);
  const inexistente = (await marcar(page, { token: randomUUID() })).cuerpo;
  expect(inexistente).toMatchObject({ resultado: "no_existe", nombre_comprador: null, ingreso_at: null });
  expect(inexistente.pedido ?? null).toBeNull();
});

test("el mismo QR escaneado ocho veces a la vez se entrega una sola vez", async ({ page }) => {
  await login(page);
  const resultados = await page.evaluate(async (token) => {
    const responses = await Promise.all(Array.from({ length: 8 }, () => fetch("/api/puerta/marcar", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) })));
    return Promise.all(responses.map(async (response) => response.json() as Promise<{ resultado: string; ingreso_at: string | null; pedido: unknown }>));
  }, casos.rafaga.id);
  expect(resultados.filter((item) => item.resultado === "admitido")).toHaveLength(1);
  expect(resultados.filter((item) => item.resultado === "ya_usado")).toHaveLength(7);
  expect(new Set(resultados.map((item) => item.ingreso_at)).size).toBe(1);
  expect(resultados.every((item) => JSON.stringify(item.pedido) === JSON.stringify(pedidoEsperado(COMPLETO)))).toBe(true);
});

test("marcar responde un objeto con `token` y una lista con `tokens`, también con un solo vale", async ({ page }) => {
  await login(page);
  const objeto = await marcar(page, { token: casos.objeto.id });
  expect(objeto.status).toBe(200);
  expect(objeto.cuerpo).toMatchObject({ token: casos.objeto.id, resultado: "admitido", pedido: pedidoEsperado(COMPLETO), nombre_comprador: casos.objeto.comprador });
  expect(objeto.cuerpo).not.toHaveProperty("resultados");

  const unoEnLista = await marcar(page, { tokens: [casos.uno.id] });
  expect(unoEnLista.status).toBe(200);
  expect(unoEnLista.cuerpo).not.toHaveProperty("resultado");
  expect(unoEnLista.cuerpo.resultados).toEqual([expect.objectContaining({ token: casos.uno.id, resultado: "admitido", pedido: pedidoEsperado(COMPLETO) })]);

  const lote = await marcar(page, { tokens: [casos.lote1.id, casos.lote2.id, casos.uno.id, randomUUID()] });
  expect(lote.status).toBe(200);
  const resultadosLote = lote.cuerpo.resultados as Array<{ token: string; resultado: string }>;
  expect(resultadosLote.map((item) => item.resultado)).toEqual(["admitido", "admitido", "ya_usado", "no_existe"]);

  for (const invalido of [{}, { token: "no-es-uuid" }, { tokens: [] }, { tokens: [casos.sw.id, casos.sw.id] }, { tokens: [casos.sw.id, "x"] }, { tokens: Array.from({ length: 101 }, () => randomUUID()) }, { token: 5 }]) {
    const respuesta = await marcar(page, invalido);
    expect(respuesta.status, JSON.stringify(invalido).slice(0, 60)).toBe(400);
  }
  expect(await leerUsado(casos.sw.id)).toBe(false);
});

test("ENTREGAR muestra el pedido completo, permanece hasta «Siguiente» y no procesa otros QR mientras tanto", async ({ page }) => {
  await instalarDetector(page);
  await login(page);
  const estado = page.getByRole("status");
  await escanear(page, casos.visual.id);
  await expect(estado.locator("strong")).toHaveText("ENTREGAR");
  await esperarPedido(estado, COMPLETO);
  await expect(estado).toContainText(casos.visual.comprador);
  await expect(estado).toContainText(/Entregado a las \d{1,2}:\d{2} [ap]\. m\./);
  const horaInicial = (await estado.getByText(/Entregado a las/).textContent()) ?? "";
  const { data } = await db().from("entradas").select("usado,usado_at").eq("id", casos.visual.id).single();
  expect(data?.usado).toBe(true);
  const lima = horaLima(data!.usado_at);
  expect(horaInicial).toContain(`${lima.hora}:${lima.minuto}`);
  expect(horaInicial).toMatch(lima.meridiano === "am" ? /a\. m\./ : /p\. m\./);

  // No se cierra solo: cuatro segundos después, el guardia sigue viendo qué entregar.
  await page.waitForTimeout(4000);
  await expect(estado.locator("strong")).toHaveText("ENTREGAR");
  await esperarPedido(estado, COMPLETO);

  // Mientras está abierto, otro QR no se procesa: no llega al servidor.
  await escanear(page, casos.siguiente.id);
  await page.waitForTimeout(1200);
  expect(await leerUsado(casos.siguiente.id)).toBe(false);
  await expect(estado.locator("strong")).toHaveText("ENTREGAR");
  await expect(estado).toContainText(casos.visual.comprador);

  await page.getByRole("button", { name: "Siguiente" }).click();
  await expect(estado).toBeHidden();
  expect(await leerUsado(casos.siguiente.id)).toBe(false);

  // Cerrada la pantalla, el siguiente QR sí se procesa.
  await escanear(page, casos.siguiente.id);
  await expect(estado.locator("strong")).toHaveText("ENTREGAR");
  await expect(estado).toContainText(casos.siguiente.comprador);
  expect(await leerUsado(casos.siguiente.id)).toBe(true);
  await page.getByRole("button", { name: "Siguiente" }).click();
  await expect(estado).toBeHidden();
});

test("NO ENTREGAR se cierra solo y dice por qué, con el pedido y la hora original", async ({ page }) => {
  await instalarDetector(page);
  await login(page);
  const estado = page.getByRole("status");
  await escanear(page, casos.visual.id);
  await expect(estado.locator("strong")).toHaveText("NO ENTREGAR");
  await expect(estado).toContainText("Pedido ya entregado");
  await expect(estado).toContainText(casos.visual.comprador);
  await esperarPedido(estado, COMPLETO);
  await expect(estado).toContainText(/Entregado a las \d{1,2}:\d{2} [ap]\. m\./);
  await expect(page.getByRole("button", { name: "Siguiente" })).toHaveCount(0);
  await expect(estado).toBeHidden({ timeout: 6000 });

  await escanear(page, casos.anulado.id);
  await expect(estado.locator("strong")).toHaveText("NO ENTREGAR");
  await expect(estado).toContainText("Vale anulado");
  await expect(estado).toBeHidden({ timeout: 6000 });

  await escanear(page, randomUUID());
  await expect(estado.locator("strong")).toHaveText("NO ENTREGAR");
  await expect(estado).toContainText("Vale no válido");
  await expect(estado).toBeHidden({ timeout: 6000 });

  // Un QR de otro sitio no es un vale: no llega ni a consultarse.
  await page.evaluate(() => { (window as unknown as { __qrE2e?: string }).__qrE2e = "https://otro-sitio.example/v/00000000-0000-4000-8000-000000000000"; });
  await expect(estado).toContainText("Vale no válido");
});

test("precarga y búsqueda minimizan PII y resumen el pedido", async ({ page }) => {
  await login(page);
  const precarga = await page.evaluate(async () => (await (await fetch("/api/puerta/precarga")).json()));
  const textoPrecarga = JSON.stringify(precarga);
  expect(textoPrecarga).not.toContain("@example.test");
  expect(textoPrecarga).not.toContain(celular);
  const propios = (precarga.entradas as Array<Record<string, unknown>>).filter((vale) => String(vale.nombreComprador).startsWith(prefijo));
  // Un vale por pedido, y el anulado no se precarga.
  expect(propios).toHaveLength(Object.values(casos).filter((valor) => !valor.anulada).length);
  expect(propios.every((vale) => Object.keys(vale).sort().join() === "ingresoAt,nombreComprador,pedido,token,usado")).toBe(true);
  expect(propios.find((vale) => vale.token === casos.concurrente.id)).toMatchObject({ pedido: pedidoEsperado(COMPLETO), usado: true, nombreComprador: casos.concurrente.comprador });
  expect(propios.find((vale) => vale.token === casos.entregado.id)).toMatchObject({ pedido: pedidoEsperado({ Chuletada: 1, Torta: 2 }), usado: true });
  expect(propios.find((vale) => vale.token === casos.anulado.id)).toBeUndefined();

  const buscar = async (q: string) => (await page.evaluate(async (termino) => (await (await fetch(`/api/puerta/buscar?q=${encodeURIComponent(termino)}`)).json()), q)) as { resultados: Array<Record<string, unknown>> };
  const busqueda = await buscar(casos.concurrente.comprador);
  const serializado = JSON.stringify(busqueda);
  expect(serializado).toContain(celular.slice(-3));
  expect(serializado).not.toContain(celular);
  expect(serializado).not.toContain("@example.test");
  expect(busqueda.resultados).toHaveLength(1);
  expect(busqueda.resultados[0]).toMatchObject({ nombreComprador: casos.concurrente.comprador, celularUltimos3: celular.slice(-3), estadoPago: "pagado", pedido: resumenEsperado(COMPLETO), entregado: true });

  const sinEntregar = (await buscar(casos.offline.comprador)).resultados[0];
  expect(sinEntregar).toMatchObject({ pedido: "2 Chuletada · 1 Papa rellena · 1 Torta", entregado: false });
  const entregado = (await buscar(casos.entregado.comprador)).resultados[0];
  expect(entregado).toMatchObject({ pedido: "1 Chuletada · 2 Torta", entregado: true });
  const pendiente = await buscar(compradorPendiente);
  expect(pendiente.resultados).toEqual([expect.objectContaining({ nombreComprador: compradorPendiente, estadoPago: "pendiente", pedido: "2 Torta", entregado: false })]);
});

test("la búsqueda manual indica qué falta entregar, si ya se entregó y si el pago no está validado", async ({ page }) => {
  await login(page);
  await page.getByPlaceholder("Nombre o celular").fill(compradorPendiente);
  await page.getByRole("button", { name: "Buscar" }).click();
  await expect(page.getByText(compradorPendiente, { exact: true })).toBeVisible();
  await expect(page.getByText("Pago sin validar")).toBeVisible();
  await expect(page.getByText(/Por entregar/)).toHaveCount(0);

  await page.getByPlaceholder("Nombre o celular").fill(casos.offline.comprador);
  await page.getByRole("button", { name: "Buscar" }).click();
  await expect(page.getByText(casos.offline.comprador, { exact: true })).toBeVisible();
  await expect(page.getByText(/Cel\. \*\*\*321/)).toBeVisible();
  await expect(page.getByText("Por entregar: 2 Chuletada · 1 Papa rellena · 1 Torta")).toBeVisible();

  await page.getByPlaceholder("Nombre o celular").fill(casos.entregado.comprador);
  await page.getByRole("button", { name: "Buscar" }).click();
  await expect(page.getByText(casos.entregado.comprador, { exact: true })).toBeVisible();
  await expect(page.getByText("Pedido ya entregado")).toBeVisible();
  await expect(page.getByText(/Por entregar/)).toHaveCount(0);

  // Al buscar por celular tampoco se devuelve el número completo.
  await page.getByPlaceholder("Nombre o celular").fill(celular);
  await page.getByRole("button", { name: "Buscar" }).click();
  await expect(page.getByText(casos.offline.comprador, { exact: true })).toBeVisible();
  await expect(page.getByText(celular)).toHaveCount(0);
});

test("la precarga lee todos los vales aunque pasen de 1000", async ({ page }) => {
  const cliente = db();
  const idsRegistros = Array.from({ length: 1100 }, () => randomUUID());
  const idsVales = Array.from({ length: 1100 }, () => randomUUID());
  const nombre = `Paginación ${randomUUID().slice(0, 6)}`;
  try {
    for (let desde = 0; desde < idsRegistros.length; desde += 500) {
      const lote = idsRegistros.slice(desde, desde + 500);
      const registros = await cliente.from("registros").insert(lote.map((id) => ({ id, nombre_pagador: nombre, celular: "900000000", email: `${id}@example.test`, cantidad_total: 1, monto_esperado: 5, status: "pagado" })));
      expect(registros.error).toBeNull();
      const vales = await cliente.from("entradas").insert(lote.map((registro_id, i) => ({ id: idsVales[desde + i], registro_id, usado: false })));
      expect(vales.error).toBeNull();
    }
    await login(page);
    const { count } = await cliente.from("entradas").select("id", { count: "exact", head: true }).eq("anulada", false);
    const precarga = await page.evaluate(async () => (await (await fetch("/api/puerta/precarga")).json()) as { entradas: Array<{ token: string }> });
    const recibidos = new Set(precarga.entradas.map((vale) => vale.token));
    expect(recibidos.size).toBe(precarga.entradas.length);
    expect(precarga.entradas.length).toBeGreaterThan(1000);
    for (const id of idsVales) expect(recibidos.has(id), id).toBe(true);
    expect(precarga.entradas.length).toBeGreaterThanOrEqual((count ?? 0) - 5);
  } finally {
    await borrarRegistros(idsRegistros);
  }
});

test("el service worker es puerta-v5 y nunca guarda /api, /admin ni _rsc", async ({ page, request }) => {
  const fuente = await (await request.get("/sw.js")).text();
  expect(fuente).toContain('"puerta-v5"');
  expect(fuente).toContain('url.pathname.startsWith("/api/")');
  expect(fuente).toContain('url.pathname.startsWith("/admin")');
  expect(fuente).toContain('searchParams.has("_rsc")');

  await login(page);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(async () => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  // Con el worker controlando la página, los datos vivos siguen saliendo de la red.
  const primera = await page.evaluate(async () => (await (await fetch("/api/puerta/precarga")).json()) as { entradas: Array<{ token: string; usado: boolean }> });
  expect(primera.entradas.find((vale) => vale.token === casos.sw.id)?.usado).toBe(false);
  await db().from("entradas").update({ usado: true, usado_at: new Date().toISOString(), usado_por: "e2e" }).eq("id", casos.sw.id);
  const segunda = await page.evaluate(async () => (await (await fetch("/api/puerta/precarga")).json()) as { entradas: Array<{ token: string; usado: boolean }> });
  expect(segunda.entradas.find((vale) => vale.token === casos.sw.id)?.usado).toBe(true);
  await page.evaluate(async () => { await fetch("/api/puerta/buscar?q=zz"); await fetch("/admin/login"); await fetch("/puerta/escaner?_rsc=abc"); });

  const guardado = await page.evaluate(async () => {
    const resultado: Record<string, string[]> = {};
    for (const nombre of await caches.keys()) resultado[nombre] = (await (await caches.open(nombre)).keys()).map((peticion) => new URL(peticion.url).pathname + new URL(peticion.url).search);
    return resultado;
  });
  expect(Object.keys(guardado)).toEqual(["puerta-v5"]);
  const rutas = guardado["puerta-v5"];
  expect(rutas.length).toBeGreaterThan(0);
  expect(rutas.filter((ruta) => ruta.startsWith("/api/") || ruta.startsWith("/admin") || ruta.includes("_rsc"))).toEqual([]);
});

test("sincroniza la cola local, la deja vacía y conserva el shell PWA sin red", async ({ page, context, request }) => {
  await login(page);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.evaluate((token) => localStorage.setItem("puerta:cola:v1", JSON.stringify([token])), casos.cola.id);
  await page.reload();
  await expect.poll(async () => leerUsado(casos.cola.id)).toBe(true);
  // Una cola de un solo vale queda vacía tras sincronizar.
  await expect.poll(async () => page.evaluate(() => localStorage.getItem("puerta:cola:v1"))).toBe("[]");
  await expect.poll(async () => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  expect((await request.get("/manifest.json")).status()).toBe(200);
  expect((await request.get("/sw.js")).status()).toBe(200);
  await context.setOffline(true);
  const precargaLocal = await page.evaluate(() => localStorage.getItem("puerta:precarga:v2"));
  expect(precargaLocal).toContain(casos.offline.comprador);
  expect(precargaLocal).toContain("Chuletada");
  await page.getByPlaceholder("Nombre o celular").fill(casos.offline.comprador);
  await page.getByRole("button", { name: "Buscar" }).click();
  await expect(page.getByText(casos.offline.comprador, { exact: true })).toBeVisible();
  await expect(page.getByText("Por entregar: 2 Chuletada · 1 Papa rellena · 1 Torta")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Escáner" })).toBeVisible();
  await context.setOffline(false);
});

test("tras un escaneo en línea correcto también se vacía la cola pendiente", async ({ page }) => {
  await instalarDetector(page);
  await login(page);
  await expect.poll(async () => page.evaluate(() => localStorage.getItem("puerta:precarga:v2"))).toContain(casos.cola2.comprador);
  await page.evaluate((token) => localStorage.setItem("puerta:cola:v1", JSON.stringify([token])), casos.cola2.id);
  await escanear(page, casos.enLinea.id);
  await expect(page.getByRole("status").locator("strong")).toHaveText("ENTREGAR");
  await expect.poll(async () => page.evaluate(() => localStorage.getItem("puerta:cola:v1"))).toBe("[]");
  const { data } = await db().from("entradas").select("id,usado").in("id", [casos.cola2.id, casos.enLinea.id]);
  expect(data?.every((vale) => vale.usado)).toBe(true);
});

test("sin red muestra el pedido completo desde la precarga, avisa que falta sincronizar y no entrega dos veces", async ({ page, context }) => {
  await instalarDetector(page);
  await login(page);
  await expect.poll(async () => page.evaluate(() => localStorage.getItem("puerta:precarga:v2"))).toContain(casos.offline.id);
  const local = (await page.evaluate(() => localStorage.getItem("puerta:precarga:v2")))!;
  expect(local).not.toContain("@example.test");
  expect(JSON.parse(local).find((vale: { token: string }) => vale.token === casos.offline.id).pedido).toEqual(pedidoEsperado(COMPLETO));
  await context.setOffline(true);
  const estado = page.getByRole("status");
  await escanear(page, casos.offline.id);
  await expect(estado.locator("strong")).toHaveText("ENTREGAR");
  await esperarPedido(estado, COMPLETO);
  await expect(estado).toContainText(casos.offline.comprador);
  await expect(estado).toContainText("Pendiente de sincronización");
  await expect(page.getByText("Modo degradado")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("puerta:cola:v1"))).toContain(casos.offline.id);
  // También sin red hay que tocar «Siguiente» para seguir.
  await page.waitForTimeout(3000);
  await expect(estado.locator("strong")).toHaveText("ENTREGAR");
  await page.getByRole("button", { name: "Siguiente" }).click();
  await expect(estado).toBeHidden();

  await escanear(page, casos.offline.id);
  await expect(estado.locator("strong")).toHaveText("NO ENTREGAR");
  await expect(estado).toContainText("Pedido ya entregado");
  await esperarPedido(estado, COMPLETO);
  await expect(estado).toBeHidden({ timeout: 6000 });
  await escanear(page, randomUUID());
  await expect(estado).toContainText("Vale no válido");

  expect(await leerUsado(casos.offline.id)).toBe(false);
  await context.setOffline(false);
  await expect.poll(async () => leerUsado(casos.offline.id)).toBe(true);
  await expect.poll(async () => page.evaluate(() => localStorage.getItem("puerta:cola:v1"))).toBe("[]");
  await expect(page.getByText("En línea")).toBeVisible();
});

test("ajustar conserva el QR y el escaneo posterior muestra el pedido nuevo; entregado, el ajuste da error", async ({ page }) => {
  const cliente = db();
  const catalogo = await productos();
  const original = (await valeVigente(casos.ajustable.registroId))!;
  expect(original.id).toBe(casos.ajustable.id);
  const nuevo: Cantidades = { Chuletada: 1, Torta: 3 };
  const aSql = (cantidades: Cantidades) => itemsApi(cantidades, catalogo).map((item) => ({ producto_id: item.productoId, cantidad: item.cantidad }));
  const ajuste = await cliente.rpc("ajustar_compra_pagada", { p_id: casos.ajustable.registroId, p_items: aSql(nuevo), p_admin_id: null });
  expect(ajuste.error).toBeNull();
  expect(await valesDe(casos.ajustable.registroId)).toEqual([original]);

  await login(page);
  const resultado = (await marcar(page, { token: casos.ajustable.id })).cuerpo;
  expect(resultado).toMatchObject({ resultado: "admitido", pedido: pedidoEsperado(nuevo) });

  // Ya entregado: el ajuste se rechaza con P0001 y no cambia nada.
  const leerItems = async () => (await cliente.from("registro_items").select("producto_nombre,cantidad").eq("registro_id", casos.ajustable.registroId).order("producto_nombre")).data;
  const itemsAntes = await leerItems();
  const tarde = await cliente.rpc("ajustar_compra_pagada", { p_id: casos.ajustable.registroId, p_items: aSql({ Torta: 1 }), p_admin_id: null });
  expect(tarde.error?.code).toBe("P0001");
  expect(tarde.error?.message).toContain("El pedido ya fue entregado y no se puede modificar");
  expect(await leerItems()).toEqual(itemsAntes);
});

test("ajuste y escaneo simultáneos terminan coherentes: o se entregó lo nuevo o el ajuste dio 409", async ({ page }) => {
  await login(page);
  const catalogo = await productos();
  const nuevo: Cantidades = { Chuletada: 3, Torta: 1 };
  const original: Cantidades = { Chuletada: 1 };
  const items = itemsApi(nuevo, catalogo).map((item) => ({ producto_id: item.productoId, cantidad: item.cantidad }));
  const resultados: string[] = [];
  for (let vuelta = 0; vuelta < 6; vuelta += 1) {
    const valor: Caso = { id: randomUUID(), registroId: randomUUID(), comprador: `${prefijo} carrera ${vuelta}`, items: original };
    await insertarPedidoConVale({ id: valor.registroId, nombre: valor.comprador, items: original, valeId: valor.id });
    const [ajuste, entrega] = await Promise.all([
      db().rpc("ajustar_compra_pagada", { p_id: valor.registroId, p_items: items, p_admin_id: null }),
      marcar(page, { token: valor.id }),
    ]);
    expect(entrega.cuerpo.resultado, `vuelta ${vuelta}`).toBe("admitido");
    const guardado = ((await db().from("registro_items").select("producto_nombre,cantidad").eq("registro_id", valor.registroId)).data ?? []);
    const hoy = pedidoEsperado(guardado.reduce((acum, fila) => ({ ...acum, [fila.producto_nombre]: fila.cantidad }), {} as Cantidades));
    if (ajuste.error === null) {
      // Se ajustó antes de entregar: lo que se mostró al guardia es el pedido nuevo.
      resultados.push("ajustado");
      expect(entrega.cuerpo.pedido, `vuelta ${vuelta}`).toEqual(pedidoEsperado(nuevo));
      expect(hoy).toEqual(pedidoEsperado(nuevo));
    } else {
      // Se entregó antes de ajustar: el ajuste se rechazó y el pedido quedó como se entregó.
      resultados.push("entregado");
      expect(ajuste.error.code, `vuelta ${vuelta}`).toBe("P0001");
      expect(ajuste.error.message).toContain("ya fue entregado");
      expect(entrega.cuerpo.pedido, `vuelta ${vuelta}`).toEqual(pedidoEsperado(original));
      expect(hoy).toEqual(pedidoEsperado(original));
    }
    expect(await valesDe(valor.registroId)).toHaveLength(1);
  }
  expect(resultados).toHaveLength(6);
});
