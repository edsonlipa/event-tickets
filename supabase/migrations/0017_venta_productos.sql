-- US-029: de una entrada de precio único a pedidos con productos.

-- 1. Eliminación del evento anterior ----------------------------------------
--
-- Decisión de Edson (19/12/2026): no se conserva nada de la venta anterior. Es
-- IRREVERSIBLE. Arrastra en cascada comprobantes, entradas y email_envios. Sin la
-- fila `evento`, la portada muestra «Venta aún no disponible» hasta cargar los
-- datos del evento nuevo. Los usuarios administradores no se tocan.
--
-- Las imágenes del bucket `comprobantes` no se pueden borrar por SQL: se vacían
-- desde el panel de Supabase (ver RUNBOOK_PRODUCCION.md).
delete from public.registros;
delete from public.evento;
delete from public.rate_limit_eventos;
delete from public.intentos_pin;

-- 2. Funciones que dependían del precio único --------------------------------

drop function public.crear_registro(uuid, text, text, text, integer, jsonb, jsonb);
drop function public.ajustar_cantidad_pagada(uuid, integer, uuid);
drop function public.confirmar_registros(uuid[], uuid);
drop function public.marcar_entrada(uuid, text);

-- 3. Esquema -----------------------------------------------------------------

create table public.productos (
  id uuid primary key default extensions.gen_random_uuid(),
  nombre text not null unique check (length(trim(nombre)) between 1 and 60),
  precio numeric(10, 2) not null check (precio > 0),
  orden integer not null default 0,
  activo boolean not null default true,
  stock_maximo integer check (stock_maximo is null or stock_maximo >= 0),
  created_at timestamptz not null default now()
);

alter table public.productos enable row level security;

comment on column public.productos.stock_maximo is
  'Porciones que se pueden vender en total; null significa sin tope.';

insert into public.productos (nombre, precio, orden) values
  ('Chuletada', 20.00, 1),
  ('Papa rellena', 8.00, 2),
  ('Torta', 5.00, 3);

alter table public.evento
  drop column precio_unitario,
  drop column aforo_maximo,
  -- Enlace del mapa; solo https para no publicar un esquema ejecutable.
  add column mapa_url text check (mapa_url ~ '^https://');

alter table public.registros drop column monto_esperado;
alter table public.registros
  drop column precio_unitario,
  drop column nombres_personas,
  add column monto_esperado numeric(10, 2) not null check (monto_esperado > 0);
alter table public.registros rename column cantidad_personas to cantidad_total;

-- Nombre y precio se congelan al comprar: cambiar el menú no altera pedidos.
create table public.registro_items (
  id uuid primary key default extensions.gen_random_uuid(),
  registro_id uuid not null references public.registros(id) on delete cascade,
  producto_id uuid not null references public.productos(id),
  producto_nombre text not null,
  precio_unitario numeric(10, 2) not null check (precio_unitario > 0),
  cantidad integer not null check (cantidad between 1 and 20),
  unique (registro_id, producto_id)
);

alter table public.registro_items enable row level security;
create index registro_items_producto_id_idx on public.registro_items (producto_id);

-- Supabase dejó de otorgar privilegios por defecto en tablas nuevas de `public`:
-- sin esto, el servidor recibiría «permission denied» en producción.
revoke all on table public.productos, public.registro_items from anon, authenticated;
grant select, insert, update, delete on table public.productos, public.registro_items to service_role;

alter table public.entradas drop column nombre_persona;

-- Todo el pedido se entrega en un mismo punto: un solo QR por compra. Lo que hay
-- que entregar sale de `registro_items`.
create unique index entradas_un_vale_por_pedido
  on public.entradas (registro_id) where not anulada;

comment on table public.entradas is
  'Un vale QR por pedido pagado. El id es el token canónico de /v/<uuid>.';

-- 4. Funciones ---------------------------------------------------------------

-- Porciones que ya no se pueden vender: las de pedidos pagados y las de todo
-- pedido pendiente. Quien está pendiente ya adjuntó su pago; rechazarlo las libera.
create function public.porciones_comprometidas(p_producto_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(item.cantidad), 0)::integer
    from public.registro_items as item
    join public.registros as registro on registro.id = item.registro_id
   where item.producto_id = p_producto_id
     and registro.status in ('pendiente', 'pagado');
$$;

revoke all on function public.porciones_comprometidas(uuid) from public, anon, authenticated;
grant execute on function public.porciones_comprometidas(uuid) to service_role;

create function public.crear_registro(
  p_id uuid, p_nombre_pagador text, p_celular text, p_email text,
  p_items jsonb, p_comprobantes jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cantidad_pagos integer;
  v_total_pagos numeric(12, 2);
  v_lineas integer;
  v_productos integer;
  v_minimo integer;
  v_unidades integer;
  v_total numeric(12, 2);
  v_agotado text;
begin
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Los productos no tienen un formato válido' using errcode = '22023';
  end if;
  if jsonb_typeof(p_comprobantes) is distinct from 'array' then
    raise exception 'Los pagos no tienen un formato válido' using errcode = '22023';
  end if;

  select count(*), coalesce(sum(pago.monto), 0)
    into v_cantidad_pagos, v_total_pagos
    from jsonb_to_recordset(p_comprobantes) as pago(storage_path text, monto numeric(10, 2))
   where length(trim(pago.storage_path)) > 0 and pago.monto > 0;
  if v_cantidad_pagos = 0 or v_cantidad_pagos <> jsonb_array_length(p_comprobantes) then
    raise exception 'Cada pago requiere comprobante y monto' using errcode = '22023';
  end if;

  -- Serializa las compras: el tope por producto se comprueba con este bloqueo.
  perform 1 from public.evento limit 1 for update;
  if not found then
    raise exception 'El evento aún no está configurado' using errcode = 'P0001';
  end if;

  select count(*), count(distinct producto.id), min(item.cantidad), sum(item.cantidad), sum(item.cantidad * producto.precio)
    into v_lineas, v_productos, v_minimo, v_unidades, v_total
    from jsonb_to_recordset(p_items) as item(producto_id uuid, cantidad integer)
    left join public.productos as producto on producto.id = item.producto_id and producto.activo;

  if v_lineas = 0 or v_minimo is null or v_minimo < 1 or v_unidades > 20 then
    raise exception 'El pedido debe tener entre 1 y 20 porciones' using errcode = '22023';
  end if;
  if v_productos <> v_lineas then
    raise exception 'Uno de los productos ya no está disponible' using errcode = 'P0001';
  end if;
  if v_total_pagos <> v_total then
    raise exception 'La suma de los pagos no coincide con el total de la compra' using errcode = '22023';
  end if;

  select producto.nombre into v_agotado
    from jsonb_to_recordset(p_items) as item(producto_id uuid, cantidad integer)
    join public.productos as producto on producto.id = item.producto_id
   where producto.stock_maximo is not null
     and public.porciones_comprometidas(producto.id) + item.cantidad > producto.stock_maximo
   order by producto.orden
   limit 1;
  if found then
    raise exception 'No quedan suficientes porciones de %', v_agotado using errcode = 'P0001';
  end if;

  insert into public.registros (id, nombre_pagador, celular, email, cantidad_total, monto_esperado)
  values (p_id, p_nombre_pagador, p_celular, lower(p_email), v_unidades, v_total);

  insert into public.registro_items (registro_id, producto_id, producto_nombre, precio_unitario, cantidad)
  select p_id, producto.id, producto.nombre, producto.precio, item.cantidad
    from jsonb_to_recordset(p_items) as item(producto_id uuid, cantidad integer)
    join public.productos as producto on producto.id = item.producto_id;

  insert into public.comprobantes (registro_id, storage_path, monto)
  select p_id, pago.storage_path, pago.monto
    from jsonb_to_recordset(p_comprobantes) as pago(storage_path text, monto numeric(10, 2));

  return p_id;
end;
$$;

revoke all on function public.crear_registro(uuid, text, text, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.crear_registro(uuid, text, text, text, jsonb, jsonb) to service_role;

create function public.confirmar_registros(p_ids uuid[], p_admin_id uuid)
returns setof uuid
language sql
security definer
set search_path = public
as $$
  with confirmados as (
    update public.registros as registro
       set status = 'pagado',
           confirmado_at = now(),
           confirmado_por = p_admin_id,
           motivo_rechazo = null
     where registro.id = any(p_ids)
       and registro.status = 'pendiente'
    returning registro.id
  )
  insert into public.entradas (registro_id)
  select id from confirmados
  returning registro_id;
$$;

revoke all on function public.confirmar_registros(uuid[], uuid) from public, anon, authenticated;
grant execute on function public.confirmar_registros(uuid[], uuid) to service_role;

-- `p_items` describe el pedido completo tal como debe quedar: un producto que no
-- viene queda en cero. El QR no cambia; un pedido ya entregado no se modifica.
create function public.ajustar_compra_pagada(p_id uuid, p_items jsonb, p_admin_id uuid)
returns table (cantidad_anterior integer, cantidad_actual integer, monto_actual numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_registro public.registros;
  v_linea record;
  v_lineas integer;
  v_conocidos integer;
  v_minimo integer;
  v_unidades integer;
  v_entregado boolean;
  v_delta integer;
  v_cambio boolean := false;
  v_monto numeric(10, 2);
begin
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Los productos no tienen un formato válido' using errcode = '22023';
  end if;

  select count(*), count(distinct producto.id), min(item.cantidad), coalesce(sum(item.cantidad), 0)
    into v_lineas, v_conocidos, v_minimo, v_unidades
    from jsonb_to_recordset(p_items) as item(producto_id uuid, cantidad integer)
    left join public.productos as producto on producto.id = item.producto_id;
  if v_unidades < 1 or v_unidades > 20 or v_minimo < 0 then
    raise exception 'El pedido debe tener entre 1 y 20 porciones' using errcode = '22023';
  end if;
  if v_conocidos <> v_lineas then
    raise exception 'Uno de los productos no existe o está repetido' using errcode = '22023';
  end if;

  select * into v_registro from public.registros where id = p_id for update;
  if not found or v_registro.status <> 'pagado' then
    raise exception 'Solo se puede ajustar una compra pagada' using errcode = 'P0001';
  end if;

  perform 1 from public.evento limit 1 for update;

  -- Bloquea el vale: `marcar_entrada` espera y entrega el pedido ya corregido, o
  -- llegó antes y entonces el pedido no se toca.
  select usado into v_entregado
    from public.entradas
   where registro_id = p_id and not anulada
     for update;
  if v_entregado then
    raise exception 'El pedido ya fue entregado y no se puede modificar' using errcode = 'P0001';
  end if;

  for v_linea in
    select producto.id, producto.nombre, producto.precio, producto.activo, producto.stock_maximo,
           coalesce(deseado.cantidad, 0) as deseada, item.id as item_id, coalesce(item.cantidad, 0) as actual
      from public.productos as producto
      left join jsonb_to_recordset(p_items) as deseado(producto_id uuid, cantidad integer)
        on deseado.producto_id = producto.id
      left join public.registro_items as item
        on item.producto_id = producto.id and item.registro_id = p_id
     where deseado.cantidad > 0 or item.id is not null
     order by producto.orden, producto.id
  loop
    v_delta := v_linea.deseada - v_linea.actual;
    continue when v_delta = 0;
    v_cambio := true;

    if v_delta > 0 then
      if not v_linea.activo and v_linea.item_id is null then
        raise exception '% ya no está a la venta', v_linea.nombre using errcode = 'P0001';
      end if;
      if v_linea.stock_maximo is not null
         and public.porciones_comprometidas(v_linea.id) + v_delta > v_linea.stock_maximo then
        raise exception 'No quedan suficientes porciones de %', v_linea.nombre using errcode = 'P0001';
      end if;
    end if;

    if v_linea.deseada = 0 then
      delete from public.registro_items where id = v_linea.item_id;
    elsif v_linea.item_id is not null then
      update public.registro_items set cantidad = v_linea.deseada where id = v_linea.item_id;
    else
      insert into public.registro_items (registro_id, producto_id, producto_nombre, precio_unitario, cantidad)
      values (p_id, v_linea.id, v_linea.nombre, v_linea.precio, v_linea.deseada);
    end if;
  end loop;

  select sum(cantidad * precio_unitario) into v_monto from public.registro_items where registro_id = p_id;

  -- El correo ya enviado describe el pedido anterior: queda pendiente de reenvío.
  if v_cambio then
    update public.registros
       set cantidad_total = v_unidades,
           monto_esperado = v_monto,
           email_enviado = false, email_enviado_at = null, email_error = null, email_intento_at = null
     where id = p_id;
  end if;

  return query select v_registro.cantidad_total, v_unidades, v_monto;
end;
$$;

revoke all on function public.ajustar_compra_pagada(uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.ajustar_compra_pagada(uuid, jsonb, uuid) to service_role;

-- Consumo atómico: el `update` condicionado decide quién entrega el pedido. Los
-- productos se leen después, ya con el vale bloqueado.
create function public.marcar_entrada(p_id uuid, p_usado_por text)
returns table (resultado text, pedido jsonb, nombre_comprador text, ingreso_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entrada public.entradas;
  v_resultado text;
  v_comprador text;
  v_pedido jsonb;
begin
  update public.entradas
     set usado = true, usado_at = now(), usado_por = left(p_usado_por, 120)
   where id = p_id and usado = false and anulada = false
  returning * into v_entrada;

  if found then
    v_resultado := 'admitido';
  else
    select * into v_entrada from public.entradas where id = p_id;
    if not found then
      return query select 'no_existe'::text, null::jsonb, null::text, null::timestamptz;
      return;
    end if;
    v_resultado := case when v_entrada.anulada then 'anulada' else 'ya_usado' end;
  end if;

  select registro.nombre_pagador into v_comprador
    from public.registros as registro where registro.id = v_entrada.registro_id;
  select jsonb_agg(jsonb_build_object('nombre', item.producto_nombre, 'cantidad', item.cantidad)
                   order by producto.orden, item.producto_nombre)
    into v_pedido
    from public.registro_items as item
    join public.productos as producto on producto.id = item.producto_id
   where item.registro_id = v_entrada.registro_id;
  return query select v_resultado, v_pedido, v_comprador, v_entrada.usado_at;
end;
$$;

revoke all on function public.marcar_entrada(uuid, text) from public, anon, authenticated;
grant execute on function public.marcar_entrada(uuid, text) to service_role;

-- Menú con sus conteos. Se agrega en SQL porque la API corta en 1000 filas.
create function public.resumen_productos()
returns table (
  id uuid, nombre text, precio numeric, orden integer, activo boolean,
  stock_maximo integer, confirmadas integer, entregadas integer, por_validar integer
)
language sql
stable
security definer
set search_path = public
as $$
  select producto.id, producto.nombre, producto.precio, producto.orden, producto.activo,
         producto.stock_maximo, conteo.confirmadas, conteo.entregadas, conteo.por_validar
    from public.productos as producto
    cross join lateral (
      select coalesce(sum(item.cantidad) filter (where registro.status = 'pagado'), 0)::integer as confirmadas,
             coalesce(sum(item.cantidad) filter (where vale.usado), 0)::integer as entregadas,
             coalesce(sum(item.cantidad) filter (where registro.status = 'pendiente'), 0)::integer as por_validar
        from public.registro_items as item
        join public.registros as registro on registro.id = item.registro_id
        left join public.entradas as vale on vale.registro_id = registro.id and not vale.anulada
       where item.producto_id = producto.id
    ) as conteo
   order by producto.orden, producto.nombre;
$$;

revoke all on function public.resumen_productos() from public, anon, authenticated;
grant execute on function public.resumen_productos() to service_role;

-- Búsqueda de la entrega: sin tildes, sin mayúsculas y en cualquier orden. Las
-- palabras llegan ya normalizadas por `src/lib/busqueda.ts`, que aplica la misma
-- regla sin conexión. `position` evita tratar `%` o `_` como comodines.
create function public.buscar_registros(p_palabras text[])
returns setof public.registros
language sql
stable
security definer
set search_path = public
as $$
  select registro.*
    from public.registros as registro
   where not exists (
     select 1
       from unnest(p_palabras) as palabra
      where position(palabra in lower(regexp_replace(
              normalize(registro.nombre_pagador || ' ' || registro.celular, nfd), '[\u0300-\u036f]', '', 'g'))) = 0
   )
   order by registro.created_at desc
   limit 20;
$$;

revoke all on function public.buscar_registros(text[]) from public, anon, authenticated;
grant execute on function public.buscar_registros(text[]) to service_role;
