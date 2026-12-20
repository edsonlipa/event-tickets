-- Porciones disponibles en total, indicadas por Edson el 20/12/2026. El tope cuenta
-- los pedidos pagados y los pendientes. La Chuletada sigue sin tope.
update public.productos set stock_maximo = 40 where nombre = 'Papa rellena';
update public.productos set stock_maximo = 36 where nombre = 'Torta';
