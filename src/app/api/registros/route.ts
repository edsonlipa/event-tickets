import { createHash, randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { eventoFinalizado } from "@/lib/fecha";
import { getDb } from "@/lib/db";
import { enviarAcuseCompra } from "@/lib/mail";
import { leerItems, MAX_PORCIONES, totalCentimos } from "@/lib/pedido";

const MAX_ARCHIVO_BYTES = 5 * 1024 * 1024;
const MAX_REGISTROS_POR_HORA = 5;
const MIME_PERMITIDOS = new Set(["image/jpeg", "image/png", "image/webp"]);
// Quien llega a estos errores probablemente ya yapeó: necesita a quién escribir.
const yaPagaste = () => `Si ya yapeaste, escríbenos a ${process.env.EMAIL_REPLY_TO?.trim() || "arakado@illapasystems.com"} con tu comprobante.`;
const ERROR_GENERICO = "No pudimos procesar tu solicitud. Inténtalo nuevamente.";

/** Error con un mensaje apto para el comprador y su código HTTP. */
class ErrorCompra extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function leerJson(valor: FormDataEntryValue | null): unknown {
  try {
    return JSON.parse(String(valor ?? ""));
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const db = getDb();
  const { data: evento, error: eventoError } = await db.from("evento").select("fecha").limit(1).maybeSingle();
  if (eventoError) return error(ERROR_GENERICO, 500);
  if (!evento) return error("La venta aún no está abierta.", 409);
  if (eventoFinalizado(evento.fecha)) {
    return error("El evento ha finalizado. La venta está cerrada.", 409);
  }

  const formData = await request.formData();
  const nombrePagador = String(formData.get("nombrePagador") ?? "").trim();
  const celular = String(formData.get("celular") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const items = leerItems(leerJson(formData.get("items")));
  const archivos = formData
    .getAll("comprobantes")
    .filter((value): value is File => value instanceof File && value.size > 0);
  const montosComprobantes = formData.getAll("montosComprobantes").map((value) => String(value).trim());

  if (
    !nombrePagador ||
    nombrePagador.length > 120 ||
    !celular ||
    celular.length > 30 ||
    email.length > 254 ||
    !/^\S+@\S+\.\S+$/.test(email)
  ) {
    return error("Completa nombre, celular y un correo válido.", 400);
  }

  if (!items) return error(`Elige entre 1 y ${MAX_PORCIONES} porciones.`, 400);

  if (archivos.length === 0) {
    return error("Adjunta al menos un comprobante de pago.", 400);
  }

  if (
    montosComprobantes.length !== archivos.length ||
    montosComprobantes.some((monto) => !Number.isFinite(Number(monto)) || Number(monto) <= 0)
  ) {
    return error("Revisa los montos declarados de los comprobantes.", 400);
  }

  if (archivos.some((archivo) => archivo.size > MAX_ARCHIVO_BYTES || !MIME_PERMITIDOS.has(archivo.type))) {
    return error("Cada comprobante debe ser una imagen JPG, PNG o WebP de hasta 5 MB.", 400);
  }

  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "sin-ip";
  const { data: permitido, error: rateLimitError } = await db.rpc("consumir_rate_limit", {
    p_alcance: "registro",
    p_clave_hash: hash(ip),
    p_limite: MAX_REGISTROS_POR_HORA,
    p_ventana: "1 hour",
  });
  if (rateLimitError) return error(ERROR_GENERICO, 500);
  if (!permitido) {
    return error("Alcanzaste el límite de intentos. Inténtalo nuevamente más tarde.", 429);
  }

  // El cliente solo manda qué y cuánto: el precio sale siempre de la base.
  const { data: productos, error: productosError } = await db
    .from("productos")
    .select("id,precio")
    .in("id", items.map((item) => item.productoId))
    .eq("activo", true);
  if (productosError) return error(ERROR_GENERICO, 500);
  const precios = new Map((productos ?? []).map((producto) => [producto.id as string, Number(producto.precio)]));
  if (precios.size !== items.length) {
    return error(`Uno de los productos ya no está disponible. Recarga la página y revisa tu pedido. ${yaPagaste()}`, 409);
  }
  const totalEsperado = totalCentimos(items.map((item) => ({ precio: precios.get(item.productoId)!, cantidad: item.cantidad })));
  const totalDeclarado = montosComprobantes.reduce((suma, monto) => suma + Math.round(Number(monto) * 100), 0);
  if (totalDeclarado !== totalEsperado) {
    return error("La suma de los pagos debe coincidir exactamente con el total de la compra.", 400);
  }

  const registroId = randomUUID();
  const rutasSubidas: string[] = [];

  try {
    for (const [index, archivo] of archivos.entries()) {
      const extension = archivo.type === "image/png" ? "png" : archivo.type === "image/webp" ? "webp" : "jpg";
      const path = `${registroId}/${index + 1}.${extension}`;
      const { error: storageError } = await db.storage
        .from("comprobantes")
        .upload(path, archivo, { contentType: archivo.type, upsert: false });
      if (storageError) throw new ErrorCompra("No pudimos subir uno de los comprobantes.", 500);
      rutasSubidas.push(path);
    }

    const { data, error: registroError } = await db.rpc("crear_registro", {
      p_id: registroId,
      p_nombre_pagador: nombrePagador,
      p_celular: celular,
      p_email: email,
      p_items: items.map((item) => ({ producto_id: item.productoId, cantidad: item.cantidad })),
      p_comprobantes: rutasSubidas.map((storage_path, index) => ({ storage_path, monto: Number(montosComprobantes[index]) })),
    });

    // P0001 y 22023 son reglas del negocio con un texto escrito para el
    // comprador; cualquier otro error es interno y no se muestra.
    if (registroError?.code === "P0001") throw new ErrorCompra(`${registroError.message}. ${yaPagaste()}`, 409);
    if (registroError?.code === "22023") throw new ErrorCompra(registroError.message, 400);
    if (registroError || !data) throw new ErrorCompra("No pudimos registrar la compra.", 500);

    const correo = await enviarAcuseCompra(data);
    return NextResponse.json({ id: data, correo: { estado: correo.estado } }, { status: 201 });
  } catch (caught) {
    if (rutasSubidas.length > 0) await db.storage.from("comprobantes").remove(rutasSubidas);
    if (caught instanceof ErrorCompra) return error(caught.message, caught.status);
    return error("No pudimos registrar la compra.", 500);
  }
}
