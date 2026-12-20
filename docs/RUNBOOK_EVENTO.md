# Runbook operativo — Actividad Navideña Arakado

La preparación de infraestructura, despliegue y apertura de ventas se ejecuta
primero desde [RUNBOOK_PRODUCCION.md](./RUNBOOK_PRODUCCION.md).

Vocabulario (US-029): se venden Chuletada, Papa rellena y Torta; cada pedido
tiene un solo QR. El personal de entrega ve `ENTREGAR` (con la lista completa, hasta
tocar «Siguiente»: escanear ya marca el pedido, así que se entrega todo en ese momento) o
`NO ENTREGAR` (con motivo y hora original). Las rutas y tablas conservan los
nombres `/puerta`, `/v/<uuid>` y `entradas`. Los textos de este documento que
hablan de «puerta» o «guardia» se leen como punto de entrega y personal de entrega.

Este documento se completa con nombres, hora, lugar, responsables y teléfonos
reales antes de la prueba presencial. No escribir contraseñas, claves de API ni
el `service_role` aquí.

## Responsables y datos por confirmar

| Dato | Valor |
|---|---|
| Hora de apertura del punto de entrega | Pendiente |
| Fecha y hora del evento | domingo 20 de diciembre de 2026, 11:00 a. m. (America/Lima) |
| Lugar | [Fundo Las Tres Marías](https://maps.app.goo.gl/bC6KFBjzfiRq76BN7) |
| Ubicación del punto de entrega dentro del fundo | Pendiente |
| Organizador / teléfono | Pendiente |
| Responsable técnico / teléfono | Pendiente |
| Persona de entrega por dispositivo | Pendiente |
| Número de puntos de entrega | Pendiente |

## Prueba presencial — el día previo al evento

Registrar modelo, navegador y versión de cada celular. Ejecutar con la misma luz,
posición y conectividad que habrá durante el evento.

- [ ] El organizador inicia sesión, revisa un comprobante y confirma el pago sin ayuda.
- [ ] El correo de esa compra llega y muestra un solo QR con la lista del pedido.
- [ ] Cada persona de entrega abre `/puerta`, ingresa el PIN y permite cámara.
- [ ] La PWA se instala en cada celular; en iPhone se practica “Agregar a inicio”.
- [ ] Cámara trasera, enfoque, linterna disponible y Wake Lock se verifican.
- [ ] Dos celulares escanean el mismo vale a la vez: uno muestra `ENTREGAR` y el otro `NO ENTREGAR` con la hora original.
- [ ] En modo avión se abre el shell precargado, se escanea y queda en cola.
- [ ] Al recuperar señal, la cola se sincroniza y la base refleja `usado = true`.
- [ ] La búsqueda por comprador funciona online y degradada sin exponer PII completa.
- [ ] Se repite RLS con la anon key en todas las tablas (incluidas `productos` y `registro_items`) y devuelve cero datos.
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

- [ ] Confirmar datos finales de `evento`, topes por producto y hora de expiración de la sesión de entrega.
- [ ] Ingresar el PIN en cada celular la noche anterior o el mismo día: la sesión de entrega dura 48 horas desde el ingreso.
- [ ] Confirmar que no queden pagos legítimos en `pendiente`.
- [ ] Confirmar que la cola de correo no tenga errores pendientes.
- [ ] Exportar el CSV y conservarlo en un lugar seguro del organizador.
- [ ] Abrir el escáner en cada celular con red para renovar la precarga.
- [ ] Cargar celulares y power banks al 100%; preparar cables y linternas de clip.
- [ ] Entregar el PIN a los guardias por un canal acordado, no por este documento.
- [ ] Verificar accesos de emergencia a Vercel, Supabase y al proveedor de correo activo.

## Apertura de puertas

1. El organizador mantiene `/admin` abierto para compras de última hora.
2. El personal de entrega mantiene `/puerta/escaner` abierta y confirman “En línea”.
3. Hacer un escaneo de control; anular esa entrada de prueba si corresponde.
4. Dividir filas y dispositivos según el número de puertas confirmado.

## Venta en caja — `/caja`

- [ ] Abrir `/caja` en el celular del vendedor e ingresar el PIN de entrega. Necesita
      internet.
- [ ] Tocar los productos, escribir una nota si hace falta («sin ají») y tocar **Efectivo** o
      **Yape**. Con Yape, el cliente escanea el QR de la pantalla; comprobar el yapeo.
- [ ] Tocar **Pago recibido** y decirle al cliente su número de venta.
- [ ] Para entregar, buscar ese número en «Por recoger», bajo la cámara del escáner, y
      tocar **Entregar**. La lista se actualiza sola cada 15 segundos. También se puede
      desde «Por entregar» en `/caja`.
- [ ] Si falla la conexión, volver a tocar **Pago recibido**: no se duplica. Si se tocó
      «Volver», mirar «Por entregar» antes de cobrar otra vez.
- [ ] Un error se corrige con **Anular** y una venta nueva.
- [ ] «Quedan» incluye lo pedido en la web aunque falte validarlo. «Agotado según el
      sistema» no impide vender: manda la comida que hay.
- [ ] Al cierre, comparar el efectivo y los yapeos con los totales de `/caja` o del panel.

## Contingencias

| Situación | Acción inmediata | Escalamiento |
|---|---|---|
| QR no lee | Limpiar lente, mejorar luz y usar búsqueda manual | Cambiar de dispositivo |
| Vale ya entregado (`NO ENTREGAR`) | Verificar hora mostrada y preguntar al comprador | Organizador decide; no reactivar en el punto de entrega |
| Sin red | Continuar en modo degradado sin cerrar la pestaña | Mover un dispositivo a zona con señal para sincronizar |
| Cámara falla | Recargar una vez y revisar permiso | Búsqueda manual; usar celular de reserva |
| Correo no llegó | Buscar comprador y reenviar desde admin | Entregar vales solo tras verificar pago |
| Pago pendiente | Organizador revisa comprobante y monto | Guardia no confirma pagos |
| Muchos pedidos web falsos (agotan papas o tortas) | Rechazarlos en `/admin`: se liberan sus porciones | Responsable técnico repone el límite de compras por conexión, retirado el 20/12/2026 |
| Servicio caído | Mantener cola offline y búsqueda precargada | Responsable técnico revisa Vercel/Supabase |
| Celular sin batería | Conectar power bank | Reasignar fila al dispositivo de reserva |

Nunca borrar vales, compartir claves internas ni marcar QR manualmente desde
SQL durante la operación salvo procedimiento de emergencia dirigido por el
responsable técnico.

## Cierre

- [ ] Recuperar conexión en todos los dispositivos y esperar cola vacía.
- [ ] Comparar pedidos pagados y entregados (columna `entregado`) en el CSV final.
- [ ] Exportar respaldo operativo final.
- [ ] Revocar/cambiar el PIN de guardia y cerrar sesiones administrativas.
- [ ] Registrar incidentes, decisiones manuales y pendientes de soporte.

## Página pública después del evento (US-028)

El arte oficial de Open Championship ya no se usa; el diseño de la portada de cierre
de este evento está pendiente. Funcionalmente, desde el día siguiente a
`evento.fecha` en America/Lima, la portada muestra el
agradecimiento y el contacto de `EMAIL_REPLY_TO` (respaldo:
`admin@illapasystems.com`). Se retiran formulario y datos Yape, y la API rechaza
compras nuevas con 409. No requiere migraciones ni cambiar variables para cerrar.

Las URL `/v/[token]` conservan el vale y su QR como consulta histórica, con aviso de
evento finalizado y sin modificar `usado` ni `anulada`. El admin sigue disponible
para resolver pendientes. Completar la sincronización de puerta según el cierre
operativo anterior; la portada de cierre no sustituye ese procedimiento.

Fotos y resultados no se publican hasta contar con enlaces confirmados del
organizador; no hay botones vacíos ni anuncios de una próxima edición.

Verificación local aislada: con Supabase y credenciales locales, ejecutar
`npx playwright test --config=playwright.cierre.config.ts`. Esta suite cambia
la fecha del evento local y la restaura al terminar; no ejecutarla a la vez que
las pruebas de compra. Usa Mailpit y nunca se ejecuta contra producción.
