import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import jsQR from "jsqr";
import { PNG } from "pngjs";

import { actualizarProducto, comprar, db, evento, fijarFechaEvento, guardarProductos, insertarPedido, itemsApi, limpiar, MAILPIT, productos, valeVigente, valesDe } from "../helpers/datos";

const adminEmail = `correo-admin-${randomUUID()}@example.test`;
const adminPassword = "Correo-E2E-2026!";
const compraEmail = `vales-${randomUUID()}@example.test`;
const reintentoEmail = `reintento-${randomUUID()}@example.test`;
const acuseEmail = `acuse-${randomUUID()}@example.test`;
const compraId = randomUUID();
const falloId = randomUUID();
const sitio = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
let adminId = "";
let restaurarFecha: () => Promise<void>;
let restaurarProductos: () => Promise<void>;

type DetalleCorreo = {
  HTML: string;
  Subject: string;
  ReplyTo: Array<{ Address: string }>;
  Inline: Array<{ PartID: string; ContentID: string; ContentType: string; FileName: string }>;
  Attachments: Array<{ FileName: string }>;
};

async function login(page: Page) {
  await page.goto("/admin/login");
  await page.getByLabel("Correo").fill(adminEmail);
  await page.getByLabel("Contraseña").fill(adminPassword);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

async function idsMensajes(request: APIRequestContext, destinatario: string) {
  const respuesta = await request.get(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${destinatario}`)}`);
  const cuerpo = (await respuesta.json()) as { messages: Array<{ ID: string }> };
  return cuerpo.messages.map((mensaje) => mensaje.ID);
}

/** Espera a que haya al menos `cantidad` correos para el destinatario; devuelve el más reciente primero. */
async function esperarMensajes(request: APIRequestContext, destinatario: string, cantidad = 1) {
  await expect.poll(async () => (await idsMensajes(request, destinatario)).length).toBeGreaterThanOrEqual(cantidad);
  return idsMensajes(request, destinatario);
}

async function detalle(request: APIRequestContext, id: string) {
  return (await (await request.get(`${MAILPIT}/api/v1/message/${id}`)).json()) as DetalleCorreo;
}

/** Decodifica cada QR en línea del correo y devuelve lo que contiene. */
async function decodificarQrs(request: APIRequestContext, id: string, correo: DetalleCorreo) {
  const decodificados: string[] = [];
  for (const inline of correo.Inline) {
    const respuesta = await request.get(`${MAILPIT}/api/v1/message/${id}/part/${inline.PartID}`);
    const png = PNG.sync.read(Buffer.from(await respuesta.body()));
    // El QR va limpio: cuadrado y sin marco ni arte alrededor.
    expect([png.width, png.height]).toEqual([480, 480]);
    const resultado = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
    decodificados.push(resultado?.data ?? "");
  }
  return decodificados;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  restaurarFecha = await fijarFechaEvento();
  restaurarProductos = await guardarProductos();
  const client = db();
  const { data, error } = await client.auth.admin.createUser({ email: adminEmail, password: adminPassword, email_confirm: true, app_metadata: { role: "admin" } });
  if (error || !data.user) throw error ?? new Error("No se creó el admin de correo.");
  adminId = data.user.id;
  for (const producto of Object.values(await productos())) await actualizarProducto(producto.id, { stock_maximo: null, activo: true });
  await insertarPedido({ id: compraId, nombre: "Compra correo E2E", celular: "988888881", email: compraEmail, items: { Chuletada: 2, "Papa rellena": 1 } });
  await insertarPedido({ id: falloId, nombre: "Fallo correo E2E", celular: "988888882", email: "<>", items: { Torta: 1 } });
});

test.afterAll(async () => {
  await limpiar();
  await restaurarProductos();
  await restaurarFecha();
  if (adminId) await db().auth.admin.deleteUser(adminId);
});

test("el acuse de compra detalla el pedido y avisa que el pago está pendiente", async ({ request }) => {
  const catalogo = await productos();
  const { status, cuerpo } = await comprar(request, itemsApi({ Chuletada: 1, Torta: 2 }, catalogo), "30.00", { extra: { email: acuseEmail, nombrePagador: "Compradora <b>Acuse</b>" } });
  expect(status).toBe(201);
  const [mensaje] = await esperarMensajes(request, acuseEmail);
  const correo = await detalle(request, mensaje);
  expect(correo.Subject).toBe(`Recibimos tu compra para ${(await evento()).nombre}`);
  expect(correo.HTML).toContain("1 × Chuletada");
  expect(correo.HTML).toContain("2 × Torta");
  expect(correo.HTML).toContain("(S/ 20.00 c/u)");
  expect(correo.HTML).toContain("(S/ 5.00 c/u)");
  expect(correo.HTML).toContain("S/ 20.00");
  expect(correo.HTML).toContain("S/ 10.00");
  expect(correo.HTML).toContain("S/ 30.00");
  expect(correo.HTML).toContain("pendiente de verificación");
  const mapa = (await evento()).mapa_url;
  if (mapa) { expect(correo.HTML).toContain(`href="${mapa}"`); expect(correo.HTML).toContain("Cómo llegar"); }
  expect(correo.HTML).toContain(cuerpo.id);
  // El nombre del comprador llega escapado, nunca como HTML.
  expect(correo.HTML).toContain("&lt;b&gt;Acuse&lt;/b&gt;");
  expect(correo.HTML).not.toContain("<b>Acuse</b>");
  expect(correo.Inline).toHaveLength(0);
});

test("confirma, envía UN QR limpio con el pedido completo y la landing no consume el vale", async ({ page, request }) => {
  await login(page);
  const response = await page.evaluate(async (id) => {
    const result = await fetch(`/api/admin/registros/${id}/confirmar`, { method: "POST" });
    return { status: result.status, body: await result.json() };
  }, compraId);
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({ confirmado: true, correo: { estado: "enviado" } });

  const client = db();
  const { data: registro } = await client.from("registros").select("status,email_enviado,email_error").eq("id", compraId).single();
  expect(registro).toMatchObject({ status: "pagado", email_enviado: true, email_error: null });
  // Tres porciones, un solo vale.
  const vales = await valesDe(compraId);
  expect(vales).toHaveLength(1);
  const vale = vales[0];

  const [mensaje] = await esperarMensajes(request, compraEmail);
  const correo = await detalle(request, mensaje);
  const datosEvento = await evento();
  expect(correo.Subject).toBe(`Tu vale para ${datosEvento.nombre}`);
  expect(correo.Inline).toHaveLength(1);
  expect(correo.Inline[0].FileName).toBe("vale.png");
  expect(correo.Inline[0].ContentID).toContain(`vale-${vale.id}@illapasystems.com`);
  expect(correo.Attachments ?? []).toHaveLength(0);
  expect(correo.ReplyTo[0].Address).toBe("soporte@example.test");
  expect(correo.Inline.every((item) => item.ContentType === "image/png" && correo.HTML.includes(`cid:${item.ContentID}`))).toBe(true);
  // El correo lista el pedido completo, una línea por producto, sin etiquetas por porción.
  expect(correo.HTML).toContain("Tu pedido");
  expect(correo.HTML).toContain("2 × Chuletada");
  expect(correo.HTML).toContain("1 × Papa rellena");
  expect(correo.HTML).not.toMatch(/\(\d de \d\)/);
  expect(correo.HTML.match(/<img /g) ?? []).toHaveLength(1);
  if (datosEvento.mapa_url) expect(correo.HTML).toContain(`href="${datosEvento.mapa_url}"`);
  if (datosEvento.mapa_url) expect(correo.HTML).toContain("Cómo llegar");

  // El QR del correo es exactamente el vale del pedido.
  const decodificados = await decodificarQrs(request, mensaje, correo);
  expect(decodificados).toEqual([`${sitio}/v/${vale.id}`]);

  // La landing muestra el pedido con el QR limpio y no canjea el vale.
  await page.goto(`/v/${vale.id}`);
  await expect(page.getByRole("heading", { name: "Tu pedido" })).toBeVisible();
  await expect(page.getByText("2 × Chuletada")).toBeVisible();
  await expect(page.getByText("1 × Papa rellena")).toBeVisible();
  await expect(page.getByText(datosEvento.nombre)).toBeVisible();
  await expect(page.getByText(/Muestra este QR al recoger/)).toBeVisible();
  await expect(page.getByText("Pedido ya entregado")).toHaveCount(0);
  if (datosEvento.mapa_url) await expect(page.getByRole("link", { name: "Cómo llegar" })).toHaveAttribute("href", datosEvento.mapa_url);
  const origen = await page.getByRole("img", { name: "Vale QR del pedido" }).getAttribute("src");
  const png = PNG.sync.read(Buffer.from(origen!.split(",")[1], "base64"));
  expect(jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data).toBe(`${sitio}/v/${vale.id}`);
  const { data: despues } = await client.from("entradas").select("usado,usado_at").eq("id", vale.id).single();
  expect(despues).toMatchObject({ usado: false, usado_at: null });
});

test("la landing distingue un pedido entregado, un vale anulado y uno inexistente", async ({ page }) => {
  const vale = (await valeVigente(compraId))!;
  const client = db();
  await client.from("entradas").update({ usado: true, usado_at: new Date().toISOString(), usado_por: "e2e" }).eq("id", vale.id);
  await page.goto(`/v/${vale.id}`);
  await expect(page.getByText("Pedido ya entregado")).toBeVisible();
  await expect(page.getByText("2 × Chuletada")).toBeVisible();
  // Abrir la landing otra vez tampoco cambia nada.
  await page.reload();
  expect((await client.from("entradas").select("usado").eq("id", vale.id).single()).data?.usado).toBe(true);
  // Se devuelve a «sin entregar» para que los pasos siguientes puedan ajustar el pedido.
  await client.from("entradas").update({ usado: false, usado_at: null, usado_por: null }).eq("id", vale.id);

  await client.from("entradas").update({ anulada: true, anulada_at: new Date().toISOString() }).eq("id", vale.id);
  await page.goto(`/v/${vale.id}`);
  await expect(page.getByText("Vale anulado")).toBeVisible();
  await client.from("entradas").update({ anulada: false, anulada_at: null }).eq("id", vale.id);

  await page.goto(`/v/${randomUUID()}`);
  await expect(page.getByRole("heading", { name: "Vale no encontrado" })).toBeVisible();
  await page.goto("/v/no-es-un-uuid");
  await expect(page.getByRole("heading", { name: "Vale no encontrado" })).toBeVisible();
});

test("un fallo conserva el pago y dos cron concurrentes reintentan sin duplicar", async ({ page, request }) => {
  await login(page);
  const confirmacion = await page.evaluate(async (id) => {
    const response = await fetch(`/api/admin/registros/${id}/confirmar`, { method: "POST" });
    return response.json();
  }, falloId);
  expect(confirmacion).toMatchObject({ confirmado: true, correo: { estado: "fallido" } });
  const client = db();
  const { data: fallido } = await client.from("registros").select("status,email_enviado,email_error").eq("id", falloId).single();
  expect(fallido?.status).toBe("pagado");
  expect(fallido?.email_enviado).toBe(false);
  expect(fallido?.email_error).toBeTruthy();
  expect(await valesDe(falloId)).toHaveLength(1);
  await client.from("registros").update({ email: reintentoEmail }).eq("id", falloId);

  expect((await request.get("/api/cron/correos-pendientes")).status()).toBe(401);
  const hoy = new Date().toISOString();
  await client.from("email_envios").insert(Array.from({ length: 100 }, () => ({ registro_id: falloId, exito: true, error: "historial-e2e", created_at: hoy })));
  const respuestas = await Promise.all([
    request.get("/api/cron/correos-pendientes", { headers: { authorization: "Bearer cron-e2e" } }),
    request.get("/api/cron/correos-pendientes", { headers: { authorization: "Bearer cron-e2e" } }),
  ]);
  expect(respuestas.every((response) => response.status() === 200)).toBe(true);
  const resultadosCron = await Promise.all(respuestas.map((response) => response.json() as Promise<{ procesados: number; enviados: number; fallidos: number; pendientesRestantes: boolean }>));
  expect(resultadosCron.reduce((total, resultado) => total + resultado.enviados, 0)).toBeGreaterThanOrEqual(2);
  expect(resultadosCron.every((resultado) => typeof resultado.pendientesRestantes === "boolean")).toBe(true);
  await client.from("email_envios").delete().eq("error", "historial-e2e");

  const { data: enviado } = await client.from("registros").select("email_enviado,email_error").eq("id", falloId).single();
  expect(enviado).toMatchObject({ email_enviado: true, email_error: null });
  // Acuse y vales, una vez cada uno, aunque corrieron dos cron a la vez.
  const mensajes = await esperarMensajes(request, reintentoEmail, 2);
  expect(mensajes).toHaveLength(2);
  const { data: auditoria } = await client.from("email_envios").select("tipo,exito").eq("registro_id", falloId).eq("exito", true);
  expect(auditoria?.filter((item) => item.tipo === "registro_recibido")).toHaveLength(1);
  expect(auditoria?.filter((item) => item.tipo === "entradas")).toHaveLength(1);
  const conVales = (await Promise.all(mensajes.map((id) => detalle(request, id)))).find((correo) => correo.Inline.length > 0)!;
  expect(conVales.Inline).toHaveLength(1);
  expect(conVales.HTML).toContain("1 × Torta");
});

test("reenvío admin funciona y autoservicio no enumera compradores", async ({ page, request }) => {
  await login(page);
  const antes = (await idsMensajes(request, compraEmail)).length;
  const adminResponse = await page.evaluate(async (id) => (await fetch(`/api/admin/registros/${id}/reenviar`, { method: "POST" })).status, compraId);
  expect(adminResponse).toBe(200);
  await esperarMensajes(request, compraEmail, antes + 1);
  const existente = await request.post("/api/reenviar", { headers: { "x-forwarded-for": `e2e-${randomUUID()}` }, data: { email: compraEmail } });
  const inexistente = await request.post("/api/reenviar", { headers: { "x-forwarded-for": `e2e-${randomUUID()}` }, data: { email: `nadie-${randomUUID()}@example.test` } });
  expect(existente.status()).toBe(200);
  expect(inexistente.status()).toBe(200);
  expect(await existente.json()).toEqual(await inexistente.json());
  // El reenvío propio sí llegó; el ajeno no mandó nada.
  await esperarMensajes(request, compraEmail, antes + 2);
  expect(await idsMensajes(request, `nadie-${randomUUID()}@example.test`)).toHaveLength(0);
});

test("tras ajustar el pedido el QR es el mismo y el reenvío lista el pedido nuevo", async ({ page, request }) => {
  await login(page);
  const catalogo = await productos();
  const antes = await valesDe(compraId);
  expect(antes).toHaveLength(1);
  const respuesta = await page.evaluate(async ([id, items]) => {
    const resultado = await fetch(`/api/admin/registros/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ items }) });
    return resultado.status;
  }, [compraId, [{ productoId: catalogo.Chuletada.id, cantidad: 1 }, { productoId: catalogo["Papa rellena"].id, cantidad: 1 }, { productoId: catalogo.Torta.id, cantidad: 2 }]] as const);
  expect(respuesta).toBe(200);
  // Conserva el mismo uuid: no se anula ni se emite otro.
  expect(await valesDe(compraId)).toEqual(antes);
  // El ajuste invalida el correo ya enviado: queda pendiente de reenvío.
  expect((await db().from("registros").select("email_enviado").eq("id", compraId).single()).data?.email_enviado).toBe(false);

  // La landing del QR que ya tenía el comprador muestra el pedido nuevo.
  await page.goto(`/v/${antes[0].id}`);
  await expect(page.getByText("1 × Chuletada")).toBeVisible();
  await expect(page.getByText("2 × Torta")).toBeVisible();
  await expect(page.getByText("2 × Chuletada")).toHaveCount(0);

  const previos = (await idsMensajes(request, compraEmail)).length;
  expect((await page.evaluate(async (id) => (await fetch(`/api/admin/registros/${id}/reenviar`, { method: "POST" })).status, compraId))).toBe(200);
  const mensajes = await esperarMensajes(request, compraEmail, previos + 1);
  const correo = await detalle(request, mensajes[0]);
  expect(correo.Inline).toHaveLength(1);
  expect(await decodificarQrs(request, mensajes[0], correo)).toEqual([`${sitio}/v/${antes[0].id}`]);
  expect(correo.HTML).toContain("1 × Chuletada");
  expect(correo.HTML).toContain("1 × Papa rellena");
  expect(correo.HTML).toContain("2 × Torta");
  expect(correo.HTML).not.toContain("2 × Chuletada");
});

test("la página de reenvío habla de «vale» en singular", async ({ page }) => {
  await page.goto("/reenviar");
  await expect(page.getByRole("heading", { name: "Reenviar mi vale" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reenviar vale" })).toBeVisible();
});
