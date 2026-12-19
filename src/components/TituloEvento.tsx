/**
 * Nombre del evento con el estilo del banner: la primera palabra en rojo y alta,
 * el resto en verde manuscrito. El texto sale siempre de la fila `evento`.
 */
export function TituloEvento({ nombre }: { nombre: string }) {
  const [primera, ...resto] = nombre.trim().split(/\s+/);
  return (
    <h1 className="event-titulo">
      <span className="event-titulo-alto">{primera}</span>
      {resto.length > 0 && <>{" "}<span className="event-titulo-manuscrito">{resto.join(" ")}</span></>}
    </h1>
  );
}
