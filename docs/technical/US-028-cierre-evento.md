# US-028 — Recuerdo y cierre del evento

## Alcance y decisión (10/09/2026)
El usuario aprobó la opción 2: portada de agradecimiento con arte oficial y
contacto, sin enlaces a fotos/resultados hasta recibir destinos reales. La fecha,
el nombre y el lugar siguen viniendo de `evento`.

Como no existe fecha de fin, se considera finalizado desde el día siguiente al
`evento.fecha`, comparando días en America/Lima. No cerrar a la hora de inicio.
Una función compartida determina el cierre en portada, entrada pública y API.

## Comportamiento y seguridad
- Portada dinámica: banner, agradecimiento, fecha/lugar, venta cerrada y mailto al
  soporte configurado; no formulario ni datos Yape en la respuesta de cierre.
- POST /api/registros consulta el evento antes de leer archivos y devuelve 409
  tras el cierre, sin registros, Storage ni correo. Antes del cierre conserva
  validación, rate limit y flujo de compra.
- /v/[token] conserva arte/QR y estados históricos, con aviso de evento finalizado
  antes del arte. Nunca consume ni anula entradas al consultarlas.
- Reenvío conserva autoservicio; su enlace de retorno dice «Volver al evento».
- Sin migraciones ni cambios en administración, RLS, correo o sincronización de puerta.

## Verificación
Unitarias del límite de medianoche en Perú, antes/durante/después y otras zonas.
E2E local de portada móvil/escritorio con recarga, API cerrada sin escrituras y
entrada histórica con relectura del estado. Ejecutar typecheck, lint y build.
No publicar enlaces ficticios ni prometer material que no está disponible.

## Resultado
Aprobaron 4 unitarias de fecha, typecheck, lint y build. La suite aislada
`playwright.cierre.config.ts` aprobó 3 E2E: recarga responsive (390/1280 px),
rechazo API sin escrituras y consulta de QR sin mutación con relectura. Se revisó
la captura móvil; la fecha local de prueba se restauró al terminar. Sin despliegue.
