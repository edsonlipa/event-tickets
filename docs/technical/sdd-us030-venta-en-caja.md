# SDD US-030 — Venta en caja

## Objetivo

Vender en el mismo evento a quien llega sin compra previa. El vendedor cobra desde
su celular, sin comprobante que validar, y el cliente recoge con un número corto.

## Decisiones (Edson, 20/12/2026)

- **Tablas propias.** Se probó guardar estas ventas en `registros` y se descartó: un
  pedido web exige comprador, comprobante, correo y vale, y ya se está vendiendo.
- **Nace pagada y por entregar.** La entrega se marca después y una sola vez.
- **No se pide el nombre del cliente.** Solo una nota opcional («sin ají»), que se ve al
  entregar.
- **Número corto:** 1, 2, 3… sin saltos. El cliente recoge con él.
- **El escáner muestra las ventas por recoger**, ordenadas por número.
- **Mismo PIN y sesión de `/puerta`.**
- **Es la misma comida que la web.** La caja avisa si se pasa, pero nunca impide
  vender: quien está ahí ve la comida.
- **Efectivo o Yape**, para cuadrar la caja.

## Datos — migración 0020

`ventas_caja` (`id`, `numero`, `nota`, `medio_pago`, `total`, `created_at`,
`entregada_at`, `entregada_por`, `anulada_at`) y `venta_caja_items`, con nombre y precio
congelados. RLS activa, sin policies; solo `service_role`. No cambia ninguna tabla ni
función de la venta web.

| Función | Uso |
|---|---|
| `registrar_venta_caja(p_id, p_nota, p_medio_pago, p_items, p_total)` | Idempotente por `p_id`. Calcula el total, rechaza si difiere de `p_total` y asigna el número siguiente; registra de una en una con un candado propio |
| `entregar_venta_caja(p_id, p_entregada_por)` | Atómica. Responde como `marcar_entrada`: `admitido`, `ya_usado`, `anulada` o `no_existe` |
| `anular_venta_caja(p_id)` | `false` si no existe o ya estaba anulada |
| `porciones_venta_caja()` | `(producto_id, vendidas)` sin anuladas |
| `totales_venta_caja()` | `(medio_pago, ventas, total)` sin anuladas; siempre dos filas |

## API (sesión de `/puerta`; sin ella, 401 `{error:"No autorizado."}`)

`GET /api/caja` → 200

```json
{
  "productos": [{"id": "uuid", "nombre": "Torta", "precio": 5, "quedan": 36}],
  "totales": {"efectivo": {"ventas": 0, "total": 0}, "yape": {"ventas": 0, "total": 0}},
  "ventas": [{"id": "uuid", "numero": 12, "nota": "sin ají", "medioPago": "efectivo", "total": 13, "createdAt": "ISO", "pedido": "1 Papa rellena · 1 Torta", "estado": "por_entregar"}]
}
```

`quedan` es lo mismo que ofrece la página de compra; `null` sin tope (Chuletada).
`ventas` trae todas las que faltan entregar más las 20 últimas, de mayor a menor
número. `estado` es `por_entregar`, `entregada` o `anulada`.

`POST /api/caja` con `{id, nota?, medioPago, items:[{productoId, cantidad}], total}`
→ 201 `{id, numero, total}`; repetir el mismo `id` responde igual sin duplicar. 400
con datos inválidos, 409 con el mensaje de la base.

`POST /api/caja/<id>/entregar` y `/anular` → 200 `{ok:true}`; 409 con el motivo si ya
estaba entregada o anulada, o si no existe; 400 si el id no es uuid.

## Pantalla `/caja`

1. Un bloque por producto con precio, cantidad y «Quedan N». Con 0 dice «Agotado
   según el sistema» y deja seguir vendiendo. Máximo 20 porciones por venta.
2. Cobro: notas opcionales, total y botones **Efectivo** y **Yape**. No flota sobre el
   contenido.
3. Confirmación con el total en grande; con Yape muestra número, titular y QR del
   evento. Botones «Pago recibido» y «Volver».
4. Al registrar: «Venta n.º N registrada: S/ X. Dale ese número al cliente.»
5. «Por entregar», por orden de llegada, con **Entregar** y **Anular** (se confirma en
   la misma fila). «Últimas ventas» guarda las entregadas y las anuladas.
6. Totales del día: efectivo, Yape y suma.

Si falla la red o el servidor, conserva el pedido y reintenta con el mismo `id`. Si el
vendedor toca «Volver» sin saber si se guardó, avisa y lo aclara con la lista; mientras
tanto, cobrar lo mismo reutiliza el `id`. Se actualiza cada 15 segundos, para que otro
celular pueda encargarse de entregar. No funciona sin conexión.

## Escáner `/puerta/escaner`

Bajo la cámara, «Por recoger» lista las ventas en caja sin entregar, por número, con su
pedido, nota y botón **Entregar**. Sale de `/api/puerta/precarga`, que agrega `numero`,
y se vuelve a leer cada 15 segundos. Entregar sigue el mismo camino que un QR: la misma
pantalla verde y la misma cola sin conexión. `/api/puerta/marcar` prueba primero el vale
web y, si no existe, la venta en caja. Si falla la lectura de la caja, el escáner sigue
con los vales web. Una lista pedida
antes de una entrega se descarta, para que la venta no reaparezca.

## Web y panel

- `listarProductos()` agrega `enCaja`, que se resta de lo que ofrece la página. Si falla
  solo esa consulta, la registra y usa 0: la compra web no puede caerse por la caja.
- El panel muestra, en el desplegable «Resumen de ventas», las porciones por producto y
  «Venta en caja»: efectivo, Yape, total y las últimas 200 ventas con
  número, hora, pedido, notas, pago y estado. Si falla, se omite solo esa sección. El
  CSV sigue siendo de compras web.

## Orden de salida

Aplicar la 0020 antes de publicar el código.

## Criterios de aceptación

Los del PRD §12.
