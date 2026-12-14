# Rendimiento del celular con un año de uso

Medido el 2026-12-14 en un emulador Android x86_64 (3 GB de memoria, sin
ventana), con la compilación de **depuración**. Sirve para comparar antes y
después; **no son los tiempos de un celular real**.

## Datos de la prueba

Generados con el código de la app, no copiados de un negocio real:

- 300 días, 30 tiendas al día, 10 líneas por venta: **9.000 ventas** y 90.000 líneas.
- 9.000 informes de visita, 299 jornadas cerradas y 30 tiendas.
- Catálogo de **500 productos**.
- Las ventas de hoy (30) sin enviar y las 3 últimas jornadas sin confirmar.

Base de datos: **58 MB**. Respaldo en JSON: **50,9 MB**.

## Resultados

| Acción | Antes | Después |
|---|---|---|
| **Guardar respaldo** | **La app se cerraba** y dejaba 0 bytes | 3 s hasta elegir carpeta + 24 s escribiendo |
| **Restaurar respaldo** | 89,4 s | **3,8 s** |
| Abrir Jornada (primera vez) | 2,7 s | 0,7 s |
| Volver a Inicio | 0,5 a 1,6 s | 0,4 a 0,7 s |
| Arranque en frío hasta ver las cifras | 5,5 a 6,7 s | 4,7 a 5,6 s |
| Arranque en frío sin ningún dato | | 2,5 a 2,9 s |
| Abrir Vender | 0,07 a 0,12 s | igual |
| Registrar una venta | | 0,25 a 0,27 s |
| Inventario | 0,02 a 0,04 s | igual |
| Visitas | 0,64 a 0,68 s | igual |
| Historial de ventas | 0,26 a 0,52 s | igual |
| Historial de ventas, «Todo» | 0,1 s | igual |
| Historial de jornadas | 0,2 s | igual |
| Cerrar jornada | | 0,4 s hasta elegir carpeta + 0,9 s |
| Compartir la última jornada | | 0,2 s |

Los archivos de jornada son pequeños: 72 kB el de un día con 32 ventas.

### Comparado con la medición anterior

La anterior (11.000 ventas de pocas líneas, sin informes de visita) daba
Jornada 250 ms, Inicio 300 ms y venta 45 a 204 ms. No son el mismo escenario:
ahora hay nueve veces más líneas, 9.000 informes y un catálogo de 500.

## Qué se corrigió

1. **Guardar el respaldo cerraba la app.** El archivo pasaba entero al lado
   nativo; el WebView llegaba a unos 800 MB y Android lo mataba. Ahora se
   escribe en trozos de 512 kB (`src/utils/saveFile.ts`).
2. **Restaurar tardaba minuto y medio.** Se insertaba una fila por llamada;
   ahora hasta 200 por instrucción (`insertBatches` en `src/db/mobileDb.ts`).
3. **Jornada e Inicio se trababan** por calcular la fecha de hoy una vez por
   cada informe y ordenar los 9.000 en cada dibujo (`WorkerMobilePortal.tsx`).
4. **Pantalla desplazada** (no es de velocidad): el campo oculto de «Restaurar»
   y el de la configuración quedaban fuera de su sitio y, al enfocarlos, toda la
   app se corría dejando la cabecera fuera.

No cambiaron las migraciones, el formato del respaldo ni `WorkdayExport` v1.

## Lo que queda

- El arranque con un año de datos tarda unos 2 s más que sin datos. No se
  tocó: en caliente los datos aparecen en 0,8 s y el resto es leer la base en
  frío.
- El respaldo todavía se arma entero en memoria. Con un año cabe; con dos o más
  habría que probarlo.
- Un respaldo de 50 MB **no cabe como adjunto de correo**: hay que subirlo a Drive.

## Lo que solo se sabe con un celular real

- Los tiempos: un celular de gama baja puede ser bastante más lento que el
  emulador, y la compilación de publicación, más rápida que la de depuración.
- Si guardar y restaurar aguantan con 3 GB de memoria o menos y otras apps abiertas.
- Guardar y leer 50 MB en Drive.
- Batería, temperatura y almacenamiento casi lleno.
