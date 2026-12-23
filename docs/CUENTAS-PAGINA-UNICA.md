# Página «Cuentas» (fusión de Fiados y Deudas) — F-01

## Qué es
Una sola entrada de la barra lateral que reúne dos cosas de sentido opuesto:

| Pestaña | Ruta | Contenido (sin cambios) | Antes |
|---|---|---|---|
| **Por cobrar · Fiados** (por defecto) | `/cuentas/cobrar` | `pages/Fiados/Fiados.tsx`: lo que los clientes deben al negocio | `/fiados` |
| **Por pagar · Deudas** | `/cuentas/pagar` | `pages/Debts/Debts.tsx`: lo que el negocio debe | `/debts` |

Arriba hay un resumen con dos totales que **nunca se mezclan**: «Me deben» (fiados con saldo) y «Debo»
(deudas activas). Cada tarjeta muestra su vencido en rojo y abre su pestaña; las pestañas llevan una
insignia roja con el número de vencidos. El resumen se refresca cuando cualquiera de las dos pestañas
registra un cambio (abono, alta, anulación).

No se tocó ninguna lógica de dinero: los dos componentes de pestaña son las páginas existentes con dos
cambios mínimos (título `h1`→`h2` y un `onChanged` opcional para refrescar el resumen).

## Decisión del nombre
Nombre por defecto **«Cuentas»** (propuesta del backlog F-01, a confirmar por el dueño). Alternativas
anotadas: «Cobros y pagos», «Cuentas por cobrar y pagar», «Créditos».

### Cómo cambiarlo (una sola constante)
Editar `CUENTAS_PAGE_NAME` en `src/utils/cuentas.ts`. De ahí salen: la barra lateral, Ajustes → Menú y
Atajos, el título de la página, el tour y su título. Los textos de la capacitación (`training/content.ts`,
`quizBank.ts`) y de este documento mencionan «Cuentas» como texto fijo: buscar y reemplazar allí si se
renombra. Las etiquetas de pestaña están en `CUENTAS_TABS` (mismo archivo) y la pestaña por defecto en
`DEFAULT_CUENTAS_TAB`.

## Rutas viejas y enlaces
- `/debts` → `/cuentas/pagar` y `/fiados` → `/cuentas/cobrar`, conservando `?parámetros`, `#ancla` y el
  `state` de navegación (`LegacyCuentasRedirect` en `pages/Cuentas/Cuentas.tsx`).
- `/cuentas` (sin pestaña) → la última pestaña usada (`localStorage`, clave `cashflow-pos-cuentas-tab`),
  o «Por cobrar» si no hay ninguna.
- Enlace interno actualizado: Proveedores → Deudas → «Ver en Cuentas · Por pagar» (`/cuentas/pagar?q=…`).
- Una prueba (`Cuentas.test.tsx`) falla si algún archivo vuelve a navegar a `/debts` o `/fiados`.

## Atajos y menú
`NAVIGATION_SHORTCUTS` (utils/shortcuts.ts) tiene ahora una sola entrada `/cuentas`. Lo guardado por el
usuario se migra al leer: el atajo de Fiados (o, si no, el de Deudas) pasa a Cuentas; Cuentas queda oculta
solo si estaban ocultas las dos. Al volver a guardar en Ajustes las claves viejas desaparecen.

## Permisos
La app no tiene permisos por rol para estas páginas (no hay `role`/permiso en `AuthGate` ni en las páginas);
lo único que las controla es el interruptor de visibilidad del menú, migrado como se dijo arriba. No se
añadió ni quitó ningún control de acceso. Si en el futuro se introducen permisos por rol, deben aplicarse
por pestaña en `Cuentas.tsx` (ocultar la pestaña y su tarjeta de resumen).

## Pestañas con feedback
Cambiar de pestaña: la activa se subraya, el contenido entra con un fundido corto (respeta
`prefers-reduced-motion`), una región `aria-live` anuncia «Mostrando: …» y las pestañas/tarjetas tienen
estado de foco, hover y pulsado. Los botones internos conservan su feedback original (ActionButton, etc.).
