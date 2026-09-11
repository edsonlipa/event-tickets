import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

// Ejecutar aisladamente: cambia temporalmente la fecha del único evento local.
test.describe.configure({ mode: "serial" });
const db = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
let fechaOriginal: string;
let eventoId: string;
const registroId = randomUUID();
const entradaId = randomUUID();

test.beforeAll(async () => {
  const { data, error } = await db().from("evento").select("id,fecha").single();
  if (error) throw error;
  fechaOriginal = data.fecha;
  eventoId = data.id;
  const actualizado = await db().from("evento").update({ fecha: "2020-09-06T14:00:00Z" }).eq("id", eventoId);
  if (actualizado.error) throw actualizado.error;
  const registro = await db().from("registros").insert({ id: registroId, nombre_pagador: "Prueba cierre", celular: "999999999", email: `${registroId}@example.test`, cantidad_personas: 1, precio_unitario: 15, status: "pagado" });
  if (registro.error) throw registro.error;
  const entrada = await db().from("entradas").insert({ id: entradaId, registro_id: registroId, nombre_persona: "Recuerdo de prueba" });
  if (entrada.error) throw entrada.error;
});

test.afterAll(async () => {
  const borrado = await db().from("registros").delete().eq("id", registroId);
  if (borrado.error) throw borrado.error;
  if (eventoId) {
    const restaurado = await db().from("evento").update({ fecha: fechaOriginal }).eq("id", eventoId);
    if (restaurado.error) throw restaurado.error;
  }
});

test("portada de recuerdo responsive persiste tras recargar sin compra ni Yape", async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await page.reload();
    await expect(page.getByRole("heading", { name: "¡Gracias por ser parte!" })).toBeVisible();
    await expect(page.getByText("Evento finalizado", { exact: true })).toBeVisible();
    await expect(page.getByText("La venta de entradas está cerrada.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Consultar sobre mi compra" })).toHaveAttribute("href", "mailto:soporte@example.test");
    await expect(page.locator("form")).toHaveCount(0);
    await expect(page.getByText(/Yape/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `/private/tmp/cierre-${width}.png`, fullPage: true });
  }
  const { data, error } = await db().from("evento").select("fecha").eq("id", eventoId).single();
  expect(error).toBeNull();
  expect(data?.fecha).toContain("2020-09-06");
});

test("API rechaza incluso formularios antiguos sin guardar ni enviar", async ({ request }) => {
  const snapshot = async () => {
    const counts = [];
    for (const table of ["registros", "comprobantes", "email_envios"]) {
      const { count, error } = await db().from(table).select("id", { count: "exact", head: true });
      expect(error).toBeNull();
      counts.push(count);
    }
    const listado = await db().storage.from("comprobantes").list("", { limit: 1000 });
    expect(listado.error).toBeNull();
    return { counts, archivos: listado.data };
  };
  const antes = await snapshot();
  const response = await request.post("/api/registros", { multipart: {
    nombrePagador: "Compra cerrada", celular: "999999999", email: `${randomUUID()}@example.test`, cantidadPersonas: "1", montosComprobantes: "15",
    comprobantes: { name: "prueba.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL9QAAAAABJRU5ErkJggg==", "base64") },
  } });
  expect(response.status()).toBe(409);
  expect((await response.json()).error).toContain("venta de entradas está cerrada");
  expect(await snapshot()).toEqual(antes);
});

test("entrada histórica conserva el QR y no cambia su estado al recargar", async ({ page }) => {
  const leer = async () => {
    const { data, error } = await db().from("entradas").select("*").eq("id", entradaId).single();
    expect(error).toBeNull();
    return data;
  };
  const antes = await leer();
  await page.goto(`/v/${entradaId}`);
  await page.reload();
  await expect(page.getByText("Evento finalizado", { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "Entrada de Recuerdo de prueba" })).toBeVisible();
  await expect(page.getByText("Entrada ya utilizada", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/El personal de puerta validará/)).toHaveCount(0);
  expect(await leer()).toEqual(antes);
});
