# Runbook de salida a producción

> **Vigente: Actividad Navideña Arakado (US-029).** Esta sección va primero. Desde
> «Estado de la salida» hacia abajo el documento describe la salida de II OPEN
> CHAMPIONSHIP (6 de septiembre de 2026) y queda como antecedente: sus datos,
> evidencias y casillas ya marcadas no aplican al evento nuevo. Donde un paso
> antiguo coincida con uno de esta sección, vale el de esta sección.

## Salida de US-029

Ni `supabase db push` ni el merge a `main` se ejecutan sin autorización explícita
de Edson. Los comandos de base remota los corre él en su terminal. Estado de cada
casilla: pendiente hasta que alguien registre aquí la evidencia.

### Datos por confirmar antes de abrir ventas

- [x] Fecha y hora del evento: domingo 20 de diciembre de 2026, 11:00 a. m. (America/Lima).
- [x] Lugar: Fundo Las Tres Marías (https://maps.app.goo.gl/bC6KFBjzfiRq76BN7).
- [x] Quién recibe el Yape (indicado por Edson: 935633409, Jacques Keith Araca Barahona): número, titular y QR
      (`public/yape-qr-navidad.png`). Cambiado en producción el 19/12/2026 y releído. Escanear
      el QR con Yape y comprobar que coincide con número y titular.
- [x] Dirección del sitio: `https://event-tickets-inky.vercel.app`.
- [x] Topes solo en la página de compra (Edson, 20/12/2026): Papa rellena 40, Torta 36; Chuletada sin tope.
      Se cambian en `TOPES_WEB` (`src/lib/pedido.ts`) y requieren volver a desplegar.
- [x] Un solo vale QR por pedido (decisión de Edson, 19/12/2026).

### Pasos, en este orden

1. [x] **Datos de ventas anteriores.** Edson pidió eliminarlos el 19/12/2026 y ya
       no existen en producción. Texto original: **respaldo de contabilidad.** Si se quiere conservar la del evento anterior,
       descargar antes el CSV desde `/admin`. La migración 0017 borra de forma
       **irreversible** compras, comprobantes, entradas, envíos, intentos y la fila
       `evento`; no hay deshacer.
2. [x] (19/12/2026, 0 archivos) **Vaciar el bucket `comprobantes`** desde el panel de Supabase (Storage).
       La 0017 no puede borrar archivos por SQL. No eliminar el bucket: debe seguir
       existiendo y privado.
3. [x] (19/12/2026) **Aplicar la 0017** en la base de producción, con autorización de Edson.
       Comprobar después: existen `productos` (Chuletada S/20, Papa rellena S/8,
       Torta S/5) y `registro_items`; no queda fila `evento`; los usuarios
       administradores siguen; con la anon key ninguna tabla devuelve datos.
4. [x] (19/12/2026, migración 0018) **Cargar el evento nuevo** con una migración con los datos reales ya
       confirmados. Es `supabase/migrations/0018_evento_actividad_navidena.sql`;
       fila `evento` releída en producción.
5. [ ] **Dirección del sitio.** Se usa `https://event-tickets-inky.vercel.app` (decisión de
       Edson, 19/12/2026: evita esperar un DNS nuevo). Poner en Vercel, entorno
       Production, `NEXT_PUBLIC_SITE_URL=https://event-tickets-inky.vercel.app` sin barra
       final, **antes del despliegue**: la variable se incrusta al compilar y los QR
       se construyen con ella. No cambiarla después de confirmar la primera compra:
       el escáner rechaza los QR de otro origen. Revisar que `EMAIL_FROM` no nombre
       el evento anterior. El merge a `main` dispara el despliegue y requiere
       autorización de Edson. El dominio de Open Championship se puede retirar
       cuando se quiera.
6. [ ] **Compra de prueba real** con Yape y un correo autorizado: elegir los tres
       productos, adjuntar comprobante, confirmar desde `/admin`, recibir el correo
       y abrir cada `/v/<token>` (ver no consume). Releer el estado en la base.
7. [ ] **Escaneo en dos celulares** reales, sobre HTTPS: un vale nuevo muestra
       `ENTREGAR` y la lista del pedido; el mismo vale escaneado en ambos a la vez da un
       solo `ENTREGAR` y un `NO ENTREGAR` con la hora original; probar modo avión.
8. [ ] **Un QR del evento anterior** ya no canjea nada.
9. [ ] Edson aprueba abrir ventas.

Si la 0017 o la carga del evento fallan a medias, no reintentar a ciegas: detener,
registrar el error y decidir con Edson.


---

> Antecedente: II OPEN CHAMPIONSHIP — 6 de septiembre de 2026, 9:00 a. m.
>
> Este documento no contiene contraseñas, tokens, PIN, `service_role` ni otros
> secretos. Los valores sensibles se guardan únicamente en Supabase, Vercel y el
> proveedor de correo. Ningún comando `--linked`, `db push` o reset remoto se
> ejecuta sin autorización explícita.

## Estado de la salida

| Fase | Estado | Evidencia / responsable |
|---|---|---|
| Proyecto Supabase de producción | Confirmado | Ref `lqzbqozbuvtafegzlhgc`; proyecto creado vacío |
| Migraciones `0001`–`0013` | Confirmado | Dry-run revisado y `db push` finalizado correctamente |
| RLS y Storage privado | Confirmado | anon lee cero, insert bloqueado con 42501, bucket privado |
| Usuario administrador | Confirmado | `arakado@illapa.pe`, rol `admin`; no registrar contraseña aquí |
| Cuenta Vercel y repositorio GitHub | Confirmado | Confirmado por el operador el 1 de septiembre de 2026 |
| Proyecto y variables Vercel | Confirmado | Implícito en la compra E2E correcta del 2 de septiembre de 2026 |
| Dominio `openchampionship.illapa.pe` | Confirmado | Validado en Mac y iPhone el 2 de septiembre de 2026; reemplaza a `openchampionship.illapasystems.com` |
| Correo real y cron | Parcial | Correo confirmado en la compra E2E; el cron aún no se ejecuta con Bearer |
| Compra E2E en producción | Confirmado | Registro, comprobante, confirmación desde admin y correo con QR; Mac y iPhone, 2 de septiembre de 2026 |
| Puerta en dos celulares | Pendiente | |
| Aprobación para abrir ventas | Pendiente | |

## 1. Datos confirmados

| Dato | Valor |
|---|---|
| Evento | II OPEN CHAMPIONSHIP |
| Fecha y hora | 6 de septiembre de 2026, 9:00 a. m. (`America/Lima`) |
| Lugar | Palacio del Deporte José Luis Bustamante y Rivero, Arequipa |
| Precio | S/15.00 por entrada |
| Aforo máximo | Sin límite configurado (`null`) |
| Yape | 964197335 |
| Titular | Joyce Alessandra Valdivia Paredes |
| QR Yape | `public/yape-qr.png` |
| Sitio | `https://openchampionship.illapa.pe` |

Antes de continuar, escanear el QR con Yape y confirmar que muestra el número y
titular indicados. Si no coincide, **no abrir ventas**.

## 2. Preparación y responsables

- [ ] Definir responsable de Supabase.
- [ ] Definir responsable de Vercel y DNS.
- [ ] Definir responsable del correo.
- [ ] Definir responsable técnico durante el evento y teléfono de emergencia.
- [ ] Confirmar acceso de emergencia a las tres plataformas.
- [ ] Confirmar que `main` contiene los commits aprobados y el worktree no tiene
      cambios de aplicación pendientes.
- [ ] Registrar aquí el commit desplegado: `________________`.

## 3. Supabase de producción

### Creación y configuración

- [x] Crear o identificar el proyecto de producción en la región adecuada.
- [ ] Guardar URL, anon key y `service_role` en el gestor de secretos; nunca en Git.
- [ ] Desactivar el registro público por email.
- [x] Aplicar en orden las migraciones `0001`–`0013` mediante un procedimiento
      revisado. No ejecutar reset remoto.
- [x] Comprobar que existe una sola fila en `evento` y coincide con la sección 1.
- [x] Confirmar que el bucket `comprobantes` existe y es privado.
- [x] Crear el usuario administrador y asignar
      `app_metadata.role = "admin"` desde una herramienta administrativa.

### Prueba de seguridad obligatoria

- [x] Con la anon key, intentar leer `evento`, `registros`, `comprobantes`,
      `entradas`, `email_envios`, `intentos_pin` y `rate_limit_eventos`.
- [x] Confirmar que ninguna tabla devuelve datos.
- [x] Confirmar que `anon` no puede insertar (`42501`, policy RLS).
- [ ] Confirmar que `anon` no puede actualizar/borrar y que `authenticated` no
      puede leer ni escribir tablas de negocio.
- [ ] Confirmar que un comprobante no tiene URL pública.
- [ ] Desde admin, confirmar que la URL firmada del comprobante expira.

Si cualquier prueba RLS o de Storage falla: **NO-GO**.

## 4. Variables de producción en Vercel

Configurar para Production y Preview solo cuando corresponda. No copiar valores
locales de Mailpit ni secretos en variables `NEXT_PUBLIC_*`.

```env
NEXT_PUBLIC_SITE_URL=https://openchampionship.illapa.pe
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=

EMAIL_SENDING_PROVIDER=
EMAIL_FROM="Entradas <no-reply@illapasystems.com>"
EMAIL_REPLY_TO=

SMTP_HOST=
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=
SMTP_PASS=
RESEND_API_KEY=

CRON_SECRET=
GUARDIA_PIN=
SESSION_SECRET=
```

- [ ] Elegir un solo proveedor activo: `nodemailer` o `resend`.
- [ ] Usar un `CRON_SECRET` aleatorio e independiente.
- [ ] Usar un `SESSION_SECRET` aleatorio de al menos 32 bytes.
- [ ] Configurar un PIN de puerta de seis dígitos por canal privado.
- [ ] Confirmar que ningún secreto aparece en logs, HTML o bundle del navegador.

## 5. Vercel y dominio

- [ ] Importar el repositorio y seleccionar `main` como rama de producción.
- [ ] Confirmar framework Next.js y comando `npm run build`.
- [ ] Cargar las variables de la sección 4.
- [ ] Desplegar primero en la URL temporal de Vercel.
- [ ] Abrir `/`, `/admin/login`, `/puerta` y `/reenviar` sin errores 5xx.
- [x] Agregar `openchampionship.illapa.pe` al proyecto Vercel.
- [ ] Copiar desde Vercel el destino CNAME específico recomendado para el proyecto;
      no asumir un valor genérico si el panel muestra otro.
- [ ] En Namecheap → Domain List → Manage → Advanced DNS, comprobar que no
      exista otro registro con el host `openchampionship`.
- [ ] En Host Records crear: tipo `CNAME Record`, host `openchampionship`, valor
      exacto de Vercel y TTL `Automatic`. Namecheap agrega el dominio al host;
      no escribir `openchampionship.illapa.pe` en el campo Host.
- [ ] Volver a Vercel y esperar estado de dominio válido.
- [ ] Esperar certificado HTTPS válido.
- [ ] Confirmar que HTTP redirige a HTTPS y que
      `NEXT_PUBLIC_SITE_URL` coincide exactamente con el dominio final.
- [x] Ejecutar `dig CNAME openchampionship.illapa.pe +short` y guardar la
      evidencia del destino resuelto.

No emitir entradas reales mientras el dominio final no esté activo: los QR se
construyen con `NEXT_PUBLIC_SITE_URL`.

## 6. Correo y cron

- [x] Confirmar `EMAIL_REPLY_TO` definitivo: `admin@illapasystems.com`.
- [x] Si se usa Zoho, verificar alias remitente, contraseña de aplicación y TLS.
- [ ] Si se usa Resend, confirmar dominio verificado y API key de producción.
- [x] Registrar una compra controlada con un correo real autorizado.
- [x] Verificar que llega la confirmación de registro inicial.
- [x] Confirmar pago desde admin y recibir el correo con todos los QR.
- [x] Verificar asunto, remitente, Reply-To, imágenes CID y enlaces HTTPS.
- [x] Repetir recepción en Gmail y Outlook. iCloud fue excluido por decisión del producto; Outlook llegó a no deseado y el riesgo fue aceptado.
- [ ] Ejecutar el cron con autorización Bearer correcta y confirmar auditoría.
- [ ] Confirmar que la respuesta incluye `procesados`, `enviados`, `fallidos` y
      `pendientesRestantes`, sin direcciones ni errores del proveedor.
- [ ] Confirmar que un fallo de correo no revierte el estado del pago.

Si el correo no llega a la matriz aprobada, las ventas pueden abrirse solo con una
decisión explícita del organizador y con búsqueda/entrega manual preparada.

## 7. E2E de compra en producción

Usar un pago Yape real controlado. No usar destinatarios `example.test`.

- [ ] Confirmar que el evento muestra 6 de septiembre de 2026, 9:00 a. m., aun
      si el dispositivo está configurado temporalmente en otra zona horaria.
- [ ] Descargar el CSV y verificar `created_at` en ISO y `created_at_peru` con la
      fecha y hora operativa de Perú.

- [x] Completar datos y cantidad en el paso 1 desde un celular.
- [x] Confirmar resumen, total, QR, número y titular Yape.
- [x] Adjuntar la imagen del comprobante y confirmar el monto automático.
- [x] Verificar la confirmación de registro y el estado `pendiente` en admin.
- [ ] Verificar comprobante mediante URL firmada.
- [x] Confirmar pago y releer el estado desde la base.
- [ ] Recibir las entradas y abrir cada `/v/<token>`.
- [ ] Confirmar que ver una entrada no la consume.
- [ ] Reenviar entradas desde admin y mediante autoservicio.
- [ ] Confirmar visualmente que el comprobante corresponde al pago y no fue reutilizado.
- [ ] Rechazar o anular la compra controlada según decisión del organizador.

## 8. Puerta y dispositivos

- [ ] Probar `/puerta` únicamente sobre HTTPS.
- [ ] Ingresar el PIN en iPhone/Chrome y Android/Chrome.
- [ ] Confirmar cámara trasera, permiso, enfoque y escaneo.
- [ ] Validar el mismo QR simultáneamente en dos celulares: un solo admitido.
- [ ] Confirmar pantalla verde para admitido y roja para usado/anulado.
- [ ] Probar búsqueda sin mostrar email o celular completo.
- [ ] Precargar, activar modo avión, escanear y sincronizar al recuperar señal.
- [ ] Escanear un QR nuevo: comprobar `PASA`, nombre y hora peruana; releer
      `usado_at` en Supabase y confirmar que coincide.
- [ ] Escanear el mismo QR otra vez: comprobar `NO PASA`, nombre, “Entrada ya
      utilizada” y exactamente la misma hora del primer ingreso.
- [ ] Instalar la PWA o agregarla a inicio en cada dispositivo operativo.

La aceptación detallada continúa en [RUNBOOK_EVENTO.md](./RUNBOOK_EVENTO.md).

## 9. Go / No-Go para abrir ventas

### GO exige

- [ ] Build de producción saludable y dominio HTTPS activo.
- [ ] Migraciones completas y fila `evento` verificada.
- [ ] RLS deny-all y bucket privado comprobados en producción.
- [ ] Compra, comprobante, admin y generación de QR aprobados.
- [ ] Al menos un proveedor de correo real operativo.
- [ ] Cuenta admin y accesos de emergencia disponibles.
- [ ] Organizador aprueba explícitamente abrir ventas.

### NO-GO inmediato

- Exposición de PII, `service_role` o comprobantes.
- QR con dominio incorrecto o consumo no atómico.
- Precio, Yape, fecha o lugar incorrectos.
- Compra que no aparece en admin o confirmación que duplica entradas.
- Imposibilidad de recuperar acceso administrativo.

## 10. Rollback y respuesta inicial

Si aparece un defecto crítico después del despliegue:

1. Detener la difusión del enlace y declarar pausa de ventas.
2. Conservar registros y comprobantes; nunca borrar compras para “reintentar”.
3. Revertir el despliegue en Vercel al último commit aprobado si el defecto es de
   aplicación. No revertir migraciones destructivamente durante la operación.
4. Si el problema es correo, mantener los pagos y usar reintento/admin.
5. Si el problema es puerta, usar búsqueda manual y el CSV seguro.
6. Documentar hora, alcance, compras afectadas y decisión del organizador.

## 11. Cierre de despliegue

| Dato | Valor |
|---|---|
| Commit desplegado | Pendiente |
| URL de producción | Pendiente |
| Fecha/hora del GO | Pendiente |
| Aprobó organizador | Pendiente |
| Aprobó responsable técnico | Pendiente |
| Incidentes conocidos | Pendiente |
