import "server-only";

import { getDb } from "@/lib/db";
import { getEmailSendingProvider } from "@/lib/email/provider";
import type { EmailMessage } from "@/lib/email/types";
import { urlEntrada } from "@/lib/entrada-url";
import { formatearFechaHora } from "@/lib/fecha";
import { CAMPOS_ITEMS, normalizarItems, obtenerVale } from "@/lib/pedido-data";
import { generarQrEntrada } from "@/lib/qr";

type ResultadoEnvio = { estado: "enviado" | "fallido" | "omitido"; error?: string };

function enlaceMapa(url: string | null) {
  return url ? `<br><a href="${escapar(url)}">Cómo llegar</a>` : "";
}

function escapar(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[char]!);
}

function errorSeguro(error: unknown) {
  let message = error instanceof Error ? error.message : "Error desconocido del transporte";
  for (const secret of [process.env.RESEND_API_KEY, process.env.SMTP_PASS, process.env.SMTP_USER]) {
    if (secret) message = message.replaceAll(secret, "[secreto omitido]");
  }
  return message.replace(/re_[A-Za-z0-9_-]+/g, "[clave omitida]").slice(0, 500);
}

function configuracionRemitente() {
  const replyTo = process.env.EMAIL_REPLY_TO?.trim() || process.env.RESEND_REPLY_TO?.trim() || (process.env.NODE_ENV === "production" ? "" : "soporte@example.test");
  if (!replyTo) throw new Error("Falta EMAIL_REPLY_TO.");
  return {
    from: process.env.EMAIL_FROM || process.env.RESEND_FROM || "Actividad Arakado <no-reply@illapasystems.com>",
    replyTo,
  };
}

async function armarAcuseCompra(registroId: string) {
  const db = getDb();
  const [{ data: registro, error: registroError }, { data: evento, error: eventoError }] = await Promise.all([
    db.from("registros").select(`id,nombre_pagador,email,monto_esperado,${CAMPOS_ITEMS}`).eq("id", registroId).maybeSingle(),
    db.from("evento").select("nombre,fecha,lugar,mapa_url").maybeSingle(),
  ]);
  if (registroError || eventoError || !registro || !evento) throw new Error("No se encontró una compra válida para el acuse.");
  const remitente = configuracionRemitente();
  const filasPedido = normalizarItems(registro.registro_items)
    .map((item) => `<tr><td style="padding:10px;border-bottom:1px solid #eee">${item.cantidad} × ${escapar(item.nombre)} <span style="color:#666">(S/ ${item.precio.toFixed(2)} c/u)</span></td><td style="padding:10px;border-bottom:1px solid #eee;text-align:right"><strong>S/ ${(item.precio * item.cantidad).toFixed(2)}</strong></td></tr>`)
    .join("");
  return {
    to: registro.email,
    ...remitente,
    subject: `Recibimos tu compra para ${evento.nombre}`,
    html: `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;color:#1c2b4a"><div style="background:#17694f;color:#fffcf3;padding:28px"><p style="margin:0;color:#ffd34d;font-size:12px;font-weight:bold;letter-spacing:2px">COMPRA REGISTRADA</p><h1 style="margin:10px 0 0">Recibimos tu comprobante</h1></div><div style="padding:28px;border:1px solid #ddd"><p>Hola ${escapar(registro.nombre_pagador)}, registramos tu compra para <strong>${escapar(evento.nombre)}</strong>.</p><table style="width:100%;border-collapse:collapse;margin:24px 0">${filasPedido}<tr><td style="padding:10px;background:#fffcf3">Total registrado</td><td style="padding:10px;background:#fffcf3;text-align:right"><strong>S/ ${Number(registro.monto_esperado).toFixed(2)}</strong></td></tr><tr><td style="padding:10px">Fecha y hora</td><td style="padding:10px;text-align:right"><strong>${escapar(formatearFechaHora(evento.fecha))}</strong></td></tr>${evento.lugar ? `<tr><td style="padding:10px;background:#fffcf3">Lugar</td><td style="padding:10px;background:#fffcf3;text-align:right"><strong>${escapar(evento.lugar)}</strong>${enlaceMapa(evento.mapa_url)}</td></tr>` : ""}</table><div style="border-left:6px solid #ffd34d;background:#17694f;color:#fffcf3;padding:16px"><strong>Tu pago está pendiente de verificación.</strong><br>Cuando el administrador lo confirme, recibirás un segundo correo con tu vale QR para recoger todo el pedido.</div><p style="margin-top:24px;font-size:12px;color:#666">Código de registro: ${escapar(registro.id)}</p><p>¿Necesitas ayuda? Escríbenos a <a href="mailto:${escapar(remitente.replyTo)}">${escapar(remitente.replyTo)}</a>.</p></div></div>`,
    attachments: [],
  } satisfies EmailMessage;
}

export async function enviarAcuseCompra(registroId: string): Promise<ResultadoEnvio> {
  const db = getDb();
  const { data: reclamado, error: claimError } = await db.rpc("reclamar_correo_registro", { p_id: registroId });
  if (claimError) return { estado: "fallido", error: errorSeguro(claimError) };
  if (!reclamado) return { estado: "omitido" };
  try {
    await getEmailSendingProvider().send(await armarAcuseCompra(registroId));
    await db.from("registros").update({ email_registro_enviado: true, email_registro_enviado_at: new Date().toISOString(), email_registro_error: null, email_registro_intento_at: null }).eq("id", registroId);
    await db.from("email_envios").insert({ registro_id: registroId, tipo: "registro_recibido", exito: true });
    return { estado: "enviado" };
  } catch (error) {
    const message = errorSeguro(error);
    await db.from("registros").update({ email_registro_enviado: false, email_registro_error: message, email_registro_intento_at: null }).eq("id", registroId);
    await db.from("email_envios").insert({ registro_id: registroId, tipo: "registro_recibido", exito: false, error: message });
    return { estado: "fallido", error: message };
  }
}

async function armarRechazo(registroId: string) {
  const db = getDb();
  const [{ data: registro, error: registroError }, { data: evento, error: eventoError }] = await Promise.all([
    db.from("registros").select("id,nombre_pagador,email,motivo_rechazo,status").eq("id", registroId).maybeSingle(),
    db.from("evento").select("nombre").maybeSingle(),
  ]);
  if (registroError || eventoError || !registro || !evento) throw new Error("No se encontró una compra válida para el rechazo.");
  if (registro.status !== "rechazado") throw new Error("La compra no está rechazada.");
  const remitente = configuracionRemitente();
  // El motivo lo escribe el admin en texto libre: viaja escapado y dentro de un
  // marco fijo que aporta el saludo y el siguiente paso.
  const motivo = escapar(registro.motivo_rechazo?.trim() || "No pudimos validar el pago.");
  const sitio = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "";
  return {
    to: registro.email,
    ...remitente,
    subject: `No pudimos validar tu pago para ${evento.nombre}`,
    html: `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;color:#1c2b4a"><div style="background:#17694f;color:#fffcf3;padding:28px"><p style="margin:0;color:#ffd34d;font-size:12px;font-weight:bold;letter-spacing:2px">COMPRA NO VALIDADA</p><h1 style="margin:10px 0 0">Revisamos tu pago</h1></div><div style="padding:28px;border:1px solid #ddd"><p>Hola ${escapar(registro.nombre_pagador)}, revisamos el comprobante que enviaste para <strong>${escapar(evento.nombre)}</strong> y no pudimos validarlo.</p><div style="border-left:6px solid #d3172e;background:#fffcf3;padding:16px;margin:24px 0"><strong>Motivo:</strong><br>${motivo}</div><p><strong>Puedes registrar tu compra nuevamente</strong> y adjuntar un comprobante claro con los datos corregidos.</p>${sitio ? `<p style="margin:24px 0"><a href="${escapar(sitio)}" style="display:inline-block;background:#17694f;color:#fffcf3;padding:14px 22px;font-weight:bold;text-decoration:none">Registrar mi compra de nuevo</a></p>` : ""}<p style="margin-top:24px">¿Crees que fue un error? Escríbenos a <a href="mailto:${escapar(remitente.replyTo)}">${escapar(remitente.replyTo)}</a> y lo resolvemos.</p><p style="margin-top:24px;font-size:12px;color:#666">Código de registro: ${escapar(registro.id)}</p></div></div>`,
    attachments: [],
  } satisfies EmailMessage;
}

export async function enviarRechazo(registroId: string): Promise<ResultadoEnvio> {
  const db = getDb();
  try {
    await getEmailSendingProvider().send(await armarRechazo(registroId));
    await db.from("email_envios").insert({ registro_id: registroId, tipo: "rechazo", exito: true });
    return { estado: "enviado" };
  } catch (error) {
    const message = errorSeguro(error);
    await db.from("email_envios").insert({ registro_id: registroId, tipo: "rechazo", exito: false, error: message });
    return { estado: "fallido", error: message };
  }
}

async function cargarCompra(registroId: string) {
  const db = getDb();
  const [{ data: registro, error: registroError }, { data: evento, error: eventoError }, vale] = await Promise.all([
    db.from("registros").select(`id,nombre_pagador,email,status,${CAMPOS_ITEMS}`).eq("id", registroId).maybeSingle(),
    db.from("evento").select("nombre,fecha,lugar,mapa_url").maybeSingle(),
    obtenerVale(registroId),
  ]);
  if (registroError || eventoError || !registro || !evento || registro.status !== "pagado") {
    throw new Error("No se encontró una compra pagada válida para el correo.");
  }
  if (!vale) throw new Error("La compra no tiene un vale vigente.");
  return { registro, evento, vale, items: normalizarItems(registro.registro_items) };
}

async function armarCorreo(registroId: string) {
  const { registro, evento, vale, items } = await cargarCompra(registroId);
  const { from, replyTo } = configuracionRemitente();
  const cid = `vale-${vale.id}@illapasystems.com`;
  const pedido = items.map((item) => `<li style="margin:4px 0;font-size:20px;font-weight:bold">${item.cantidad} × ${escapar(item.nombre)}</li>`).join("");
  return {
    to: registro.email,
    from,
    replyTo,
    subject: `Tu vale para ${evento.nombre}`,
    html: `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;color:#1c2b4a"><div style="background:#17694f;color:#fffcf3;padding:28px"><h1 style="margin:0">¡Tu pago fue confirmado!</h1></div><p>Hola ${escapar(registro.nombre_pagador)}, este es tu vale para <strong>${escapar(evento.nombre)}</strong>. Muestra este único QR al recoger y te entregamos todo tu pedido. Se canjea una sola vez.</p><p><strong>Fecha y hora:</strong> ${escapar(formatearFechaHora(evento.fecha))}${evento.lugar ? `<br><strong>Lugar:</strong> ${escapar(evento.lugar)}${enlaceMapa(evento.mapa_url)}` : ""}</p><div style="margin:24px 0;padding:20px;border:2px solid #17694f;text-align:center"><h2 style="margin:0 0 8px;font-size:16px">Tu pedido</h2><ul style="list-style:none;margin:0 0 16px;padding:0">${pedido}</ul><img src="cid:${cid}" width="280" height="280" style="width:280px;max-width:100%;height:auto;display:block;margin:0 auto" alt="Vale QR del pedido"><p style="margin:12px 0 0"><a href="${escapar(urlEntrada(vale.id))}">Abrir vale</a></p></div><p>¿Necesitas ayuda? Escríbenos a <a href="mailto:${escapar(replyTo)}">${escapar(replyTo)}</a>.</p></div>`,
    attachments: [{ filename: "vale.png", content: await generarQrEntrada(vale.id), contentType: "image/png", contentId: cid }],
  } satisfies EmailMessage;
}

export async function enviarEntradas(registroId: string, options: { forzar?: boolean } = {}): Promise<ResultadoEnvio> {
  const db = getDb();
  const { data: reclamado, error: claimError } = await db.rpc("reclamar_correo", { p_id: registroId, p_forzar: options.forzar ?? false });
  if (claimError) return { estado: "fallido", error: errorSeguro(claimError) };
  if (!reclamado) return { estado: "omitido" };
  try {
    const correo = await armarCorreo(registroId);
    await getEmailSendingProvider().send(correo);
    await db.from("registros").update({ email_enviado: true, email_enviado_at: new Date().toISOString(), email_error: null, email_intento_at: null }).eq("id", registroId);
    await db.from("email_envios").insert({ registro_id: registroId, tipo: "entradas", exito: true });
    return { estado: "enviado" };
  } catch (error) {
    const message = errorSeguro(error);
    await db.from("registros").update({ email_enviado: false, email_error: message, email_intento_at: null }).eq("id", registroId);
    await db.from("email_envios").insert({ registro_id: registroId, tipo: "entradas", exito: false, error: message });
    return { estado: "fallido", error: message };
  }
}
