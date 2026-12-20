# SDD US-029 — Venta de productos con vales QR

## Objetivo

Reutilizar el sistema para un evento de comida. En vez de una entrada de precio
único, el comprador arma un pedido con productos de precio fijo y recibe un solo
vale QR, que se canjea una vez y entrega todo el pedido.

| Producto | Precio |
|---|---|
| Chuletada | S/ 20.00 |
| Papa rellena | S/ 8.00 |
| Torta | S/ 5.00 |

## Decisiones

- **Mismo repositorio, proyecto Vercel y base** (decisión de Edson, 19/12/2026).
  El dominio de Open Championship se retira, así que sus QR dejan de resolver.
- **Un solo QR por pedido** (decisión de Edson, 19/12/2026, que reemplaza el primer
  diseño de un QR por porción): todo se entrega en el mismo lugar. Escanear marca el
  pedido completo, así que no hay entregas parciales. Por eso `ENTREGAR` no se
  cierra solo: la lista queda en pantalla hasta tocar «Siguiente». El contenido sale
  de `registro_items`, de modo que corregir un pedido no cambia su QR; una vez
  entregado ya no se corrige.
- **Los productos son datos.** Nombre, precio, orden y tope viven en
  `productos`; cambiar el menú no exige tocar código.
- **El precio se congela en el pedido.** `registro_items` guarda nombre y precio
  al comprar; un cambio posterior no altera pedidos existentes.
- **El tope pasa del evento al producto** (`stock_maximo`, `null` = sin tope).
  Cuentan los pedidos pagados y *todos* los pendientes, no solo los de los
  últimos 15 minutos: quien adjuntó su comprobante ya pagó y no se le puede vender
  su porción a otro. Rechazar el pedido libera las porciones.
- **Funciones de Vercel en São Paulo (`gru1`).** La base está en `sa-east-1` y el
  tráfico de Perú ya entra por `gru1`; antes cada consulta cruzaba a Washington
  (`iad1`). Se fija en `vercel.json` y aplica en el siguiente despliegue.
- **Máximo 20 porciones por pedido**, el mismo límite que ya tenía la compra.
- La tabla `entradas`, la ruta `/v/<uuid>` y el resultado interno `admitido`
  conservan su nombre. En pantalla se habla de «vales» y «ENTREGAR».

## Datos — migración 0017

1. **Elimina de forma irreversible los datos del evento anterior** (decisión de
   Edson, 19/12/2026): compras, comprobantes, entradas, envíos, intentos y la fila
   `evento`. Así ningún QR viejo se puede canjear por comida. Se conservan los
   usuarios administradores. Las imágenes del bucket se vacían aparte, desde el
   panel de Supabase, porque Storage no permite borrarlas por SQL.
2. Crea `productos` y `registro_items`, con RLS activa y sin policies.
3. `evento` pierde `precio_unitario` y `aforo_maximo`, y gana `mapa_url` (opcional,
   solo `https://`) para el enlace «Cómo llegar».
4. `registros`: `cantidad_personas` pasa a `cantidad_total`; `monto_esperado` deja
   de ser calculado y lo fijan las funciones; salen `precio_unitario` y
   `nombres_personas`.
5. `entradas`: sale `nombre_persona` y un índice único permite un solo vale vigente
   por pedido.
6. Funciones: `crear_registro`, `confirmar_registros`, `ajustar_compra_pagada`
   (reemplaza a `ajustar_cantidad_pagada`), `marcar_entrada`,
   `resumen_productos` y `buscar_registros`.

Tras la 0017 no hay fila `evento`: la portada muestra «Venta aún no disponible» y
la API no registra compras. La fila del evento nuevo va en una migración posterior,
cuando esté confirmado el Yape.

## Seguridad

- El total se calcula en el servidor con los precios de la base; el cliente solo
  envía identificadores y cantidades. La función SQL lo vuelve a comprobar.
- `crear_registro` y `ajustar_compra_pagada` se serializan con el bloqueo de la
  fila `evento`, de modo que dos compras simultáneas no superan el tope.
- La vista de entrega sigue sin recibir email ni celular completo.
- **La compra web no tiene rate limit por IP** (decisión de Edson, 20/12/2026). Antes
  eran 5 por hora, y en el evento muchas personas comparten el mismo wifi: la sexta
  quedaba bloqueada, quizá después de yapear. Riesgo aceptado: un bot puede crear
  pedidos falsos que ocupan porciones hasta que se rechacen en `/admin`. Reenvío
  (5 por hora por IP y 3 por correo) y PIN conservan su límite.

## Interfaz

- **Compra:** tarjeta por producto con su precio y selector de cantidad.
- **Panel:** porciones por preparar, entregadas y por validar de cada producto;
  detalle del pedido y edición por producto; CSV con una columna por producto.
- **Entrega:** `ENTREGAR` + lista del pedido, o `NO ENTREGAR` + motivo y hora original.
- **Búsqueda (panel y entrega):** ignora tildes y mayúsculas y acepta las palabras
  en cualquier orden. La regla vive en `src/lib/busqueda.ts`; en línea, la entrega
  la aplica en SQL con `buscar_registros`. Si cambia una, cambia la otra.
- **Correo, WhatsApp y `/v/<uuid>`:** muestran el pedido completo con su QR.
- **Diseño** (19/12/2026): paleta del banner de la actividad — crema, rojo, verde
  pino, celeste nieve y amarillo — definida como variables en `globals.css`.
  Guirnalda, copos y colina son SVG propios en `public/`. El título toma el nombre
  de la fila `evento` (`TituloEvento`). El escáner conserva fondo oscuro y los
  avisos verde/rojo a pantalla completa para leerse a distancia. El vale mantiene
  el QR negro sobre blanco. El banner de Open Championship deja de usarse.

## Verificación

- Migración aplicada sobre datos existentes y también desde cero.
- `anon` no lee ninguna tabla ni ejecuta las funciones.
- E2E de compra, panel, correo, entrega y cierre con relectura desde la base.
- `npm run typecheck`, `npm run lint`, `npm run build`.
