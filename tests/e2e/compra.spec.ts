import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

import {
  actualizarProducto, borrarRegistros, clienteAnon, comprar, comprometidas, compraMultipart, db, evento, fijarFechaEvento,
  formularioConPagos, fotoTablas, guardarProductos, insertarPedido, ipUnica, itemsApi, itemsDe, limpiar, PNG_MINIMO, productos, rastrear, valesDe, valeVigente,
} from "../helpers/datos";

const SOPORTE = "soporte@example.test";

function dimensionesJpeg(bytes: Uint8Array) {
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1];
    const length = (bytes[offset + 2] << 8) + bytes[offset + 3];
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return {
        height: (bytes[offset + 5] << 8) + bytes[offset + 6],
        width: (bytes[offset + 7] << 8) + bytes[offset + 8],
      };
    }
    offset += 2 + length;
  }
  throw new Error("El comprobante almacenado no contiene dimensiones JPEG.");
}

async function llenarDatos(page: Page, nombre: string, correo = `${randomUUID()}@example.test`) {
  await page.getByLabel("Nombre del comprador").fill(nombre);
  await page.getByLabel("Celular").fill("999999999");
  await page.getByLabel("Correo").fill(correo);
}

async function stock(productoId: string) {
  const { data, error } = await db().from("productos").select("stock_maximo").eq("id", productoId).single();
  if (error) throw error;
  return data.stock_maximo as number;
}

test.describe.configure({ mode: "serial" });

let restaurarFecha: () => Promise<void>;
let restaurarProductos: () => Promise<void>;

test.beforeAll(async () => {
  restaurarFecha = await fijarFechaEvento();
  restaurarProductos = await guardarProductos();
  // Sin topes de partida: cada caso que necesita uno lo fija y lo restaura.
  for (const producto of Object.values(await productos())) await actualizarProducto(producto.id, { stock_maximo: null, activo: true });
});

test.afterAll(async () => {
  await restaurarProductos();
  await restaurarFecha();
  await limpiar();
});

test("compra los tres productos, congela cantidades y precios y emite un solo vale al confirmar", async ({ page }) => {
  const catalogo = await productos();
  const datosEvento = await evento();
  await page.setExtraHTTPHeaders({ "x-forwarded-for": ipUnica() });
  await page.goto("/");
  await expect(page.locator("h1")).toHaveText(datosEvento.nombre);
  await expect(page.getByRole("link", { name: "¿No llegó tu correo? Reenviar vale" })).toHaveAttribute("href", "/reenviar");
  if (datosEvento.mapa_url) {
    const mapa = page.getByRole("link", { name: "Cómo llegar" });
    await expect(mapa).toHaveAttribute("href", datosEvento.mapa_url);
    await expect(mapa).toHaveAttribute("target", "_blank");
    await expect(mapa).toHaveAttribute("rel", /noopener/);
  }
  await expect(page.locator("li").filter({ hasText: "Chuletada" })).toContainText("S/ 20.00");
  await expect(page.locator("li").filter({ hasText: "Papa rellena" })).toContainText("S/ 8.00");
  await expect(page.locator("li").filter({ hasText: "Torta" })).toContainText("S/ 5.00");
  await llenarDatos(page, "Comprador de prueba");
  await page.getByRole("button", { name: "Agregar Chuletada" }).click();
  await page.getByRole("button", { name: "Agregar Chuletada" }).click();
  await page.getByRole("button", { name: "Agregar Papa rellena" }).click();
  await page.getByRole("button", { name: "Agregar Torta" }).click();
  await expect(page.getByLabel("Cantidad de Chuletada")).toHaveText("2");
  await expect(page.getByText("Total S/ 53.00")).toBeVisible();
  await page.getByRole("button", { name: "Siguiente" }).click();
  await expect(page.getByText("Paso 2 de 2 — Pago")).toBeVisible();
  await expect(page.getByText("2 × Chuletada")).toBeVisible();
  await expect(page.getByText("1 × Papa rellena")).toBeVisible();
  await expect(page.getByText("1 × Torta")).toBeVisible();
  await expect(page.getByRole("img", { name: /QR de Yape/i })).toBeVisible();
  await expect(page.getByLabel(/Código de operación/i)).toHaveCount(0);
  await expect(page.getByLabel("Monto pagado")).toHaveValue("53.00");
  await expect(page.getByRole("button", { name: "Registrar compra" })).toBeDisabled();

  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 2400;
    canvas.height = 1200;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas no disponible");
    context.fillStyle = "#7c3aed";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  });
  await page.getByLabel("Comprobante(s)").setInputFiles({
    name: "comprobante-grande.png",
    mimeType: "image/png",
    buffer: Buffer.from(dataUrl.split(",")[1], "base64"),
  });

  const [response] = await Promise.all([
    page.waitForResponse("**/api/registros"),
    page.getByRole("button", { name: "Registrar compra" }).click(),
  ]);
  const body = (await response.json()) as { id: string };
  expect(response.status()).toBe(201);
  rastrear(body.id);
  await expect(page.getByRole("heading", { name: "Gracias por tu compra" })).toBeVisible();
  await expect(page.getByText(/vale QR para recoger todo el pedido/)).toBeVisible();

  const client = db();
  const { data: registro, error: registroError } = await client
    .from("registros")
    .select("status, cantidad_total, monto_esperado, email_registro_enviado, email_registro_error")
    .eq("id", body.id)
    .single();
  expect(registroError).toBeNull();
  expect(registro).toMatchObject({
    status: "pendiente",
    cantidad_total: 4,
    email_registro_enviado: true,
    email_registro_error: null,
  });
  expect(Number(registro!.monto_esperado)).toBe(53);

  // El pedido queda como líneas congeladas: nombre, precio y cantidad.
  expect(await itemsDe(body.id)).toEqual(
    [
      { producto_id: catalogo.Chuletada.id, producto_nombre: "Chuletada", precio_unitario: 20, cantidad: 2 },
      { producto_id: catalogo["Papa rellena"].id, producto_nombre: "Papa rellena", precio_unitario: 8, cantidad: 1 },
      { producto_id: catalogo.Torta.id, producto_nombre: "Torta", precio_unitario: 5, cantidad: 1 },
    ].sort((a, b) => a.producto_nombre.localeCompare(b.producto_nombre, "es")),
  );
  // Un pedido pendiente todavía no tiene vales.
  expect(await valesDe(body.id)).toHaveLength(0);

  const { data: envio } = await client
    .from("email_envios")
    .select("tipo,exito")
    .eq("registro_id", body.id)
    .eq("tipo", "registro_recibido")
    .single();
  expect(envio).toMatchObject({ tipo: "registro_recibido", exito: true });

  const { data: comprobante } = await client
    .from("comprobantes")
    .select("storage_path,codigo_operacion,monto")
    .eq("registro_id", body.id)
    .single();
  expect(comprobante).toMatchObject({ codigo_operacion: null, monto: 53 });
  const { data: archivo, error: descargaError } = await client.storage
    .from("comprobantes")
    .download(comprobante!.storage_path);
  expect(descargaError).toBeNull();
  expect(dimensionesJpeg(new Uint8Array(await archivo!.arrayBuffer()))).toEqual({ width: 1600, height: 800 });

  // Al confirmar, el pedido entero tiene UN solo vale, aunque sean cuatro porciones.
  const confirmados = await client.rpc("confirmar_registros", { p_ids: [body.id], p_admin_id: null });
  expect(confirmados.error).toBeNull();
  expect(confirmados.data).toEqual([body.id]);
  const vales = await valesDe(body.id);
  expect(vales).toHaveLength(1);
  expect(vales[0]).toMatchObject({ usado: false, anulada: false });
  // Confirmar otra vez, o a la vez, no duplica el vale ni lo cambia.
  const repetidas = await Promise.all([
    client.rpc("confirmar_registros", { p_ids: [body.id], p_admin_id: null }),
    client.rpc("confirmar_registros", { p_ids: [body.id], p_admin_id: null }),
  ]);
  expect(repetidas.every((resultado) => resultado.error === null && (resultado.data ?? []).length === 0)).toBe(true);
  expect(await valesDe(body.id)).toEqual(vales);
  expect((await valeVigente(body.id))?.id).toBe(vales[0].id);
});

test("no avanza con cero porciones y respeta el máximo de 20", async ({ page }) => {
  await page.goto("/");
  await llenarDatos(page, "Sin porciones");
  await expect(page.getByText("Total S/ 0.00")).toBeVisible();
  await expect(page.getByRole("button", { name: "Quitar Chuletada" })).toBeDisabled();
  await page.getByRole("button", { name: "Siguiente" }).click();
  await expect(page.locator('p[role="alert"]')).toContainText("Elige al menos una porción");
  await expect(page.getByText("Paso 1 de 2 — Tu pedido")).toBeVisible();

  // Agregar y quitar vuelve a cero: sigue sin dejar pasar.
  await page.getByRole("button", { name: "Agregar Torta" }).click();
  await expect(page.locator('p[role="alert"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Quitar Torta" }).click();
  await page.getByRole("button", { name: "Siguiente" }).click();
  await expect(page.locator('p[role="alert"]')).toContainText("Elige al menos una porción");
  await expect(page.getByText("Paso 1 de 2 — Tu pedido")).toBeVisible();

  for (let vez = 0; vez < 20; vez += 1) await page.getByRole("button", { name: "Agregar Torta" }).click();
  await expect(page.getByLabel("Cantidad de Torta")).toHaveText("20");
  await expect(page.getByText("Total S/ 100.00")).toBeVisible();
  for (const nombre of ["Chuletada", "Papa rellena", "Torta"]) {
    await expect(page.getByRole("button", { name: `Agregar ${nombre}` })).toBeDisabled();
  }
  await page.getByRole("button", { name: "Quitar Torta" }).click();
  await expect(page.getByRole("button", { name: "Agregar Chuletada" })).toBeEnabled();
});

test("rechaza archivos que no son imágenes, de más de 5 MB o ausentes antes de Storage", async ({ request }) => {
  const catalogo = await productos();
  const items = itemsApi({ Torta: 1 }, catalogo);
  const antes = await fotoTablas();
  const noImagen = await request.post("/api/registros", {
    headers: { "x-forwarded-for": ipUnica() },
    multipart: { ...compraMultipart(items, 5), comprobantes: { name: "no-es-imagen.txt", mimeType: "text/plain", buffer: Buffer.from("texto") } },
  });
  expect(noImagen.status()).toBe(400);
  await expect(noImagen.json()).resolves.toMatchObject({ error: expect.stringContaining("imagen") });

  const grande = await request.post("/api/registros", {
    headers: { "x-forwarded-for": ipUnica() },
    multipart: { ...compraMultipart(items, 5), comprobantes: { name: "enorme.png", mimeType: "image/png", buffer: Buffer.alloc(5 * 1024 * 1024 + 1) } },
  });
  expect(grande.status()).toBe(400);

  const sinComprobante = await request.post("/api/registros", {
    headers: { "x-forwarded-for": ipUnica() },
    multipart: { nombrePagador: "Sin comprobante", celular: "999999999", email: `${randomUUID()}@example.test`, items: JSON.stringify(items), montosComprobantes: "5.00" },
  });
  expect(sinComprobante.status()).toBe(400);
  await expect(sinComprobante.json()).resolves.toMatchObject({ error: expect.stringContaining("comprobante") });
  expect(await fotoTablas()).toEqual(antes);
});

test("restaura el borrador con su pedido, sin conservar imágenes", async ({ page }) => {
  await page.goto("/");
  await llenarDatos(page, "Compra en borrador", "borrador@example.test");
  await page.getByRole("button", { name: "Agregar Torta" }).click();
  await page.getByRole("button", { name: "Agregar Torta" }).click();
  await page.getByRole("button", { name: "Agregar Chuletada" }).click();
  await page.getByRole("button", { name: "Siguiente" }).click();
  await page.reload();
  await expect(page.getByText("Paso 2 de 2 — Pago")).toBeVisible();
  await expect(page.getByText(/vuelve a seleccionar cada comprobante/i)).toBeVisible();
  await expect(page.getByText("2 × Torta")).toBeVisible();
  await expect(page.getByText("1 × Chuletada")).toBeVisible();
  await expect(page.getByLabel("Monto pagado")).toHaveValue("30.00");
  await expect(page.getByRole("button", { name: "Cancelar" })).toHaveCount(0);
  await page.getByRole("button", { name: "Editar pedido" }).click();
  await expect(page.getByLabel("Cantidad de Torta")).toHaveText("2");
  await expect(page.getByLabel("Cantidad de Chuletada")).toHaveText("1");
  await expect(page.getByLabel("Cantidad de Papa rellena")).toHaveText("0");
});

test("un borrador con productos que ya no existen o más porciones de las que quedan se recorta", async ({ page, context }) => {
  const catalogo = await productos();
  await actualizarProducto(catalogo.Torta.id, { stock_maximo: (await comprometidas(catalogo.Torta.id)) + 1 });
  try {
    const borrador = {
      paso: 2,
      datos: { nombre: "Borrador viejo", celular: "999999999", email: "viejo@example.test", cantidades: { [catalogo.Torta.id]: 5, [randomUUID()]: 3, [catalogo.Chuletada.id]: -4 } },
      pagos: [{ monto: "0.00" }],
    };
    await page.addInitScript((valor) => localStorage.setItem("compra:borrador:v2", JSON.stringify(valor)), borrador);
    await page.goto("/");
    await expect(page.getByText("Paso 2 de 2 — Pago")).toBeVisible();
    await expect(page.getByText("1 × Torta")).toBeVisible();
    await expect(page.getByText(/× Chuletada/)).toHaveCount(0);
    await expect(page.getByLabel("Monto pagado")).toHaveValue("5.00");
  } finally {
    await actualizarProducto(catalogo.Torta.id, { stock_maximo: null });
  }

  // Un borrador cuyos productos ya no existen vuelve al paso 1.
  const otra = await context.newPage();
  await otra.addInitScript((valor) => localStorage.setItem("compra:borrador:v2", JSON.stringify(valor)), {
    paso: 2, datos: { nombre: "Fantasma", celular: "999999999", email: "f@example.test", cantidades: { [randomUUID()]: 3 } }, pagos: [{ monto: "0.00" }],
  });
  await otra.goto("/");
  await expect(otra.getByText("Paso 1 de 2 — Tu pedido")).toBeVisible();
  await otra.close();
});

test("el monto es automático con un pago y editable al dividirlo", async ({ page }) => {
  await page.goto("/");
  await llenarDatos(page, "Compra dividida", "dividida@example.test");
  await page.getByRole("button", { name: "Agregar Chuletada" }).click();
  await page.getByRole("button", { name: "Agregar Torta" }).click();
  await page.getByRole("button", { name: "Siguiente" }).click();
  const monto = page.getByLabel("Monto pagado", { exact: true });
  await expect(monto).toHaveValue("25.00");
  await expect(monto).toHaveAttribute("readonly", "");
  const dividir = page.getByRole("button", { name: "¿Necesitas dividir el pago?" });
  await expect(dividir).toHaveClass(/text-neutral-600/);
  await dividir.click();
  await expect(monto).not.toHaveAttribute("readonly", "");
  await expect(page.getByLabel("Monto pagado 2")).not.toHaveAttribute("readonly", "");
  await monto.fill("10.00");
  await page.getByLabel("Monto pagado 2").fill("10.00");
  await expect(page.getByText("Falta declarar S/ 5.00.")).toBeVisible();
  await page.getByLabel("Monto pagado 2").fill("20.00");
  await expect(page.getByText("El monto excede el total por S/ 5.00.")).toBeVisible();
  await page.getByLabel("Monto pagado 2").fill("15.00");
  await page.getByLabel("Comprobante(s)").setInputFiles({ name: "primer-pago.png", mimeType: "image/png", buffer: PNG_MINIMO });
  await expect(page.getByRole("button", { name: "Registrar compra" })).toBeDisabled();
  await page.getByLabel("Comprobante 2").setInputFiles({ name: "segundo-pago.png", mimeType: "image/png", buffer: PNG_MINIMO });
  await expect(page.getByRole("button", { name: "Registrar compra" })).toBeEnabled();
});

test("si el total cambia después de adjuntar, el comprobante se retira y se avisa", async ({ page }) => {
  await page.goto("/");
  await llenarDatos(page, "Cambio de total");
  await page.getByRole("button", { name: "Agregar Chuletada" }).click();
  await page.getByRole("button", { name: "Siguiente" }).click();
  await page.getByLabel("Comprobante(s)").setInputFiles({ name: "pago.png", mimeType: "image/png", buffer: PNG_MINIMO });
  await expect(page.getByRole("img", { name: "Vista previa del comprobante" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Registrar compra" })).toBeEnabled();

  await page.getByRole("button", { name: "Editar pedido" }).click();
  await page.getByRole("button", { name: "Agregar Torta" }).click();
  await page.getByRole("button", { name: "Siguiente" }).click();
  await expect(page.getByText("El total cambió a S/ 25.00. Adjunta el comprobante por ese monto.")).toBeVisible();
  await expect(page.getByLabel("Monto pagado")).toHaveValue("25.00");
  await expect(page.getByRole("img", { name: "Vista previa del comprobante" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Registrar compra" })).toBeDisabled();

  // Al adjuntar de nuevo el aviso desaparece y se puede registrar.
  await page.getByLabel("Comprobante(s)").setInputFiles({ name: "pago-nuevo.png", mimeType: "image/png", buffer: PNG_MINIMO });
  await expect(page.getByText(/El total cambió/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Registrar compra" })).toBeEnabled();
});

test("tolera una respuesta que no es JSON (413 de Vercel) sin perder el pedido", async ({ page }) => {
  await page.route("**/api/registros", (ruta) => ruta.fulfill({ status: 413, contentType: "text/plain", body: "Request Entity Too Large" }));
  await page.goto("/");
  await llenarDatos(page, "Respuesta rara");
  await page.getByRole("button", { name: "Agregar Torta" }).click();
  await page.getByRole("button", { name: "Siguiente" }).click();
  await page.getByLabel("Comprobante(s)").setInputFiles({ name: "pago.png", mimeType: "image/png", buffer: PNG_MINIMO });
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(page.locator('p[role="alert"]')).toContainText("No pudimos registrar tu compra.");
  await expect(page.getByText("Paso 2 de 2 — Pago")).toBeVisible();
  await expect(page.getByRole("button", { name: "Registrar compra" })).toBeEnabled();
});

test("el servidor rechaza una suma distinta al total, también con dos comprobantes", async ({ request }) => {
  const catalogo = await productos();
  const items = itemsApi({ Chuletada: 1 }, catalogo);
  const antes = await fotoTablas();
  const corto = await comprar(request, items, "19.99");
  expect(corto.status).toBe(400);
  expect(corto.cuerpo.error).toContain("coincidir exactamente");
  const largo = await comprar(request, items, "20.01");
  expect(largo.status).toBe(400);
  const dividido = await request.post("/api/registros", { headers: { "x-forwarded-for": ipUnica() }, multipart: formularioConPagos(items, ["10.00", "9.00"]) });
  expect(dividido.status()).toBe(400);
  expect(await fotoTablas()).toEqual(antes);
});

test("acepta un pago dividido en dos comprobantes cuya suma es el total", async ({ request }) => {
  const catalogo = await productos();
  const respuesta = await request.post("/api/registros", { headers: { "x-forwarded-for": ipUnica() }, multipart: formularioConPagos(itemsApi({ Chuletada: 1, Torta: 1 }, catalogo), ["10.00", "15.00"]) });
  expect(respuesta.status()).toBe(201);
  const { id } = (await respuesta.json()) as { id: string };
  rastrear(id);
  const { data } = await db().from("comprobantes").select("monto").eq("registro_id", id);
  expect((data ?? []).map((fila) => Number(fila.monto)).sort((a, b) => a - b)).toEqual([10, 15]);
});

test("acepta formularios antiguos pero ignora su código de operación", async ({ request }) => {
  const catalogo = await productos();
  const { status, cuerpo } = await comprar(request, itemsApi({ Torta: 1 }, catalogo), "5", { extra: { codigosOperacion: "87654321" } });
  expect(status).toBe(201);
  const { data } = await db().from("comprobantes").select("codigo_operacion").eq("registro_id", cuerpo.id!).single();
  expect(data?.codigo_operacion).toBeNull();
});

test("un formulario antiguo con cantidad de personas y sin productos no registra nada", async ({ request }) => {
  const antes = await fotoTablas();
  const respuesta = await request.post("/api/registros", {
    headers: { "x-forwarded-for": ipUnica() },
    multipart: {
      nombrePagador: "Formulario viejo", celular: "999999999", email: `${randomUUID()}@example.test`,
      cantidadPersonas: "1", montosComprobantes: "15.00",
      comprobantes: { name: "c.png", mimeType: "image/png", buffer: PNG_MINIMO },
    },
  });
  expect(respuesta.status()).toBe(400);
  await expect(respuesta.json()).resolves.toMatchObject({ error: expect.stringContaining("porciones") });
  expect(await fotoTablas()).toEqual(antes);
});

test("el servidor valida los datos del comprador", async ({ request }) => {
  const catalogo = await productos();
  const items = itemsApi({ Torta: 1 }, catalogo);
  const antes = await fotoTablas();
  const variantes: Array<Record<string, string>> = [{ nombrePagador: "" }, { celular: "" }, { email: "sin-arroba" }, { nombrePagador: "x".repeat(121) }, { email: `${"a".repeat(250)}@example.test` }];
  for (const extra of variantes) {
    const respuesta = await comprar(request, items, 5, { extra });
    expect(respuesta.status, JSON.stringify(extra).slice(0, 40)).toBe(400);
  }
  expect(await fotoTablas()).toEqual(antes);
});

test("el servidor rechaza pedidos manipulados: precio, total, productos y cantidades inválidos", async ({ request }) => {
  const catalogo = await productos();
  const antes = await fotoTablas();
  const chuletada = catalogo.Chuletada.id;
  const torta = catalogo.Torta.id;
  const papa = catalogo["Papa rellena"].id;

  // Cada caso: el pedido que envía el cliente, lo que declara pagar y los estados aceptables.
  const invalidos: Array<{ caso: string; items: unknown; monto: string; status: number[] }> = [
    { caso: "cantidad cero", items: [{ productoId: chuletada, cantidad: 0 }], monto: "20.00", status: [400] },
    { caso: "todo en cero", items: [{ productoId: chuletada, cantidad: 0 }, { productoId: torta, cantidad: 0 }], monto: "5.00", status: [400] },
    { caso: "cantidad negativa", items: [{ productoId: chuletada, cantidad: -1 }], monto: "20.00", status: [400] },
    { caso: "cantidad negativa que compensa otra", items: [{ productoId: chuletada, cantidad: 3 }, { productoId: torta, cantidad: -1 }], monto: "55.00", status: [400] },
    { caso: "cantidad decimal", items: [{ productoId: chuletada, cantidad: 1.5 }], monto: "30.00", status: [400] },
    { caso: "cantidad en texto", items: [{ productoId: chuletada, cantidad: "2" }], monto: "40.00", status: [400] },
    { caso: "cantidad nula", items: [{ productoId: chuletada, cantidad: null }], monto: "20.00", status: [400] },
    { caso: "21 de un producto", items: [{ productoId: torta, cantidad: 21 }], monto: "105.00", status: [400] },
    { caso: "21 repartidas entre productos", items: [{ productoId: torta, cantidad: 11 }, { productoId: papa, cantidad: 10 }], monto: "135.00", status: [400] },
    { caso: "producto repetido", items: [{ productoId: torta, cantidad: 1 }, { productoId: torta, cantidad: 1 }], monto: "10.00", status: [400] },
    { caso: "identificador mal formado", items: [{ productoId: "no-es-un-uuid", cantidad: 1 }], monto: "5.00", status: [400] },
    { caso: "identificador ausente", items: [{ cantidad: 1 }], monto: "5.00", status: [400] },
    { caso: "elementos que no son objetos", items: [null, 3, "x"], monto: "5.00", status: [400] },
    { caso: "lista vacía", items: [], monto: "5.00", status: [400] },
    { caso: "items no es una lista", items: { productoId: torta, cantidad: 1 }, monto: "5.00", status: [400] },
    { caso: "items no es JSON", items: "esto no es json", monto: "5.00", status: [400] },
    { caso: "producto inexistente", items: [{ productoId: randomUUID(), cantidad: 1 }], monto: "5.00", status: [409] },
    { caso: "existente mezclado con inexistente", items: [{ productoId: torta, cantidad: 1 }, { productoId: randomUUID(), cantidad: 1 }], monto: "10.00", status: [409] },
    { caso: "total manipulado a la baja", items: [{ productoId: chuletada, cantidad: 2 }], monto: "1.00", status: [400] },
    { caso: "total manipulado al alza", items: [{ productoId: torta, cantidad: 1 }], monto: "500.00", status: [400] },
  ];
  for (const { caso, items, monto, status } of invalidos) {
    const respuesta = await comprar(request, items, monto);
    expect(status, `${caso}: respondió ${respuesta.status} ${respuesta.cuerpo.error ?? ""}`).toContain(respuesta.status);
    expect(respuesta.cuerpo.id, caso).toBeUndefined();
  }
  expect(await fotoTablas()).toEqual(antes);

  // Sin el campo `items` tampoco se registra nada.
  const sinItems = await request.post("/api/registros", {
    headers: { "x-forwarded-for": ipUnica() },
    multipart: { ...compraMultipart([], "5.00"), items: "" },
  });
  expect(sinItems.status()).toBe(400);
  expect(await fotoTablas()).toEqual(antes);
});

test("los rechazos 409 de la compra indican a quién escribir si ya yapeó", async ({ request }) => {
  const inexistente = await comprar(request, [{ productoId: randomUUID(), cantidad: 1 }], "5.00");
  expect(inexistente.status).toBe(409);
  expect(inexistente.cuerpo.error).toContain(`Si ya yapeaste, escríbenos a ${SOPORTE}`);

  const catalogo = await productos();
  await actualizarProducto(catalogo.Torta.id, { stock_maximo: await comprometidas(catalogo.Torta.id) });
  try {
    const agotado = await comprar(request, itemsApi({ Torta: 1 }, catalogo), "5.00");
    expect(agotado.status).toBe(409);
    expect(agotado.cuerpo.error).toContain("No quedan suficientes porciones de Torta");
    expect(agotado.cuerpo.error).toContain(`Si ya yapeaste, escríbenos a ${SOPORTE}`);
  } finally {
    await actualizarProducto(catalogo.Torta.id, { stock_maximo: null });
  }
});

test("el servidor ignora un precio enviado por el cliente y usa el de la base", async ({ request }) => {
  const catalogo = await productos();
  const manipulado = [{ productoId: catalogo.Chuletada.id, cantidad: 1, precio: 1, precio_unitario: 1, nombre: "Gratis", total: 1 }];
  const barato = await comprar(request, manipulado, "1.00");
  expect(barato.status).toBe(400);
  const honesto = await comprar(request, manipulado, "20.00");
  expect(honesto.status).toBe(201);
  expect(await itemsDe(honesto.cuerpo.id!)).toEqual([{ producto_id: catalogo.Chuletada.id, producto_nombre: "Chuletada", precio_unitario: 20, cantidad: 1 }]);
});

test("un pedido de exactamente 20 porciones se acepta y se guarda completo", async ({ request }) => {
  const catalogo = await productos();
  const { status, cuerpo } = await comprar(request, itemsApi({ Chuletada: 10, "Papa rellena": 5, Torta: 5 }, catalogo), "265.00");
  expect(status).toBe(201);
  const { data } = await db().from("registros").select("cantidad_total,monto_esperado").eq("id", cuerpo.id!).single();
  expect(data).toMatchObject({ cantidad_total: 20 });
  expect(Number(data!.monto_esperado)).toBe(265);
  expect((await itemsDe(cuerpo.id!)).map((item) => item.cantidad).sort((a, b) => a - b)).toEqual([5, 5, 10]);
});

test("un producto desactivado no se ve, no se puede comprar y los demás siguen disponibles", async ({ request, page }) => {
  const catalogo = await productos();
  await actualizarProducto(catalogo["Papa rellena"].id, { activo: false });
  try {
    const antes = await fotoTablas();
    const rechazada = await comprar(request, itemsApi({ "Papa rellena": 1 }, catalogo), "8.00");
    expect(rechazada.status).toBe(409);
    expect(rechazada.cuerpo.error).toContain("ya no está disponible");
    const mezclada = await comprar(request, itemsApi({ "Papa rellena": 1, Torta: 1 }, catalogo), "13.00");
    expect(mezclada.status).toBe(409);
    expect(await fotoTablas()).toEqual(antes);

    await page.goto("/");
    await expect(page.locator("li").filter({ hasText: "Papa rellena" })).toHaveCount(0);
    await expect(page.locator("li").filter({ hasText: "Torta" })).toHaveCount(1);
    const aceptada = await comprar(request, itemsApi({ Torta: 1 }, catalogo), "5.00");
    expect(aceptada.status).toBe(201);
  } finally {
    await actualizarProducto(catalogo["Papa rellena"].id, { activo: true });
  }
});

test("dos compras simultáneas no superan el stock máximo del producto", async ({ request }) => {
  const catalogo = await productos();
  await actualizarProducto(catalogo.Torta.id, { stock_maximo: (await comprometidas(catalogo.Torta.id)) + 3 });
  try {
    const items = itemsApi({ Torta: 3 }, catalogo);
    const respuestas = await Promise.all([comprar(request, items, "15.00"), comprar(request, items, "15.00")]);
    expect(respuestas.map((respuesta) => respuesta.status).sort()).toEqual([201, 409]);
    const rechazada = respuestas.find((respuesta) => respuesta.status === 409)!;
    expect(rechazada.cuerpo.error).toContain("No quedan suficientes porciones de Torta");
    expect(await comprometidas(catalogo.Torta.id)).toBe(await stock(catalogo.Torta.id));
    // Otro producto sin tope sigue vendiéndose mientras la torta está agotada.
    const otra = await comprar(request, itemsApi({ Chuletada: 1 }, catalogo), "20.00");
    expect(otra.status).toBe(201);
    const sinTorta = await comprar(request, itemsApi({ Torta: 1 }, catalogo), "5.00");
    expect(sinTorta.status).toBe(409);
  } finally {
    await actualizarProducto(catalogo.Torta.id, { stock_maximo: null });
  }
});

test("un pedido pendiente de hace más de 15 minutos sigue reservando y rechazarlo libera las porciones", async ({ request, page }) => {
  const catalogo = await productos();
  const viejo = await insertarPedido({ nombre: "Pendiente antiguo", items: { Torta: 2 }, createdAt: new Date(Date.now() - 30 * 60 * 1000).toISOString() });
  await actualizarProducto(catalogo.Torta.id, { stock_maximo: await comprometidas(catalogo.Torta.id) });
  try {
    // El stock quedó exactamente en lo comprometido: no hay una porción libre.
    const bloqueada = await comprar(request, itemsApi({ Torta: 1 }, catalogo), "5.00");
    expect(bloqueada.status).toBe(409);
    expect(bloqueada.cuerpo.error).toContain("No quedan suficientes porciones de Torta");

    await page.goto("/");
    const tarjeta = page.locator("li").filter({ hasText: "Torta" });
    await expect(tarjeta.getByText("Agotado")).toBeVisible();
    await expect(page.getByRole("button", { name: "Agregar Torta" })).toBeDisabled();
    await expect(page.locator("li").filter({ hasText: "Chuletada" }).getByText("Agotado")).toHaveCount(0);

    // Rechazar el pedido libera sus dos porciones, ni una más.
    const rechazo = await db().rpc("rechazar_registro", { p_id: viejo.id, p_motivo: "Comprobante ilegible" });
    expect(rechazo.error).toBeNull();
    expect(rechazo.data).toBe(true);
    await page.reload();
    await expect(tarjeta.getByText("Agotado")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Agregar Torta" })).toBeEnabled();
    const libre = await comprar(request, itemsApi({ Torta: 2 }, catalogo), "10.00");
    expect(libre.status).toBe(201);
    const excedida = await comprar(request, itemsApi({ Torta: 1 }, catalogo), "5.00");
    expect(excedida.status).toBe(409);
  } finally {
    await actualizarProducto(catalogo.Torta.id, { stock_maximo: null });
  }
});

test("muestra «Agotado» y avisa cuando solo queda lo que ya elegiste", async ({ page }) => {
  const catalogo = await productos();
  await actualizarProducto(catalogo.Chuletada.id, { stock_maximo: await comprometidas(catalogo.Chuletada.id) });
  await actualizarProducto(catalogo.Torta.id, { stock_maximo: (await comprometidas(catalogo.Torta.id)) + 1 });
  try {
    await page.goto("/");
    const chuletada = page.locator("li").filter({ hasText: "Chuletada" });
    await expect(chuletada.getByText("Agotado")).toBeVisible();
    await expect(page.getByRole("button", { name: "Agregar Chuletada" })).toBeDisabled();
    await expect(page.getByLabel("Cantidad de Chuletada")).toHaveText("0");
    await expect(page.locator("li").filter({ hasText: "Papa rellena" }).getByText("Agotado")).toHaveCount(0);

    const torta = page.locator("li").filter({ hasText: "Torta" });
    await expect(torta.getByText("No quedan más porciones")).toHaveCount(0);
    await page.getByRole("button", { name: "Agregar Torta" }).click();
    await expect(torta.getByText("No quedan más porciones")).toBeVisible();
    await expect(page.getByRole("button", { name: "Agregar Torta" })).toBeDisabled();
    await llenarDatos(page, "Último pedido");
    await page.getByRole("button", { name: "Siguiente" }).click();
    await expect(page.getByText("Paso 2 de 2 — Pago")).toBeVisible();
  } finally {
    await actualizarProducto(catalogo.Chuletada.id, { stock_maximo: null });
    await actualizarProducto(catalogo.Torta.id, { stock_maximo: null });
  }
});

test("la página deja de ofrecer un producto al llegar a su tope web y el servidor no lo limita", async ({ page, request }) => {
  const catalogo = await productos();
  const creados: string[] = [];
  try {
    for (const [nombre, tope] of [["Papa rellena", 38], ["Torta", 36]] as const) {
      for (let faltan = tope - (await comprometidas(catalogo[nombre].id)); faltan > 0; faltan -= 20) {
        creados.push((await insertarPedido({ nombre: "Tope web", items: { [nombre]: Math.min(20, faltan) } })).id);
      }
    }
    await page.goto("/");
    await expect(page.locator("li").filter({ hasText: "Torta" }).getByText("Agotado")).toBeVisible();
    await expect(page.getByRole("button", { name: "Agregar Torta" })).toBeDisabled();
    const papa = page.getByRole("button", { name: "Agregar Papa rellena" });
    await papa.click();
    await papa.click();
    await expect(papa).toBeDisabled();
    await expect(page.getByLabel("Cantidad de Papa rellena")).toHaveText("2");
    await expect(page.getByRole("button", { name: "Agregar Chuletada" })).toBeEnabled();
    const directa = await comprar(request, itemsApi({ Torta: 1 }, catalogo), "5.00");
    expect(directa.status).toBe(201);
    creados.push(directa.cuerpo.id!);
  } finally {
    await borrarRegistros(creados);
  }
});

test("el precio queda congelado en el pedido aunque cambie en productos", async ({ request, page }) => {
  const catalogo = await productos();
  const antes = await comprar(request, itemsApi({ Chuletada: 1 }, catalogo), "20.00");
  expect(antes.status).toBe(201);
  await actualizarProducto(catalogo.Chuletada.id, { precio: 25 });
  try {
    // El pedido existente conserva S/ 20.00, también después de confirmarlo.
    const confirmado = await db().rpc("confirmar_registros", { p_ids: [antes.cuerpo.id!], p_admin_id: null });
    expect(confirmado.error).toBeNull();
    expect(await itemsDe(antes.cuerpo.id!)).toEqual([{ producto_id: catalogo.Chuletada.id, producto_nombre: "Chuletada", precio_unitario: 20, cantidad: 1 }]);
    const { data: viejo } = await db().from("registros").select("monto_esperado").eq("id", antes.cuerpo.id!).single();
    expect(Number(viejo!.monto_esperado)).toBe(20);

    // La portada y el servidor ya cobran el precio nuevo.
    await page.goto("/");
    await expect(page.locator("li").filter({ hasText: "Chuletada" })).toContainText("S/ 25.00");
    const aunBarato = await comprar(request, itemsApi({ Chuletada: 1 }, catalogo), "20.00");
    expect(aunBarato.status).toBe(400);
    const nuevo = await comprar(request, itemsApi({ Chuletada: 1 }, catalogo), "25.00");
    expect(nuevo.status).toBe(201);
    expect(await itemsDe(nuevo.cuerpo.id!)).toEqual([{ producto_id: catalogo.Chuletada.id, producto_nombre: "Chuletada", precio_unitario: 25, cantidad: 1 }]);
  } finally {
    await actualizarProducto(catalogo.Chuletada.id, { precio: 20 });
  }
});

test("limita atómicamente el sexto registro de la misma IP", async ({ request }) => {
  const catalogo = await productos();
  const ip = ipUnica();
  const statuses: number[] = [];
  for (let index = 0; index < 6; index += 1) {
    statuses.push((await comprar(request, itemsApi({ Torta: 1 }, catalogo), "5.00", { ip })).status);
  }
  expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
});

test("anon no lee ni escribe productos ni pedidos y no ejecuta las funciones", async () => {
  const catalogo = await productos();
  const pedido = await insertarPedido({ nombre: "Pedido privado", items: { Chuletada: 1 }, status: "pagado" });
  const anon = clienteAnon();

  for (const tabla of ["productos", "registro_items", "registros", "entradas", "comprobantes", "evento"]) {
    const { data } = await anon.from(tabla).select("*");
    expect(data ?? [], `anon leyó ${tabla}`).toEqual([]);
  }
  const insercion = await anon.from("productos").insert({ nombre: "Gratis", precio: 1 });
  expect(insercion.error).not.toBeNull();
  const cambio = await anon.from("productos").update({ precio: 1 }).eq("id", catalogo.Chuletada.id).select();
  expect(cambio.data ?? []).toEqual([]);
  const borrado = await anon.from("registro_items").delete().eq("registro_id", pedido.id).select();
  expect(borrado.data ?? []).toEqual([]);
  expect((await productos()).Chuletada.precio).toBe(20);
  expect(await itemsDe(pedido.id)).toHaveLength(1);

  const funciones: Array<[string, Record<string, unknown>]> = [
    ["resumen_productos", {}],
    ["porciones_comprometidas", { p_producto_id: catalogo.Torta.id }],
    ["marcar_entrada", { p_id: randomUUID(), p_usado_por: "anon" }],
    ["confirmar_registros", { p_ids: [pedido.id], p_admin_id: null }],
    ["ajustar_compra_pagada", { p_id: pedido.id, p_items: [], p_admin_id: null }],
    ["crear_registro", { p_id: randomUUID(), p_nombre_pagador: "x", p_celular: "9", p_email: "a@b.co", p_items: [], p_comprobantes: [] }],
  ];
  for (const [funcion, parametros] of funciones) {
    const { error } = await anon.rpc(funcion, parametros);
    expect(error, `anon ejecutó ${funcion}`).not.toBeNull();
  }
});

// Regresión: `leerItems` aceptaba cualquier cadena de 36 caracteres
// hexadecimales y guiones; PostgREST falla al castearla a uuid y la ruta responde 500.
// Una entrada del cliente mal formada debe ser 4xx, nunca un error interno.
test("un identificador de producto con forma casi válida se rechaza con 4xx y no con 500", async ({ request }) => {
  const antes = await fotoTablas();
  for (const productoId of ["-".repeat(36), "0".repeat(36), "ffffffff-ffff-ffff-ffff-ffffffffffff-"]) {
    const respuesta = await comprar(request, [{ productoId, cantidad: 1 }], "5.00");
    expect(respuesta.status, productoId).toBeLessThan(500);
    expect(respuesta.status, productoId).toBeGreaterThanOrEqual(400);
  }
  expect(await fotoTablas()).toEqual(antes);
});
