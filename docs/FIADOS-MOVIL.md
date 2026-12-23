# Fiados en el celular (panel «Fiados»)

- Pantalla `/fiados` (acceso rápido en Inicio), separada de «Deudas». Lista por tienda con saldo, vencimiento y estado
  (Al día / Vencido / Pagado); el detalle muestra los abonos y el formulario «Registrar abono» (monto ≤ saldo, fecha entre el fiado y hoy, nota).
- Saldo = monto del fiado (`sales.data.credit`) − abonos locales (`credit_payments`, esquema 8). El contrato del PC no devuelve abonos confirmados, así que no hay otra fuente.
- Los abonos viajan en la jornada como `creditPayments` (formato de `docs/CONTRATO-DEVOLUCIONES-FIADO.md` del PC), idempotentes por `id` (UUID estable; `local_id` queda en la tabla).
  Un abono viaja en la jornada de su fiado si éste sale ahora (nunca antes que el fiado); si el fiado ya viajó, en la del día del abono. Máximo 500 por jornada.
- Capacidad `fiados`: sin ella el panel avisa «El PC aún no admite fiado», no ofrece ni permite abonar, y los abonos ya guardados esperan sin perderse.
- Respaldo: `credit_payments` es tabla opcional del respaldo; uno de V7 se restaura en V8 con la tabla vacía.
