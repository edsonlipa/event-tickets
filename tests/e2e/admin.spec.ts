import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

import {
  actualizarProducto, comprometidas, db, evento, fijarFechaEvento, guardarProductos, insertarPedido, itemsDe,
  limpiar, MAILPIT, NOMBRES, productos, resumenEsperado, valeVigente, valesDe, type Cantidades,
} from "../helpers/datos";

const emailAdmin = `admin-${randomUUID()}@example.test`;
const passwordAdmin = "Admin-E2E-2026!";
let adminId = "";
let restaurarFecha: () => Promise<void>;
let restaurarProductos: () => Promise<void>;

type Caso = { id: string; nombre: string; items: Cantidades };
const casos: Record<"loteA" | "loteB" | "concurrente" | "rechazo" | "ajuste", Caso> = {
  loteA: { id: randomUUID(), nombre: `Lote A ${randomUUID().slice(0, 6)}`, items: { Chuletada: 1, "Papa rellena": 1 } },
  loteB: { id: randomUUID(), nombre: `Lote B ${randomUUID().slice(0, 6)}`, items: { Torta: 3 } },
  concurrente: { id: randomUUID(), nombre: `Concurrente ${randomUUID().slice(0, 6)}`, items: { Chuletada: 1, "Papa rellena": 1, Torta: 1 } },
  rechazo: { id: randomUUID(), nombre: `Rechazo ${randomUUID().slice(0, 6)}`, items: { Torta: 1 } },
  ajuste: { id: randomUUID(), nombre: "=2+2", items: { Chuletada: 2 } },
};
const rellenoIds: string[] = [];
const nombreFormula = `+Relleno 1 ${randomUUID().slice(0, 6)}`;

async function login(page: Page) {
  await page.goto("/admin/login");
  await page.getByLabel("Correo").fill(emailAdmin);
  await page.getByLabel("Contraseña").fill(passwordAdmin);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("heading", { name: "Registros de compra" })).toBeVisible();
}

/**
 * Conteos leídos directamente de las tablas, sin pasar por las funciones del sistema.
 * Confirmadas = porciones de pedidos pagados; entregadas = porciones de pedidos cuyo vale se usó.
 */
async function conteoIndependiente() {
  const cliente = db();
  const { data: lineas } = await cliente.from("registro_items").select("registro_id,producto_nombre,cantidad,registros!inner(status)");
  const { data: vales } = await cliente.from("entradas").select("registro_id").eq("usado", true).eq("anulada", false);
  const entregados = new Set((vales ?? []).map((vale) => vale.registro_id));
  const estado = (linea: { registros: unknown }) => ((Array.isArray(linea.registros) ? linea.registros[0] : linea.registros) as { status: string }).status;
  const resultado: Record<string, { confirmadas: number; entregadas: number; porValidar: number }> = {};
  for (const nombre of NOMBRES) {
    const propias = (lineas ?? []).filter((linea) => linea.producto_nombre === nombre);
    const suma = (filas: typeof propias) => filas.reduce((total, linea) => total + linea.cantidad, 0);
    const pagadas = propias.filter((linea) => estado(linea) === "pagado");
    resultado[nombre] = {
      confirmadas: suma(pagadas),
      entregadas: suma(pagadas.filter((linea) => entregados.has(linea.registro_id))),
      porValidar: suma(propias.filter((linea) => estado(linea) === "pendiente")),
    };
  }
  return resultado;
}

async function celdasProducto(page: Page, nombre: string) {
  const fila = page.locator("tbody tr").filter({ has: page.locator("th", { hasText: nombre }) });
  return (await fila.locator("td").allTextContents()).map((texto) => texto.trim());
}

function leerCsv(texto: string) {
  const filas: string[][] = [];
  let fila: string[] = [];
  let campo = "";
  let entreComillas = false;
  for (let i = 0; i < texto.length; i += 1) {
    const c = texto[i];
    if (entreComillas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i += 1; } else if (c === '"') entreComillas = false; else campo += c;
    } else if (c === '"') entreComillas = true;
    else if (c === ",") { fila.push(campo); campo = ""; }
    else if (c === "\r" && texto[i + 1] === "\n") { fila.push(campo); filas.push(fila); fila = []; campo = ""; i += 1; }
    else campo += c;
  }
  if (campo || fila.length) { fila.push(campo); filas.push(fila); }
  return filas;
}

async function ejecutarPatch(page: Page, id: string, cuerpo: unknown) {
  return page.evaluate(async ([registroId, datos]) => {
    const respuesta = await fetch(`/api/admin/registros/${registroId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(datos) });
    return { status: respuesta.status, cuerpo: await respuesta.json() as { error?: string } };
  }, [id, cuerpo] as const);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  restaurarFecha = await fijarFechaEvento();
  restaurarProductos = await guardarProductos();
  const client = db();
  const { data: usuario, error: usuarioError } = await client.auth.admin.createUser({
    email: emailAdmin,
    password: passwordAdmin,
    email_confirm: true,
    app_metadata: { role: "admin" },
  });
  if (usuarioError || !usuario.user) throw usuarioError ?? new Error("No se creó el admin E2E.");
  adminId = usuario.user.id;
  for (const producto of Object.values(await productos())) await actualizarProducto(producto.id, { stock_maximo: null, activo: true });

  const principales = Object.values(casos);
  const relleno: Caso[] = Array.from({ length: 9 }, (_, index) => ({
    id: randomUUID(), nombre: index === 0 ? nombreFormula : `Relleno ${index + 1} ${randomUUID().slice(0, 6)}`, items: { Torta: 1 },
  }));
  const registros = [...principales, ...relleno];
  rellenoIds.push(...relleno.map((registro) => registro.id));
  const ahora = Date.now();
  // `created_at` en el futuro: estos 14 pedidos encabezan la bandeja sin importar qué más haya.
  for (const [index, registro] of registros.entries()) {
    await insertarPedido({
      id: registro.id,
      nombre: registro.nombre,
      celular: `99999${String(index).padStart(4, "0")}`,
      email: `comprador-${registro.id}@example.test`,
      items: registro.items,
      createdAt: new Date(ahora + (registros.length - index) * 1000 + 60_000).toISOString(),
    });
    // El código de operación quedó solo como dato histórico buscable.
    await client.from("comprobantes").update({ codigo_operacion: registro.id === casos.ajuste.id ? null : String(10_000_000 + index) }).eq("registro_id", registro.id);
  }
});

test.afterAll(async () => {
  await limpiar();
  await restaurarProductos();
  await restaurarFecha();
  if (adminId) await db().auth.admin.deleteUser(adminId);
});

test("protege páginas y APIs sin una sesión admin", async ({ page, request }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/login$/);
  await page.goto(`/admin/registros/${casos.loteA.id}`);
  await expect(page).toHaveURL(/\/admin\/login$/);
  const catalogo = await productos();
  const items = [{ productoId: catalogo.Chuletada.id, cantidad: 4 }];
  expect((await request.post(`/api/admin/registros/${casos.loteA.id}/confirmar`)).status()).toBe(401);
  expect((await request.post("/api/admin/registros/confirmar-lote", { data: { ids: [casos.loteA.id] } })).status()).toBe(401);
  expect((await request.post(`/api/admin/registros/${casos.loteA.id}/rechazar`, { data: { motivo: "no autorizado" } })).status()).toBe(401);
  expect((await request.post(`/api/admin/registros/${casos.loteA.id}/reenviar`)).status()).toBe(401);
  expect((await request.patch(`/api/admin/registros/${casos.ajuste.id}`, { data: { items } })).status()).toBe(401);
  expect((await request.get("/api/admin/export")).status()).toBe(401);
  const { data } = await db().from("registros").select("status").eq("id", casos.loteA.id).single();
  expect(data?.status).toBe("pendiente");
});

test("el detalle de un pedido pendiente muestra productos, monto y suma declarada, sin vale", async ({ page }) => {
  await login(page);
  await page.goto(`/admin/registros/${casos.concurrente.id}`);
  await expect(page.getByText("1 × Chuletada, 1 × Papa rellena, 1 × Torta")).toBeVisible();
  await expect(page.getByText("S/ 33.00", { exact: true })).toBeVisible();
  await expect(page.getByText("S/ 33.00 (+0.00)")).toBeVisible();
  await expect(page.getByText("Vale del pedido")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Modificar pedido" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Confirmar pago" })).toBeVisible();
});

test("muestra 12 comprobantes con su pedido, busca por operación y confirma un lote", async ({ page }) => {
  await login(page);
  await expect(page.locator("article")).toHaveCount(12);

  const articuloA = page.locator("article").filter({ hasText: casos.loteA.nombre });
  const articuloB = page.locator("article").filter({ hasText: casos.loteB.nombre });
  await expect(articuloA).toContainText("1 Chuletada · 1 Papa rellena");
  await expect(articuloA).toContainText("S/ 28.00");
  await expect(articuloB).toContainText("3 Torta");
  await expect(articuloB).toContainText("S/ 15.00");

  const antes = await conteoIndependiente();
  await articuloA.getByRole("checkbox").check();
  await articuloB.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Confirmar lote (2)" }).click();
  await expect(page.getByText("2 pago(s) confirmado(s).")).toBeVisible();

  const client = db();
  const { data: pagados } = await client.from("registros").select("id,status").in("id", [casos.loteA.id, casos.loteB.id]);
  expect(pagados?.every((registro) => registro.status === "pagado")).toBe(true);
  // Cada compra confirmada recibe un único vale, sin importar cuántas porciones tenga.
  expect(await valesDe(casos.loteA.id)).toHaveLength(1);
  expect(await valesDe(casos.loteB.id)).toHaveLength(1);

  // Tabla «Porciones por producto»: lo que se ve coincide con lo que hay en las tablas.
  const despues = await conteoIndependiente();
  expect(despues.Chuletada.confirmadas - antes.Chuletada.confirmadas).toBe(1);
  expect(despues["Papa rellena"].confirmadas - antes["Papa rellena"].confirmadas).toBe(1);
  expect(despues.Torta.confirmadas - antes.Torta.confirmadas).toBe(3);
  expect(antes.Torta.porValidar - despues.Torta.porValidar).toBe(3);
  await page.reload();
  for (const nombre of NOMBRES) {
    const esperado = despues[nombre];
    expect(await celdasProducto(page, nombre), nombre).toEqual([
      String(esperado.confirmadas), String(esperado.entregadas), String(esperado.confirmadas - esperado.entregadas), String(esperado.porValidar), "Sin tope",
    ]);
  }

  await page.getByPlaceholder("Nombre, celular, email o código histórico").fill("10000000");
  await page.getByRole("button", { name: "Buscar" }).click();
  await expect(page.locator("article")).toHaveCount(1);
  await expect(page.getByText(casos.loteA.nombre, { exact: true })).toBeVisible();
  await page.locator("article").getByRole("link", { name: "Ver detalle" }).click();
  await expect(page.getByText("Operación: 10000000", { exact: false })).toBeVisible();
});

test("la confirmación concurrente es idempotente y emite un solo correo", async ({ page }) => {
  await login(page);
  const statuses = await page.evaluate(async (id) => {
    const respuestas = await Promise.all([
      fetch(`/api/admin/registros/${id}/confirmar`, { method: "POST" }),
      fetch(`/api/admin/registros/${id}/confirmar`, { method: "POST" }),
    ]);
    return respuestas.map((respuesta) => respuesta.status);
  }, casos.concurrente.id);
  expect(statuses).toEqual([200, 200]);
  const vales = await valesDe(casos.concurrente.id);
  expect(vales).toHaveLength(1);
  expect(vales[0]).toMatchObject({ usado: false, anulada: false });
  const { data: envios } = await db().from("email_envios").select("exito").eq("registro_id", casos.concurrente.id).eq("tipo", "entradas");
  expect(envios).toEqual([{ exito: true }]);
});

test("rechaza con motivo, conserva el pedido y orienta sin código", async ({ page, request }) => {
  await login(page);
  const antes = await comprometidas((await productos()).Torta.id);
  await page.goto(`/admin/registros/${casos.rechazo.id}`);
  await page.getByLabel("Motivo de rechazo").fill("El monto del comprobante no coincide");
  await page.getByRole("button", { name: "Rechazar" }).click();
  await expect(page.getByText("Este registro ya está rechazado.")).toBeVisible();
  const { data } = await db().from("registros").select("status,motivo_rechazo").eq("id", casos.rechazo.id).single();
  expect(data).toMatchObject({ status: "rechazado", motivo_rechazo: "El monto del comprobante no coincide" });
  // La auditoría conserva el pedido, no emite vales y libera la porción reservada.
  expect(await itemsDe(casos.rechazo.id)).toHaveLength(1);
  expect(await valesDe(casos.rechazo.id)).toHaveLength(0);
  expect(await comprometidas((await productos()).Torta.id)).toBe(antes - 1);
  const destinatario = `comprador-${casos.rechazo.id}@example.test`;
  let messageId = "";
  await expect.poll(async () => {
    const response = await request.get(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${destinatario}`)}`);
    const body = await response.json() as { messages: Array<{ ID: string }> };
    messageId = body.messages[0]?.ID ?? "";
    return messageId;
  }).not.toBe("");
  const correo = await (await request.get(`${MAILPIT}/api/v1/message/${messageId}`)).json() as { HTML: string };
  expect(correo.HTML).toContain("adjuntar un comprobante claro con los datos corregidos");
  expect(correo.HTML).not.toContain("código de operación");
});

test("el ajuste por API valida el pedido completo y respeta tope, estado y entregas", async ({ page }) => {
  await login(page);
  const catalogo = await productos();
  const [chuletada, papa, torta] = [catalogo.Chuletada.id, catalogo["Papa rellena"].id, catalogo.Torta.id];
  const antes = { vales: await valesDe(casos.concurrente.id), items: await itemsDe(casos.concurrente.id) };

  const invalidos: Array<[string, unknown, number]> = [
    ["lista vacía", { items: [] }, 400],
    ["todo en cero", { items: [{ productoId: chuletada, cantidad: 0 }] }, 400],
    ["sin items", {}, 400],
    ["21 porciones", { items: [{ productoId: chuletada, cantidad: 21 }] }, 400],
    ["negativa", { items: [{ productoId: chuletada, cantidad: -1 }] }, 400],
    ["decimal", { items: [{ productoId: chuletada, cantidad: 1.5 }] }, 400],
    ["repetido", { items: [{ productoId: chuletada, cantidad: 1 }, { productoId: chuletada, cantidad: 1 }] }, 400],
    ["formato antiguo", { cantidadPersonas: 4 }, 400],
    ["producto inexistente", { items: [{ productoId: randomUUID(), cantidad: 1 }] }, 409],
  ];
  for (const [caso, cuerpo, esperado] of invalidos) {
    const respuesta = await ejecutarPatch(page, casos.concurrente.id, cuerpo);
    expect(respuesta.status, `${caso}: ${respuesta.cuerpo.error ?? ""}`).toBe(esperado);
  }
  expect(await valesDe(casos.concurrente.id)).toEqual(antes.vales);
  expect(await itemsDe(casos.concurrente.id)).toEqual(antes.items);

  // Solo se ajusta una compra pagada.
  const rechazado = await ejecutarPatch(page, casos.rechazo.id, { items: [{ productoId: torta, cantidad: 2 }] });
  expect(rechazado).toMatchObject({ status: 409, cuerpo: { error: expect.stringContaining("pagada") } });
  const pendiente = await ejecutarPatch(page, rellenoIds[1], { items: [{ productoId: torta, cantidad: 2 }] });
  expect(pendiente.status).toBe(409);

  // El tope de stock también rige al subir un pedido ya pagado.
  await actualizarProducto(torta, { stock_maximo: await comprometidas(torta) });
  try {
    const agotado = await ejecutarPatch(page, casos.concurrente.id, { items: [{ productoId: chuletada, cantidad: 1 }, { productoId: papa, cantidad: 1 }, { productoId: torta, cantidad: 2 }] });
    expect(agotado).toMatchObject({ status: 409, cuerpo: { error: expect.stringContaining("No quedan suficientes porciones de Torta") } });
    expect(await itemsDe(casos.concurrente.id)).toEqual(antes.items);
    // Bajar nunca choca con el tope, y el vale sigue siendo el mismo.
    const baja = await ejecutarPatch(page, casos.concurrente.id, { items: [{ productoId: chuletada, cantidad: 1 }, { productoId: papa, cantidad: 1 }] });
    expect(baja.status).toBe(200);
    expect((await itemsDe(casos.concurrente.id)).map((item) => item.producto_nombre)).toEqual(["Chuletada", "Papa rellena"]);
    expect(await valesDe(casos.concurrente.id)).toEqual(antes.vales);
  } finally {
    await actualizarProducto(torta, { stock_maximo: null });
  }

  // Un producto desactivado no se puede agregar a un pedido que no lo tenía.
  await actualizarProducto(papa, { activo: false });
  try {
    const sinPapa = await ejecutarPatch(page, casos.loteB.id, { items: [{ productoId: torta, cantidad: 3 }, { productoId: papa, cantidad: 1 }] });
    expect(sinPapa).toMatchObject({ status: 409, cuerpo: { error: expect.stringContaining("ya no está a la venta") } });
  } finally {
    await actualizarProducto(papa, { activo: true });
  }
  expect((await itemsDe(casos.loteB.id)).map((item) => `${item.cantidad} ${item.producto_nombre}`)).toEqual(["3 Torta"]);
});

test("ajusta el pedido conservando el mismo QR; una vez entregado ya no se puede modificar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  const catalogo = await productos();
  const client = db();
  await page.evaluate(async (id) => { await fetch(`/api/admin/registros/${id}/confirmar`, { method: "POST" }); }, casos.ajuste.id);
  const original = await valeVigente(casos.ajuste.id);
  expect(original).toMatchObject({ usado: false, anulada: false });
  expect(await valesDe(casos.ajuste.id)).toHaveLength(1);

  // Dos ajustes simultáneos al mismo pedido terminan igual: ni vales nuevos ni QR distinto.
  const objetivo = { items: [{ productoId: catalogo.Chuletada.id, cantidad: 3 }, { productoId: catalogo["Papa rellena"].id, cantidad: 1 }] };
  const resultados = await page.evaluate(async ([id, cuerpo]) => Promise.all([
    fetch(`/api/admin/registros/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(cuerpo) }),
    fetch(`/api/admin/registros/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(cuerpo) }),
  ]).then((respuestas) => respuestas.map((respuesta) => respuesta.status)), [casos.ajuste.id, objetivo] as const);
  expect(resultados).toEqual([200, 200]);
  expect(await valesDe(casos.ajuste.id)).toEqual([original]);
  expect((await client.from("registros").select("cantidad_total,monto_esperado").eq("id", casos.ajuste.id).single()).data).toMatchObject({ cantidad_total: 4, monto_esperado: 68 });
  expect((await itemsDe(casos.ajuste.id)).map((item) => `${item.cantidad} ${item.producto_nombre}`)).toEqual(["3 Chuletada", "1 Papa rellena"]);

  // El menú sube de precio, pero el pedido conserva el suyo en lo que ya tenía.
  await actualizarProducto(catalogo.Chuletada.id, { precio: 25 });
  await actualizarProducto(catalogo.Torta.id, { precio: 6 });
  try {
    await page.goto(`/admin/registros/${casos.ajuste.id}`);
    await expect(page.getByText("S/ 68.00", { exact: true })).toBeVisible();
    await expect(page.getByText("3 × Chuletada, 1 × Papa rellena")).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Modificar pedido" })).not.toBeVisible();
    await page.getByRole("button", { name: "Modificar pedido" }).click();
    const modal = page.getByRole("dialog", { name: "Modificar pedido" });
    await expect(modal).toBeVisible();
    const cajaModal = await modal.boundingBox();
    expect(cajaModal).not.toBeNull();
    expect(cajaModal!.x).toBeGreaterThanOrEqual(0);
    expect(cajaModal!.y).toBeGreaterThanOrEqual(0);
    expect(cajaModal!.x + cajaModal!.width).toBeLessThanOrEqual(390);
    expect(cajaModal!.y + cajaModal!.height).toBeLessThanOrEqual(844);
    await expect(page.getByText("Usa esta opción solo para corregir una compra ya confirmada.", { exact: false })).toBeVisible();
    await expect(modal.getByLabel("Cantidad de Chuletada")).toHaveText("3");
    await expect(modal.getByLabel("Cantidad de Papa rellena")).toHaveText("1");
    await expect(modal.getByLabel("Cantidad de Torta")).toHaveText("0");
    // El precio del producto que el pedido ya tenía no cambia; el del nuevo es el vigente.
    await expect(modal.locator("li").filter({ hasText: "Chuletada" })).toContainText("S/ 20.00");
    await expect(modal.locator("li").filter({ hasText: "Torta" })).toContainText("S/ 6.00");

    // Cancelar no toca nada.
    await modal.getByRole("button", { name: "Quitar Papa rellena" }).click();
    await modal.getByRole("button", { name: "Cancelar" }).click();
    await expect(page.getByRole("dialog", { name: "Modificar pedido" })).not.toBeVisible();
    expect((await client.from("registros").select("cantidad_total").eq("id", casos.ajuste.id).single()).data?.cantidad_total).toBe(4);

    // Chuletada 3→1, Papa 1→2 y una Torta que el pedido no tenía.
    await page.getByRole("button", { name: "Modificar pedido" }).click();
    await modal.getByRole("button", { name: "Quitar Chuletada" }).click();
    await modal.getByRole("button", { name: "Quitar Chuletada" }).click();
    await modal.getByRole("button", { name: "Agregar Papa rellena" }).click();
    await modal.getByRole("button", { name: "Agregar Torta" }).click();
    await modal.getByRole("button", { name: "Agregar Torta" }).click();
    await expect(modal.getByLabel("Cantidad de Chuletada")).toHaveText("1");
    await expect(modal.locator("p", { hasText: "Nuevo total" })).toContainText("S/ 48.00");
    await modal.getByRole("button", { name: "Guardar cambios" }).click();
    await expect.poll(async () => (await client.from("registros").select("cantidad_total").eq("id", casos.ajuste.id).single()).data?.cantidad_total).toBe(5);
    await expect(page.getByRole("dialog", { name: "Modificar pedido" })).not.toBeVisible();
  } finally {
    await actualizarProducto(catalogo.Chuletada.id, { precio: 20 });
    await actualizarProducto(catalogo.Torta.id, { precio: 5 });
  }

  const { data: registro } = await client.from("registros").select("cantidad_total,monto_esperado,email_enviado,email_error").eq("id", casos.ajuste.id).single();
  expect(registro).toMatchObject({ cantidad_total: 5, monto_esperado: 48, email_enviado: false, email_error: null });
  expect(await itemsDe(casos.ajuste.id)).toEqual([
    { producto_id: catalogo.Chuletada.id, producto_nombre: "Chuletada", precio_unitario: 20, cantidad: 1 },
    { producto_id: catalogo["Papa rellena"].id, producto_nombre: "Papa rellena", precio_unitario: 8, cantidad: 2 },
    { producto_id: catalogo.Torta.id, producto_nombre: "Torta", precio_unitario: 6, cantidad: 2 },
  ]);
  // El QR es el mismo y no se anuló ni se emitió otro.
  expect(await valesDe(casos.ajuste.id)).toEqual([original]);

  // Entregado el pedido, ya no se puede ajustar: 409, sin cambios.
  await client.from("entradas").update({ usado: true, usado_at: new Date().toISOString(), usado_por: "e2e" }).eq("id", original!.id);
  const itemsAntes = await itemsDe(casos.ajuste.id);
  const rechazo = await ejecutarPatch(page, casos.ajuste.id, { items: [{ productoId: catalogo.Torta.id, cantidad: 3 }] });
  expect(rechazo).toMatchObject({ status: 409, cuerpo: { error: expect.stringContaining("El pedido ya fue entregado y no se puede modificar") } });
  expect(await itemsDe(casos.ajuste.id)).toEqual(itemsAntes);
  expect((await client.from("registros").select("cantidad_total,monto_esperado").eq("id", casos.ajuste.id).single()).data).toMatchObject({ cantidad_total: 5, monto_esperado: 48 });
  await page.goto(`/admin/registros/${casos.ajuste.id}`);
  await expect(page.getByText("El pedido ya fue entregado: no se puede modificar.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Modificar pedido" })).toHaveCount(0);
});

test("ofrece el vale por WhatsApp con el pedido completo, un solo vale y el enlace del mapa", async ({ page }) => {
  await login(page);
  const datosEvento = await evento();
  const vale = (await valeVigente(casos.ajuste.id))!;
  expect(await valesDe(casos.ajuste.id)).toHaveLength(1);

  await page.goto(`/admin/registros/${casos.ajuste.id}`);
  await expect(page.getByText("Vale del pedido")).toBeVisible();
  await expect(page.getByText("Ya entregado")).toHaveCount(1);
  await expect(page.getByRole("link", { name: new RegExp(`/v/${vale.id}$`) })).toBeVisible();

  // `99999` + índice 4 del arreglo de pedidos: nueve dígitos peruanos que `wa.me`
  // debe recibir con el código de país por delante.
  const enlace = await page.getByRole("link", { name: "Enviar por WhatsApp" }).getAttribute("href");
  expect(enlace).toContain("https://wa.me/51999990004?text=");
  const mensaje = decodeURIComponent(enlace!.split("?text=")[1]);
  expect(mensaje).toContain(datosEvento.nombre);
  expect(mensaje).toContain(`Tu pedido: ${resumenEsperado({ Chuletada: 1, "Papa rellena": 2, Torta: 2 })}`);
  // Un solo QR: el enlace del vale va solo en su línea; la otra URL es la del mapa.
  const lineasUrl = mensaje.split("\n").filter((linea) => linea.includes("http"));
  const lineasVale = lineasUrl.filter((linea) => linea.includes("/v/"));
  expect(lineasVale).toHaveLength(1);
  expect(lineasVale[0]).toMatch(new RegExp(`^https?://\\S+/v/${vale.id}$`));
  if (datosEvento.mapa_url) {
    expect(lineasUrl).toEqual([lineasVale[0], datosEvento.mapa_url]);
    expect(mensaje).toContain(`Cómo llegar:\n${datosEvento.mapa_url}`);
  } else {
    expect(lineasUrl).toEqual(lineasVale);
  }
  expect(mensaje).not.toMatch(/\(\d de \d\)/);
});

test("el enlace del vale se ve antes que los comprobantes", async ({ page }) => {
  await login(page);
  await page.goto(`/admin/registros/${casos.ajuste.id}`);

  // El operador de una compra confirmada ya revisó el comprobante: lo que
  // necesita es el enlace, y debajo de la imagen quedaba fuera de pantalla.
  const bloque = page.getByText("Vale del pedido", { exact: true });
  const comprobante = page.locator("figure").first();
  const cajaBloque = await bloque.boundingBox();
  const cajaComprobante = await comprobante.boundingBox();
  expect(cajaBloque).not.toBeNull();
  expect(cajaComprobante).not.toBeNull();
  expect(cajaBloque!.y).toBeLessThan(cajaComprobante!.y);
  await expect(page.getByRole("button", { name: "Copiar enlace" })).toHaveCount(1);
});

test("no ofrece WhatsApp ni vale en un pedido sin vale emitido", async ({ page }) => {
  await login(page);
  await page.goto(`/admin/registros/${casos.rechazo.id}`);
  await expect(page.getByText("Este registro ya está rechazado.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Enviar por WhatsApp" })).toHaveCount(0);
  await expect(page.getByText("Vale del pedido")).toHaveCount(0);
});

test("el panel resume por producto lo confirmado, entregado y por validar, con su tope", async ({ page }) => {
  await login(page);
  const catalogo = await productos();
  await actualizarProducto(catalogo.Torta.id, { stock_maximo: 500 });
  try {
    await page.reload();
    const independiente = await conteoIndependiente();
    // El pedido «ajuste» ya se entregó: sus porciones cuentan como entregadas.
    expect(independiente.Chuletada.entregadas).toBeGreaterThanOrEqual(1);
    for (const nombre of NOMBRES) {
      const esperado = independiente[nombre];
      expect(await celdasProducto(page, nombre), nombre).toEqual([
        String(esperado.confirmadas), String(esperado.entregadas), String(esperado.confirmadas - esperado.entregadas), String(esperado.porValidar), nombre === "Torta" ? "500" : "Sin tope",
      ]);
    }
    await expect(page.locator("tbody tr").filter({ has: page.locator("th", { hasText: "Chuletada" }) })).toContainText("S/ 20.00");
  } finally {
    await actualizarProducto(catalogo.Torta.id, { stock_maximo: null });
  }
});

test("exporta CSV protegido, con una columna por producto y si se entregó, y neutraliza fórmulas", async ({ page }) => {
  await login(page);
  const exportacion = await page.evaluate(async () => {
    const response = await fetch("/api/admin/export");
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { status: response.status, type: response.headers.get("content-type"), disposition: response.headers.get("content-disposition"), bom: Array.from(bytes.slice(0, 3)), body: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) };
  });
  expect(exportacion.status).toBe(200);
  expect(exportacion.type).toContain("text/csv");
  expect(exportacion.disposition).toContain("pedidos-evento.csv");
  expect(exportacion.bom).toEqual([0xef, 0xbb, 0xbf]);
  const filas = leerCsv(exportacion.body.slice(1));
  const encabezado = filas[0];
  expect(encabezado).toEqual(expect.arrayContaining(["Chuletada", "Papa rellena", "Torta", "cantidad_total", "monto_esperado", "entregado", "created_at_peru"]));
  for (const columnaVieja of ["vales_vigentes", "vales_entregados", "vales_anulados", "nombres_personas", "cantidad_personas"]) expect(encabezado).not.toContain(columnaVieja);
  const columna = (nombre: string) => encabezado.indexOf(nombre);

  const filaAjuste = filas.find((fila) => fila[columna("id")] === casos.ajuste.id)!;
  expect(filaAjuste[columna("nombre_pagador")]).toBe("'=2+2");
  expect(filaAjuste[columna("Chuletada")]).toBe("1");
  expect(filaAjuste[columna("Papa rellena")]).toBe("2");
  expect(filaAjuste[columna("Torta")]).toBe("2");
  expect(filaAjuste[columna("cantidad_total")]).toBe("5");
  expect(Number(filaAjuste[columna("monto_esperado")])).toBe(48);
  expect(filaAjuste[columna("status")]).toBe("pagado");
  expect(filaAjuste[columna("entregado")]).toBe("si");
  expect(filaAjuste[columna("created_at_peru")]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

  const filaA = filas.find((fila) => fila[columna("id")] === casos.loteA.id)!;
  expect(filaA.slice(columna("Chuletada"), columna("Torta") + 1)).toEqual(["1", "1", "0"]);
  expect(filaA[columna("status")]).toBe("pagado");
  expect(filaA[columna("entregado")]).toBe("no");
  const filaRechazo = filas.find((fila) => fila[columna("id")] === casos.rechazo.id)!;
  expect(filaRechazo.slice(columna("Chuletada"), columna("Torta") + 1)).toEqual(["0", "0", "1"]);
  expect(filaRechazo[columna("status")]).toBe("rechazado");
  expect(filaRechazo[columna("entregado")]).toBe("no");
  // Otro prefijo peligroso (+) también se neutraliza.
  const filaFormula = filas.find((fila) => fila[columna("nombre_pagador")] === `'${nombreFormula}`);
  expect(filaFormula).toBeTruthy();
  expect(exportacion.body).toContain("\"'=2+2\"");
});

// Regresión: `leerItems` dejaba pasar cadenas de 36 caracteres hex/guiones
// que no son uuid; el cast a uuid falla dentro de la función SQL (22P02) y la ruta responde
// 500. Una entrada mal formada del cliente debe ser 4xx.
test("el ajuste con un identificador casi uuid responde 4xx y no 500", async ({ page }) => {
  await login(page);
  for (const productoId of ["-".repeat(36), "0".repeat(36)]) {
    const respuesta = await ejecutarPatch(page, casos.ajuste.id, { items: [{ productoId, cantidad: 1 }] });
    expect(respuesta.status, productoId).toBeLessThan(500);
    expect(respuesta.status, productoId).toBeGreaterThanOrEqual(400);
  }
});
