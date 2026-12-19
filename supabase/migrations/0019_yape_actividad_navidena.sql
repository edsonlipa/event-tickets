-- Nuevo destinatario de los pagos, indicado por Edson el 19/12/2026. El nombre es el
-- que muestra su QR de Yape. El archivo es nuevo para no mezclar número y QR de
-- personas distintas mientras se publica.
update public.evento
   set yape_numero = '935633409',
       yape_titular = 'Jacques Keith Araca Barahona',
       yape_qr_url = '/yape-qr-navidad.png'
 where nombre = 'Actividad Navideña Arakado';
