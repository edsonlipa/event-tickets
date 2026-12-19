import assert from "node:assert/strict";
import test from "node:test";

import * as whatsapp from "../../src/lib/whatsapp.ts";
import { enlaceWhatsapp, mensajeValeWhatsapp, normalizarNumeroWhatsapp } from "../../src/lib/whatsapp.ts";

const EVENTO = { nombre: "Actividad Navideña Arakado", fechaHora: "20 de diciembre 2026, 11:00 a. m.", lugar: "Fundo Las Tres Marías" };
const URL_VALE = "https://entradas.illapa.pe/v/11111111-1111-4111-8111-111111111111";
const MAPA = "https://maps.app.goo.gl/bC6KFBjzfiRq76BN7";
const PEDIDO = "2 Chuletada · 1 Papa rellena · 1 Torta";

test("normaliza los formatos con que la gente escribe su celular", () => {
  for (const escrito of ["999888777", "999 888 777", "+51 999 888 777", "051-999-888-777", "0051999888777"]) {
    assert.equal(normalizarNumeroWhatsapp(escrito), "51999888777", escrito);
  }
});

test("conserva un número extranjero que ya trae código de país", () => {
  assert.equal(normalizarNumeroWhatsapp("+56 9 8765 4321"), "56987654321");
});

test("descarta lo que WhatsApp no podría marcar", () => {
  for (const invalido of ["", "   ", "no tengo", "12345", "888777666", "9998887776665554443"]) {
    assert.equal(normalizarNumeroWhatsapp(invalido), null, invalido);
  }
});

test("ya no existe el mensaje con un enlace por porción", () => {
  assert.equal(typeof whatsapp.mensajeValesWhatsapp, "undefined");
  assert.equal(typeof whatsapp.mensajeValeWhatsapp, "function");
});

test("el mensaje lista el pedido completo y lleva un único enlace", () => {
  const mensaje = mensajeValeWhatsapp({ nombrePagador: "Ana Pérez", evento: EVENTO, pedido: PEDIDO, url: URL_VALE });
  assert.match(mensaje, /^Hola Ana Pérez, confirmamos tu pago para Actividad Navideña Arakado\./);
  assert.ok(mensaje.includes(`Tu pedido: ${PEDIDO}`));
  assert.match(mensaje, /Este es tu vale:\nhttps:\/\/entradas\.illapa\.pe\/v\/11111111-1111-4111-8111-111111111111\n/);
  assert.match(mensaje, /Fecha y hora: 20 de diciembre 2026, 11:00 a\. m\./);
  assert.match(mensaje, /Lugar: Fundo Las Tres Marías/);
  assert.match(mensaje, /una sola vez/);
  assert.doesNotMatch(mensaje, /Estos son|vales:|\d\. /);
  // El vocabulario es el de vales: ni «entrada» ni «ticket» fuera de las URL.
  assert.doesNotMatch(mensaje.split("\n").filter((linea) => !linea.includes("http")).join("\n"), /entrada|ticket/i);
});

// WhatsApp solo vuelve tocable un enlace que no lleve texto ni puntuación
// pegados; cada URL debe ocupar su línea completa.
test("el enlace del vale ocupa una línea entera, sin texto ni puntuación alrededor", () => {
  const mensaje = mensajeValeWhatsapp({ nombrePagador: "Ana Pérez", evento: EVENTO, pedido: PEDIDO, url: URL_VALE });
  const lineasConUrl = mensaje.split("\n").filter((linea) => linea.includes("http"));
  assert.deepEqual(lineasConUrl, [URL_VALE]);
});

test("con mapa agrega «Cómo llegar» con la URL sola en la línea siguiente", () => {
  const mensaje = mensajeValeWhatsapp({ nombrePagador: "Ana", evento: { ...EVENTO, mapaUrl: MAPA }, pedido: PEDIDO, url: URL_VALE });
  assert.ok(mensaje.includes(`Cómo llegar:\n${MAPA}`));
  const lineasConUrl = mensaje.split("\n").filter((linea) => linea.includes("http"));
  assert.deepEqual(lineasConUrl, [URL_VALE, MAPA]);
  for (const linea of lineasConUrl) assert.match(linea, /^https:\/\/\S+$/);
  // El mapa va después de la fecha y el lugar, y el vale queda antes.
  assert.ok(mensaje.indexOf(URL_VALE) < mensaje.indexOf("Fecha y hora:"));
  assert.ok(mensaje.indexOf("Lugar:") < mensaje.indexOf("Cómo llegar:"));
});

test("sin mapa, con mapa nulo o vacío no se agrega «Cómo llegar»", () => {
  for (const mapaUrl of [undefined, null, ""]) {
    const mensaje = mensajeValeWhatsapp({ nombrePagador: "Ana", evento: { ...EVENTO, mapaUrl }, pedido: PEDIDO, url: URL_VALE });
    assert.doesNotMatch(mensaje, /Cómo llegar/, String(mapaUrl));
  }
});

test("sin lugar no se imprime «Lugar:»", () => {
  const mensaje = mensajeValeWhatsapp({ nombrePagador: "Ana", evento: { ...EVENTO, lugar: null }, pedido: "1 Torta", url: URL_VALE });
  assert.doesNotMatch(mensaje, /Lugar:/);
  assert.match(mensaje, /Tu pedido: 1 Torta/);
});

test("el enlace codifica el mensaje y cae al selector de contactos sin número", () => {
  const mensaje = mensajeValeWhatsapp({ nombrePagador: "Ana & Beto", evento: { ...EVENTO, mapaUrl: MAPA }, pedido: PEDIDO, url: URL_VALE });
  const conNumero = enlaceWhatsapp("51999888777", mensaje);
  assert.ok(conNumero.startsWith("https://wa.me/51999888777?text="));
  assert.equal(decodeURIComponent(conNumero.split("?text=")[1]), mensaje);
  assert.ok(!conNumero.split("?text=")[1].includes("&"));
  assert.ok(enlaceWhatsapp(null, mensaje).startsWith("https://wa.me/?text="));
});
