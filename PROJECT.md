# Entradas Evento — Contexto y proceso

## Producto

Sistema para la **Actividad Navideña Arakado** (US-029). Se venden tres productos
de precio fijo —Chuletada S/20, Papa rellena S/8 y Torta S/5— que se pagan por
Yape. Un administrador verifica el pago manualmente, emite por correo un solo
vale QR por pedido y el personal de entrega lo canjea desde una PWA con `ENTREGAR` /
`NO ENTREGAR` y la lista de productos. El evento es el domingo 20 de diciembre
de 2026 a las 11:00 a. m. en el Fundo Las Tres Marías.

Antecedente: hasta el 19 de diciembre de 2026 el sistema vendió entradas de S/15
para II OPEN CHAMPIONSHIP (6 de septiembre de 2026). Esa documentación y sus datos
quedan como historial; la migración 0017 elimina los datos de ese evento.

## Documentos fuente

| Documento | Propósito |
|---|---|
| `PROJECT_BRIEF.md` | Decisiones de producto, alcance, modelo de datos y seguridad. |
| `PRD.md` | Plan de entrega, rutas, tareas y criterios de aceptación. |
| `docs/BACKLOG.md` | Trabajo ejecutable y estado actual. |
| `docs/ESTADO_IMPLEMENTACION.md` | Mapa breve de lo construido, bloqueos y siguiente paso. |
| `docs/desarrollo-local.md` | Requisitos, comandos y URLs locales. |
| `docs/technical/` | SDD (Software Design Document) por cambio no trivial. |

El brief y el PRD son la fuente de verdad funcional. Si se contradicen, se
detiene el cambio y se documenta la decisión antes de implementar.

## Flujo de trabajo

1. Elegir la siguiente historia en `docs/BACKLOG.md` y marcarla `En progreso`.
2. Para un cambio no trivial, crear un SDD en `docs/technical/` antes de tocar
   código. Debe cubrir alcance, decisiones, seguridad, datos y verificación.
3. Implementar solo el alcance aprobado en el SDD y en el PRD.
4. Ejecutar los checks definidos en `AGENTS.md`.
5. En el mismo cambio, actualizar el backlog, el estado de implementación y la
   guía afectada.

Los defectos pequeños y mecánicos pueden omitir el SDD, pero deben conservar
prueba de reproducción y verificación en `docs/ESTADO_IMPLEMENTACION.md`.

## Límites

No incluir pasarela de pago, control de reingreso, aplicación nativa,
multi-evento ni devoluciones sin una decisión explícita que actualice el brief.
