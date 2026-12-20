import assert from "node:assert/strict";
import test from "node:test";

import * as pedido from "../../src/lib/pedido.ts";
import { leerItems, MAX_PORCIONES, moneda, resumirItems, totalCentimos } from "../../src/lib/pedido.ts";

const CHULETADA = "6915d8c1-0ad2-4dd4-a39a-b4284c1ebbbe";
const PAPA = "3b37f15e-146c-472b-a1fe-b6c529d46637";
const TORTA = "38340005-d038-4059-b24b-a31d9d8b0c88";

test("el tope por pedido es de 20 porciones", () => {
  assert.equal(MAX_PORCIONES, 20);
});

test("el pedido de ejemplo suma S/ 53.00 en céntimos", () => {
  const total = totalCentimos([
    { precio: 20, cantidad: 2 },
    { precio: 8, cantidad: 1 },
    { precio: 5, cantidad: 1 },
  ]);
  assert.equal(total, 5300);
  assert.equal(moneda(total), "S/ 53.00");
});

test("los importes se suman sin errores de coma flotante", () => {
  assert.equal(totalCentimos([{ precio: 0.1, cantidad: 3 }]), 30);
  assert.equal(totalCentimos([{ precio: 19.99, cantidad: 3 }]), 5997);
  assert.equal(totalCentimos([{ precio: 0.29, cantidad: 3 }]), 87);
  assert.equal(totalCentimos([]), 0);
  assert.equal(totalCentimos([{ precio: 20, cantidad: 0 }]), 0);
});

test("moneda da siempre dos decimales", () => {
  assert.equal(moneda(0), "S/ 0.00");
  assert.equal(moneda(5), "S/ 0.05");
  assert.equal(moneda(2000), "S/ 20.00");
  assert.equal(moneda(100005), "S/ 1000.05");
});

test("resumirItems enumera «cantidad nombre» y omite lo que está en cero", () => {
  assert.equal(resumirItems([{ nombre: "Chuletada", cantidad: 2 }, { nombre: "Papa rellena", cantidad: 0 }, { nombre: "Torta", cantidad: 1 }]), "2 Chuletada · 1 Torta");
  assert.equal(resumirItems([]), "");
  assert.equal(resumirItems([{ nombre: "Torta", cantidad: 0 }]), "");
  assert.equal(resumirItems([{ nombre: "Torta", cantidad: 3 }]), "3 Torta");
});

test("con un QR por pedido ya no existen los helpers de etiquetas por porción", () => {
  assert.equal("contarPorNombre" in pedido, false);
  assert.equal("etiquetarVales" in pedido, false);
});

test("leerItems acepta un pedido válido y descarta las cantidades en cero", () => {
  assert.deepEqual(
    leerItems([{ productoId: CHULETADA, cantidad: 2 }, { productoId: PAPA, cantidad: 1 }, { productoId: TORTA, cantidad: 1 }]),
    [{ productoId: CHULETADA, cantidad: 2 }, { productoId: PAPA, cantidad: 1 }, { productoId: TORTA, cantidad: 1 }],
  );
  assert.deepEqual(leerItems([{ productoId: CHULETADA, cantidad: 0 }, { productoId: TORTA, cantidad: 3 }]), [{ productoId: TORTA, cantidad: 3 }]);
});

test("leerItems ignora campos extra como un precio manipulado", () => {
  assert.deepEqual(leerItems([{ productoId: TORTA, cantidad: 1, precio: 0.01, nombre: "Gratis" }]), [{ productoId: TORTA, cantidad: 1 }]);
});

test("leerItems acepta mayúsculas en el identificador y las normaliza a minúsculas", () => {
  assert.deepEqual(leerItems([{ productoId: TORTA.toUpperCase(), cantidad: 1 }]), [{ productoId: TORTA, cantidad: 1 }]);
});

test("leerItems exige entre 1 y 20 porciones en total", () => {
  assert.equal(leerItems([]), null);
  assert.equal(leerItems([{ productoId: TORTA, cantidad: 0 }]), null);
  assert.equal(leerItems([{ productoId: TORTA, cantidad: 0 }, { productoId: PAPA, cantidad: 0 }]), null);
  assert.deepEqual(leerItems([{ productoId: TORTA, cantidad: 1 }]), [{ productoId: TORTA, cantidad: 1 }]);
  assert.deepEqual(leerItems([{ productoId: TORTA, cantidad: 20 }]), [{ productoId: TORTA, cantidad: 20 }]);
  assert.deepEqual(leerItems([{ productoId: TORTA, cantidad: 10 }, { productoId: PAPA, cantidad: 10 }]).length, 2);
  assert.equal(leerItems([{ productoId: TORTA, cantidad: 21 }]), null);
  assert.equal(leerItems([{ productoId: TORTA, cantidad: 11 }, { productoId: PAPA, cantidad: 10 }]), null);
});

test("leerItems rechaza cantidades que no son enteros no negativos", () => {
  for (const cantidad of [-1, 1.5, 0.1, NaN, Infinity, -Infinity, "2", "1", null, undefined, true, [], {}]) {
    assert.equal(leerItems([{ productoId: TORTA, cantidad }]), null, String(cantidad));
  }
  // Una cantidad negativa no puede compensar a otra que sí es válida.
  assert.equal(leerItems([{ productoId: CHULETADA, cantidad: 3 }, { productoId: TORTA, cantidad: -1 }]), null);
});

test("leerItems rechaza productos repetidos con cantidad positiva", () => {
  assert.equal(leerItems([{ productoId: TORTA, cantidad: 1 }, { productoId: TORTA, cantidad: 1 }]), null);
  assert.equal(leerItems([{ productoId: TORTA, cantidad: 2 }, { productoId: TORTA, cantidad: 0 }]), null);
  // Una línea en cero se descarta antes de comparar: es benigno, el pedido queda con una sola línea.
  assert.deepEqual(leerItems([{ productoId: TORTA, cantidad: 0 }, { productoId: TORTA, cantidad: 2 }]), [{ productoId: TORTA, cantidad: 2 }]);
});

// Regresión: el mismo uuid en dos grafías pasaba como dos líneas; la ruta lo corta
// después con un 409 engañoso («producto ya no disponible») en vez de un 400.
test("leerItems rechaza el mismo uuid repetido en mayúsculas y minúsculas", () => {
  const resultado = leerItems([{ productoId: TORTA, cantidad: 1 }, { productoId: TORTA.toUpperCase(), cantidad: 1 }]);
  assert.equal(resultado, null, "el mismo producto en dos grafías debería rechazarse");
});

test("leerItems rechaza identificadores que no son uuid", () => {
  for (const productoId of ["", "abc", "no-es-un-uuid", `${TORTA}0`, TORTA.slice(1), "zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz", 5, null, undefined, {}, [TORTA]]) {
    assert.equal(leerItems([{ productoId, cantidad: 1 }]), null, String(productoId));
  }
});

// Regresión: una cadena de 36 caracteres de [0-9a-f-] sin forma de uuid llegaba a
// la base, que la rechazaba al convertirla, y la ruta respondía 500 en vez de 400.
test("leerItems no deja pasar cadenas de 36 caracteres que no tienen forma de uuid", () => {
  for (const productoId of ["-".repeat(36), "0".repeat(36), "f".repeat(36), `${TORTA.slice(0, 35)}-`]) {
    assert.equal(leerItems([{ productoId, cantidad: 1 }]), null, productoId);
  }
});

test("leerItems rechaza lo que no es una lista de objetos", () => {
  for (const valor of [null, undefined, "x", 5, {}, { productoId: TORTA, cantidad: 1 }, true]) {
    assert.equal(leerItems(valor), null, String(valor));
  }
  assert.equal(leerItems([null]), null);
  assert.equal(leerItems([5]), null);
  assert.equal(leerItems(["x"]), null);
  assert.equal(leerItems([undefined]), null);
  assert.equal(leerItems([{}]), null);
  assert.equal(leerItems([{ cantidad: 1 }]), null);
});

test("leerItems rechaza listas de más de 50 elementos", () => {
  const demasiados = Array.from({ length: 51 }, (_, i) => ({ productoId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, cantidad: 0 }));
  assert.equal(leerItems([...demasiados, { productoId: TORTA, cantidad: 1 }]), null);
  assert.equal(leerItems(demasiados.slice(0, 50)), null, "50 líneas en cero siguen sin ser un pedido");
});

test("la página ofrece 40 papas y 36 tortas en total, contando pagadas y pendientes", () => {
  const base = { disponible: null, confirmadas: 0, porValidar: 0 };
  assert.equal(pedido.disponibleEnWeb({ ...base, nombre: "Papa rellena" }), 40);
  assert.equal(pedido.disponibleEnWeb({ ...base, nombre: "Papa rellena", confirmadas: 30, porValidar: 8 }), 2);
  assert.equal(pedido.disponibleEnWeb({ ...base, nombre: "Torta", confirmadas: 36 }), 0);
  assert.equal(pedido.disponibleEnWeb({ ...base, nombre: "Torta", confirmadas: 50 }), 0);
  assert.equal(pedido.disponibleEnWeb({ ...base, nombre: "Chuletada", confirmadas: 500 }), null);
  assert.equal(pedido.disponibleEnWeb({ ...base, nombre: "Torta", disponible: 3 }), 3);
});
