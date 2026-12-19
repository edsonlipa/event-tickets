import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { actualizarProducto, db, evento, fotoTablas, guardarProductos, insertarPedidoConVale, itemsApi, limpiar, PNG_MINIMO, productos } from "../helpers/datos";

// Ejecutar aisladamente: cambia temporalmente la fecha del único evento local.
test.describe.configure({ mode: "serial" });
let fechaOriginal: string;
let eventoId: string;
let restaurarProductos: () => Promise<void>;
const registroId = randomUUID();
const registroEntregadoId = randomUUID();
const valeId = randomUUID();
const valeEntregadoId = randomUUID();

test.beforeAll(async () => {
  const actual = await evento();
  fechaOriginal = actual.fecha;
  eventoId = actual.id;
  restaurarProductos = await guardarProductos();
  for (const producto of Object.values(await productos())) await actualizarProducto(producto.id, { stock_maximo: null, activo: true });
  const actualizado = await db().from("evento").update({ fecha: "2020-09-06T14:00:00Z" }).eq("id", eventoId);
  if (actualizado.error) throw actualizado.error;
  // Dos pedidos pagados, cada uno con su único vale: uno sin entregar y otro ya entregado.
  await insertarPedidoConVale({ id: registroId, nombre: "Prueba cierre", items: { Chuletada: 2, Torta: 1 }, valeId });
  await insertarPedidoConVale({ id: registroEntregadoId, nombre: "Prueba cierre entregado", items: { Torta: 2 }, valeId: valeEntregadoId, usado: true });
});

test.afterAll(async () => {
  await limpiar();
  await restaurarProductos();
  if (eventoId) {
    const restaurado = await db().from("evento").update({ fecha: fechaOriginal }).eq("id", eventoId);
    if (restaurado.error) throw restaurado.error;
  }
});

test("portada de recuerdo responsive persiste tras recargar sin compra ni Yape", async ({ page }, testInfo) => {
  const datosEvento = await evento();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await page.reload();
    await expect(page.getByRole("heading", { name: "¡Gracias por ser parte!" })).toBeVisible();
    await expect(page.getByText("Evento finalizado", { exact: true })).toBeVisible();
    await expect(page.getByText(datosEvento.nombre)).toBeVisible();
    await expect(page.getByText("La venta está cerrada.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Consultar sobre mi compra" })).toHaveAttribute("href", "mailto:soporte@example.test");
    await expect(page.locator("form")).toHaveCount(0);
    // Ningún producto ni botón de compra: la venta terminó.
    await expect(page.getByText("Chuletada")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Agregar/ })).toHaveCount(0);
    await expect(page.getByText(/Yape/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`cierre-${width}.png`), fullPage: true });
  }
  const { data, error } = await db().from("evento").select("fecha").eq("id", eventoId).single();
  expect(error).toBeNull();
  expect(data?.fecha).toContain("2020-09-06");
});

test("API rechaza incluso formularios antiguos y pedidos válidos sin guardar ni enviar", async ({ request }) => {
  const catalogo = await productos();
  const snapshot = async () => {
    const listado = await db().storage.from("comprobantes").list("", { limit: 1000 });
    expect(listado.error).toBeNull();
    return { cuentas: await fotoTablas(), archivos: listado.data };
  };
  const antes = await snapshot();
  const valido = await request.post("/api/registros", { multipart: {
    nombrePagador: "Compra cerrada", celular: "999999999", email: `${randomUUID()}@example.test`, items: JSON.stringify(itemsApi({ Chuletada: 1 }, catalogo)), montosComprobantes: "20.00",
    comprobantes: { name: "prueba.png", mimeType: "image/png", buffer: PNG_MINIMO },
  } });
  expect(valido.status()).toBe(409);
  expect((await valido.json()).error).toContain("La venta está cerrada");

  const antiguo = await request.post("/api/registros", { multipart: {
    nombrePagador: "Compra cerrada", celular: "999999999", email: `${randomUUID()}@example.test`, cantidadPersonas: "1", montosComprobantes: "15",
    comprobantes: { name: "prueba.png", mimeType: "image/png", buffer: PNG_MINIMO },
  } });
  expect(antiguo.status()).toBe(409);
  expect(await snapshot()).toEqual(antes);
});

test("el vale histórico conserva el QR y no cambia su estado al recargar", async ({ page }) => {
  const leer = async (id: string) => {
    const { data, error } = await db().from("entradas").select("*").eq("id", id).single();
    expect(error).toBeNull();
    return data;
  };
  const antes = await leer(valeId);
  const antesEntregado = await leer(valeEntregadoId);
  await page.goto(`/v/${valeId}`);
  await page.reload();
  await expect(page.getByText("Evento finalizado", { exact: true })).toBeVisible();
  await expect(page.getByText("Este vale ya no se puede canjear.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Tu pedido" })).toBeVisible();
  await expect(page.getByText("2 × Chuletada")).toBeVisible();
  await expect(page.getByText("1 × Torta")).toBeVisible();
  await expect(page.getByRole("img", { name: "Vale QR del pedido" })).toBeVisible();
  await expect(page.getByText("Pedido ya entregado", { exact: true })).toHaveCount(0);
  // Terminado el evento, «Cómo llegar» ya no se ofrece en el vale.
  await expect(page.getByRole("link", { name: "Cómo llegar" })).toHaveCount(0);
  await expect(page.getByText(/Muestra este QR al recoger/)).toHaveCount(0);
  await expect(page.getByText(/consulta histórica/)).toBeVisible();
  expect(await leer(valeId)).toEqual(antes);

  await page.goto(`/v/${valeEntregadoId}`);
  await expect(page.getByText("2 × Torta")).toBeVisible();
  await expect(page.getByText("Pedido ya entregado", { exact: true })).toBeVisible();
  expect(await leer(valeEntregadoId)).toEqual(antesEntregado);
});
