# Carga demo: 30 tiendas para el trabajador «Andres» (2026-12-24)

Programa: `src-tauri/src/bin/seed_tiendas_andres.rs`. Solo corre contra PostgreSQL **local, puerto 5433**
(lee `DATABASE_URL` del entorno o de `src-tauri/.env`; nunca la imprime). Usa los servicios del PC
(clientes, field_team, agenda, day_roles, deliveries, sales), así que auditoría, resumen diario y stock se
comportan como en la app. Cada paso es atómico y repetible (no es una sola transacción: los servicios abren
las suyas); si se corta, repetir el comando completa lo que falte.

## Qué crea
- 30 clientes «Demo · …» (tiendas de barrio, miscelánea, minimercado, cigarrería, papelería, kiosco, panadería),
  con dirección y barrio de Bogotá, latitud/longitud alrededor de 4.610, -74.130 (≈3 km, misma zona de los clientes
  existentes), teléfono falso `300 000 00NN`, nota «Tipo de negocio: …». Asignadas al trabajador activo llamado «Andres»
  (si hay cero o varios, aborta sin inventar).
- Roles por día (`worker_day_roles`): lunes, miércoles, viernes = vendedor; martes, jueves = entregador.
  Para ser entregador se crea el entregador «Demo · Andres entregador» y se vincula a Andres (`agenda_driver_links`).
- Agenda de venta (`worker_agenda_items`): lunes 8 visitas, miércoles 7, viernes 7. Conserva lo que Andres ya tuviera ese día.
- Entrega: rutas «Demo · Martes Andres» (5 paradas) y «Demo · Jueves Andres» (6 paradas) y una venta por parada
  (1-3 productos existentes, cantidades 1-3, pagada en efectivo porque `create_sale` exige pagos) con día de
  entrega = próximo martes/jueves (hoy incluido). **Esas ventas descuentan stock real** de los productos
  59, 84, 110, 26, 86, 67 (pocas unidades) y suman a las ventas del día de su fecha de creación.

## Repetir
`cargo run --bin seed_tiendas_andres` (o el binario compilado). Idempotente: tiendas por nombre, ventas por
clave de idempotencia fija; una entrega ya programada no se reprograma.

## Borrar todo lo «Demo · »
`cargo run --bin seed_tiendas_andres -- --borrar`: anula las ventas demo (el stock vuelve), quita visitas demo
de la agenda, vacía y desactiva las rutas, desvincula y desactiva el entregador, quita los roles de L–V de Andres,
desasigna y **desactiva** las tiendas (la app no permite borrar clientes: trigger `prevent_customer_deletion` y FK de
ventas). Repetir el seed las reactiva.

## Respaldo
`RESPALDO-BD-antes-seed-tiendas-2026-12-24.dump` (pg_dump 18, formato custom) en la raíz del proyecto.
Restaurar la base completa: `pg_restore --clean --if-exists -d <base> <dump>` (con la app cerrada).
