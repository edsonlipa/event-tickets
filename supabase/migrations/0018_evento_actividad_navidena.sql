-- Datos reales de la Actividad Navideña Arakado, confirmados por Edson el
-- 19/12/2026. La 0017 dejó `evento` vacío; admite una sola fila.
insert into public.evento (nombre, fecha, lugar, mapa_url, yape_numero, yape_titular, yape_qr_url)
values (
  'Actividad Navideña Arakado',
  '2026-12-20 11:00:00-05'::timestamptz,
  'Fundo Las Tres Marías',
  'https://maps.app.goo.gl/bC6KFBjzfiRq76BN7',
  '964197335',
  'Joyce Alessandra Valdivia Paredes',
  '/yape-qr.png'
);
