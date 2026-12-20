-- US-030: ventas cobradas en el mismo evento. Van en tablas propias: no tienen
-- comprobante, correo ni QR, y así no tocan los pedidos web que ya se venden.
-- Nacen pagadas y por entregar; el cliente recoge con su número.

create table public.ventas_caja (
  -- Lo genera la pantalla de caja: repetir un envío no duplica la venta.
  id uuid primary key,
  numero integer not null unique check (numero > 0),
  nota text check (length(nota) between 1 and 120),
  medio_pago text not null check (medio_pago in ('efectivo', 'yape')),
  total numeric(10, 2) not null check (total > 0),
  created_at timestamptz not null default now(),
  entregada_at timestamptz,
  entregada_por text,
  anulada_at timestamptz
);

-- Nombre y precio se congelan al vender, igual que en `registro_items`.
create table public.venta_caja_items (
  venta_id uuid not null references public.ventas_caja(id) on delete cascade,
  producto_id uuid not null references public.productos(id),
  producto_nombre text not null,
  precio_unitario numeric(10, 2) not null check (precio_unitario > 0),
  cantidad integer not null check (cantidad between 1 and 20),
  primary key (venta_id, producto_id)
);

create index venta_caja_items_producto_id_idx on public.venta_caja_items (producto_id);

alter table public.ventas_caja enable row level security;
alter table public.venta_caja_items enable row level security;
revoke all on table public.ventas_caja, public.venta_caja_items from anon, authenticated;
grant select, insert, update, delete on table public.ventas_caja, public.venta_caja_items to service_role;

comment on table public.ventas_caja is
  'Ventas cobradas en el evento. Anular conserva la fila y libera sus porciones.';
comment on column public.ventas_caja.numero is
  'Correlativo desde 1, sin saltos: es lo que se le dice al cliente para recoger.';

-- `p_total` es lo que vio y cobró el vendedor. El total lo calcula la base: si el
-- precio cambió con la pantalla abierta, se rechaza en vez de descuadrar la caja. El
-- tope de porciones no aplica: quien está en la caja ve la comida que hay.
create function public.registrar_venta_caja(
  p_id uuid, p_nota text, p_medio_pago text, p_items jsonb, p_total numeric
)
returns table (id uuid, numero integer, total numeric)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_lineas integer;
  v_productos integer;
  v_minimo integer;
  v_unidades integer;
  v_total numeric(10, 2);
begin
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Los productos no tienen un formato válido' using errcode = '22023';
  end if;

  -- De una en una: así los números salen seguidos y dos envíos a la vez del mismo id
  -- no se duplican. El candado es propio y no frena la compra web.
  perform pg_advisory_xact_lock(hashtext('ventas_caja'));

  -- Un reintento de una venta ya guardada responde lo guardado, aunque el menú haya
  -- cambiado entretanto.
  if not exists (select 1 from public.ventas_caja as venta where venta.id = p_id) then
    select count(*), count(distinct producto.id), min(item.cantidad), sum(item.cantidad), sum(item.cantidad * producto.precio)
      into v_lineas, v_productos, v_minimo, v_unidades, v_total
      from jsonb_to_recordset(p_items) as item(producto_id uuid, cantidad integer)
      left join public.productos as producto on producto.id = item.producto_id and producto.activo;

    if v_lineas = 0 or v_minimo is null or v_minimo < 1 or v_unidades > 20 then
      raise exception 'La venta debe tener entre 1 y 20 porciones' using errcode = '22023';
    end if;
    if v_productos <> v_lineas then
      raise exception 'Uno de los productos ya no está disponible' using errcode = 'P0001';
    end if;
    if p_total is distinct from v_total then
      raise exception 'Los precios cambiaron. Actualiza la pantalla y vuelve a cobrar' using errcode = 'P0001';
    end if;

    insert into public.ventas_caja (id, numero, nota, medio_pago, total)
    select p_id, coalesce(max(venta.numero), 0) + 1, nullif(trim(p_nota), ''), p_medio_pago, v_total
      from public.ventas_caja as venta;

    insert into public.venta_caja_items (venta_id, producto_id, producto_nombre, precio_unitario, cantidad)
    select p_id, producto.id, producto.nombre, producto.precio, item.cantidad
      from jsonb_to_recordset(p_items) as item(producto_id uuid, cantidad integer)
      join public.productos as producto on producto.id = item.producto_id;
  end if;

  return query select venta.id, venta.numero, venta.total from public.ventas_caja as venta where venta.id = p_id;
end;
$$;

-- Responde igual que `marcar_entrada`, para que el escáner trate una venta en caja
-- como un QR; donde iría el comprador van su número y la nota. El consumo es un solo update: dos celulares a la vez entregan una vez.
create function public.entregar_venta_caja(p_id uuid, p_entregada_por text)
returns table (resultado text, pedido jsonb, nombre_comprador text, ingreso_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_venta public.ventas_caja;
  v_entregada boolean;
begin
  update public.ventas_caja
     set entregada_at = now(), entregada_por = p_entregada_por
   where id = p_id and entregada_at is null and anulada_at is null
  returning * into v_venta;
  v_entregada := found;

  if not v_entregada then
    select * into v_venta from public.ventas_caja where id = p_id;
    if not found then
      return query select 'no_existe'::text, null::jsonb, null::text, null::timestamptz;
      return;
    end if;
  end if;

  return query
    select case when v_entregada then 'admitido' when v_venta.anulada_at is not null then 'anulada' else 'ya_usado' end,
           (select jsonb_agg(jsonb_build_object('nombre', item.producto_nombre, 'cantidad', item.cantidad) order by producto.orden, item.producto_nombre)
              from public.venta_caja_items as item
              join public.productos as producto on producto.id = item.producto_id
             where item.venta_id = p_id),
           'Venta n.º ' || v_venta.numero || coalesce(' · ' || v_venta.nota, ''),
           v_venta.entregada_at;
end;
$$;

-- Devuelve false si no existe o ya estaba anulada.
create function public.anular_venta_caja(p_id uuid)
returns boolean
language sql
security definer
set search_path = public
as $$
  with anulada as (
    update public.ventas_caja set anulada_at = now()
     where id = p_id and anulada_at is null
    returning 1
  )
  select exists (select 1 from anulada);
$$;

-- Porciones vendidas en caja por producto, sin las anuladas.
create function public.porciones_venta_caja()
returns table (producto_id uuid, vendidas integer)
language sql
stable
security definer
set search_path = public
as $$
  select item.producto_id, sum(item.cantidad)::integer
    from public.venta_caja_items as item
    join public.ventas_caja as venta on venta.id = item.venta_id
   where venta.anulada_at is null
   group by item.producto_id;
$$;

-- Para cuadrar la caja: ventas y total por medio de pago, sin las anuladas.
create function public.totales_venta_caja()
returns table (medio_pago text, ventas integer, total numeric)
language sql
stable
security definer
set search_path = public
as $$
  select medio.nombre, count(venta.id)::integer, coalesce(sum(venta.total), 0)
    from (values ('efectivo'), ('yape')) as medio(nombre)
    left join public.ventas_caja as venta
      on venta.medio_pago = medio.nombre and venta.anulada_at is null
   group by medio.nombre
   order by medio.nombre;
$$;

revoke all on function public.registrar_venta_caja(uuid, text, text, jsonb, numeric) from public, anon, authenticated;
revoke all on function public.entregar_venta_caja(uuid, text) from public, anon, authenticated;
revoke all on function public.anular_venta_caja(uuid) from public, anon, authenticated;
revoke all on function public.porciones_venta_caja() from public, anon, authenticated;
revoke all on function public.totales_venta_caja() from public, anon, authenticated;
grant execute on function public.registrar_venta_caja(uuid, text, text, jsonb, numeric) to service_role;
grant execute on function public.entregar_venta_caja(uuid, text) to service_role;
grant execute on function public.anular_venta_caja(uuid) to service_role;
grant execute on function public.porciones_venta_caja() to service_role;
grant execute on function public.totales_venta_caja() to service_role;
