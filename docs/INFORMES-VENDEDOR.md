# Informes del vendedor (celular) — contrato de envío a la oficina

La pestaña **Informes** del celular tiene cuatro secciones: *Hoy*, *Mi semana*, *Devoluciones* y *Visitas* (el formulario de visita de siempre, sin cambios). Esta nota documenta cómo viajan los **informes de devolución** al PC.

## Decisión de formato

Los informes viajan **dentro de la jornada exportada** (`WorkdayExport` v1) como campo **opcional y aditivo** `returnReports`. No cambia `schema_version` (sigue en `1`) ni el nombre del archivo (`Jornada_<id>_<fecha>_<huella>.json`).

- **Firma Ed25519:** el celular firma el texto exacto de `JSON.stringify(jornada)` (`signed workday`, ver `FIRMA-JORNADAS.md`). Como `returnReports` está *dentro* de ese texto, la firma lo cubre sin cambios en el esquema de firma: alterar o quitar un informe invalida la firma.
- **PC anterior:** `validateWorkday` del PC comprueba solo los campos que conoce y conserva el resto (`{ ...raw }`); no rechaza campos desconocidos, así que una jornada con `returnReports` se acepta y el campo se ignora. (Verificado con el validador del PC, ver pruebas.)
- **APK anterior:** no genera el campo; nada cambia.
- **Sin informes** la jornada es idéntica a la de antes: la clave `returnReports` ni siquiera existe.

Alternativa descartada: un archivo aparte `Informes_*.json` con su propia firma. Habría requerido otro nombre en la carpeta de Drive, otra cola de envío y otro importador sin ganar compatibilidad, porque el PC no rechaza campos nuevos.

## Esquema

```ts
returnReports?: Array<{
  id: string;            // UUID v4 estable; identifica el informe para siempre
  createdAt: string;     // ISO 8601 (instante de creación)
  reportDate: string;    // 'YYYY-MM-DD', día de Colombia al que corresponde
  storeId?: string;      // id de la tienda en el celular (número de cliente del PC, o 'store-…' si la creó el vendedor)
  storeName: string;
  reason: 'damaged' | 'expired' | 'order_error' | 'store_closed' | 'other';
  note?: string;         // obligatoria cuando reason === 'other'; máx. 300 caracteres
  items: Array<{
    productId?: string;  // código de barras del catálogo del celular
    name: string;
    quantity: number;    // entero > 0
  }>;
}>
```

Reglas:

- Cada informe va **una sola vez**: el celular lo marca como enviado al cerrar la jornada que lo lleva (`return_reports.sent_export_id`). La jornada con `export_id` ya enviado se reenvía idéntica (mismos informes, mismos `id`), así que el PC debe **deduplicar por `id`** además de por `(device_id, export_id)`.
- El informe va en la jornada del día de `reportDate`. Si ese día no hubo ventas ni visitas, se exporta una jornada con `visits: []`, `sales: []` y `summary` en ceros; su `opened_at`/`closed_at` ubican el día (no es una visita ni una venta).
- El informe **no descuenta ni repone stock** en el celular; la oficina decide qué hacer en el PC.
- Desde que va en una jornada, el informe **no se puede editar ni eliminar** en el celular.

## En el celular

- Tabla `return_reports` (migración 4 de `PRAGMA user_version`, aditiva). No entra en el respaldo `.zip` del celular: un informe aún no enviado se perdería si se restaura en otro equipo; los ya enviados viajan en `exports`.
- Pantallas: `src/components/informes/`. Utilidades: `src/utils/returnReports.ts`, `src/utils/weekReport.ts`.
