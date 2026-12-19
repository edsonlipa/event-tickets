-- Datos exclusivos para desarrollo local. Nunca se aplican en producción.
--
-- La migración 0018 ya carga el evento; esta fila solo cubre bases sin ella.
insert into public.evento (nombre, fecha, lugar, mapa_url, yape_numero, yape_titular, yape_qr_url)
values (
  'Actividad Navideña Arakado',
  '2026-12-20 11:00:00-05',
  'Fundo Las Tres Marías',
  'https://maps.app.goo.gl/bC6KFBjzfiRq76BN7',
  '935633409',
  'Jacques Keith Araca Barahona',
  '/yape-qr-navidad.png'
)
-- Cuando exista la migración con los datos reales, esa fila manda.
on conflict do nothing;
