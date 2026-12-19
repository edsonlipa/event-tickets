import assert from "node:assert/strict";
import test from "node:test";

import { coincide, palabrasDeBusqueda } from "../../src/lib/busqueda.ts";

const CAMPOS = ["María José Núñez Quispe", "999888777", "maria@example.test"];

test("ignora tildes, eñes y mayúsculas en ambos lados", () => {
  for (const termino of ["maria", "MARÍA", "nunez", "Núñez", "jose"]) assert.ok(coincide(termino, CAMPOS), termino);
  assert.ok(coincide("maría", ["Maria Lopez"]));
});

test("acepta las palabras en cualquier orden y con espacios de más", () => {
  for (const termino of ["quispe maria", "  nunez   jose ", "quispe 888"]) assert.ok(coincide(termino, CAMPOS), termino);
});

test("exige que aparezcan todas las palabras", () => {
  assert.equal(coincide("maria torres", CAMPOS), false);
});

test("una búsqueda vacía no filtra nada", () => {
  assert.deepEqual(palabrasDeBusqueda("   "), []);
  assert.ok(coincide("", CAMPOS));
});
