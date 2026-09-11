# Runbook operativo — evento 6 de septiembre de 2026

La preparación de infraestructura, despliegue y apertura de ventas se ejecuta
primero desde [RUNBOOK_PRODUCCION.md](./RUNBOOK_PRODUCCION.md).

Este documento se completa con nombres, hora, lugar, responsables y teléfonos
reales antes de la prueba presencial. No escribir contraseñas, claves de API ni
el `service_role` aquí.

## Responsables y datos por confirmar

| Dato | Valor |
|---|---|
| Hora de apertura de puertas | Pendiente |
| Hora del evento | 9:00 a. m. |
| Lugar y puerta(s) | Palacio del Deporte José Luis Bustamante y Rivero, Arequipa; puertas pendientes |
| Organizador / teléfono | Pendiente |
| Responsable técnico / teléfono | Pendiente |
| Guardia por dispositivo | Pendiente |
| Número de puertas | Pendiente |

## Prueba presencial — sábado 5

Registrar modelo, navegador y versión de cada celular. Ejecutar con la misma luz,
posición y conectividad que habrá durante el evento.

- [ ] El organizador inicia sesión, revisa un comprobante y confirma el pago sin ayuda.
- [ ] El correo de esa compra llega y muestra todos los QR.
- [ ] Cada guardia abre `/puerta`, ingresa el PIN y permite cámara.
- [ ] La PWA se instala en cada celular; en iPhone se practica “Agregar a inicio”.
- [ ] Cámara trasera, enfoque, linterna disponible y Wake Lock se verifican.
- [ ] Dos celulares escanean el mismo QR a la vez: uno admite y otro muestra usado.
- [ ] En modo avión se abre el shell precargado, se escanea y queda en cola.
- [ ] Al recuperar señal, la cola se sincroniza y la base refleja `usado = true`.
- [ ] La búsqueda por nombre funciona online y degradada sin exponer PII completa.
- [ ] Se repite RLS con la anon key en todas las tablas y devuelve cero datos.
- [ ] Se cronometra una muestra de 10 accesos y se anota promedio y máximo.

### Evidencia

| Métrica | Resultado |
|---|---|
| Dispositivos probados | Pendiente |
| Tiempo promedio por persona | Pendiente |
| Tiempo máximo | Pendiente |
| Calidad de señal por puerta | Pendiente |
| Incidentes y correcciones | Pendiente |
| Aprobación organizador/guardias | Pendiente |

## Noche anterior

- [ ] Confirmar datos finales de `evento`, aforo y hora de expiración del guardia.
- [ ] Confirmar que no queden pagos legítimos en `pendiente`.
- [ ] Confirmar que la cola de correo no tenga errores pendientes.
- [ ] Exportar el CSV y conservarlo en un lugar seguro del organizador.
- [ ] Abrir el escáner en cada celular con red para renovar la precarga.
- [ ] Cargar celulares y power banks al 100%; preparar cables y linternas de clip.
- [ ] Entregar el PIN a los guardias por un canal acordado, no por este documento.
- [ ] Verificar accesos de emergencia a Vercel, Supabase y al proveedor de correo activo.

## Apertura de puertas

1. El organizador mantiene `/admin` abierto para compras de última hora.
2. Los guardias mantienen `/puerta/escaner` abierta y confirman “En línea”.
3. Hacer un escaneo de control; anular esa entrada de prueba si corresponde.
4. Dividir filas y dispositivos según el número de puertas confirmado.

## Contingencias

| Situación | Acción inmediata | Escalamiento |
|---|---|---|
| QR no lee | Limpiar lente, mejorar luz y usar búsqueda manual | Cambiar de dispositivo |
| QR ya usado | Verificar hora mostrada y documento del comprador | Organizador decide; no reactivar en puerta |
| Sin red | Continuar en modo degradado sin cerrar la pestaña | Mover un dispositivo a zona con señal para sincronizar |
| Cámara falla | Recargar una vez y revisar permiso | Búsqueda manual; usar celular de reserva |
| Correo no llegó | Buscar comprador y reenviar desde admin | Entregar QR solo tras verificar pago |
| Pago pendiente | Organizador revisa comprobante y monto | Guardia no confirma pagos |
| Servicio caído | Mantener cola offline y búsqueda precargada | Responsable técnico revisa Vercel/Supabase |
| Celular sin batería | Conectar power bank | Reasignar fila al dispositivo de reserva |

Nunca borrar entradas, compartir claves internas ni marcar QR manualmente desde
SQL durante la operación salvo procedimiento de emergencia dirigido por el
responsable técnico.

## Cierre

- [ ] Recuperar conexión en todos los dispositivos y esperar cola vacía.
- [ ] Comparar entradas activas, usadas y anuladas en el CSV final.
- [ ] Exportar respaldo operativo final.
- [ ] Revocar/cambiar el PIN de guardia y cerrar sesiones administrativas.
- [ ] Registrar incidentes, decisiones manuales y pendientes de soporte.

## Página pública después del evento (US-028)

Desde el día siguiente a `evento.fecha` en America/Lima, la portada muestra el
agradecimiento con el arte oficial y el contacto de `EMAIL_REPLY_TO` (respaldo:
`arakado@illapasystems.com`). Se retiran formulario y datos Yape, y la API rechaza
compras nuevas con 409. No requiere migraciones ni cambiar variables para cerrar.

Las URL `/v/[token]` conservan su arte y QR como consulta histórica, con aviso de
evento finalizado y sin modificar `usado` ni `anulada`. El admin sigue disponible
para resolver pendientes. Completar la sincronización de puerta según el cierre
operativo anterior; la portada de cierre no sustituye ese procedimiento.

Fotos y resultados no se publican hasta contar con enlaces confirmados del
organizador; no hay botones vacíos ni anuncios de una próxima edición.

Verificación local aislada: con Supabase y credenciales locales, ejecutar
`npx playwright test --config=playwright.cierre.config.ts`. Esta suite cambia
la fecha del evento local y la restaura al terminar; no ejecutarla a la vez que
las pruebas de compra. Usa Mailpit y nunca se ejecuta contra producción.
