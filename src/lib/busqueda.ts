/**
 * Búsqueda de personas tolerante: ignora tildes y mayúsculas, y acepta las
 * palabras en cualquier orden. «quispe maria» encuentra a «María Quispe».
 *
 * La usan el panel y el escáner sin conexión. En línea, la entrega aplica la
 * misma regla en SQL con `buscar_registros`: si cambia una, cambia la otra.
 */
function normalizar(texto: string) {
  return texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export function palabrasDeBusqueda(termino: string) {
  return normalizar(termino).split(/\s+/).filter(Boolean);
}

/** Verdadero si cada palabra buscada aparece en alguno de los campos. */
export function coincide(termino: string, campos: string[]) {
  const textos = campos.map(normalizar);
  return palabrasDeBusqueda(termino).every((palabra) => textos.some((texto) => texto.includes(palabra)));
}
