# URGENTE — celular (estado al 21 de diciembre de 2026)

El backlog completo, priorizado y de las dos apps, está en `..\BACKLOG-VIVO-2026-12-21.md`. Aquí solo lo que hay que hacer antes de poner el celular en manos de un vendedor.

## Antes de entregar el celular

- [ ] Instalar encima, sin desinstalar, el APK más reciente de la rama `movil-dulceria` (el de `Descargas` del 20 de diciembre es anterior a los últimos cambios: generar uno nuevo).
- [ ] En el celular, pestaña **Hoy**: registrarse con el nombre completo del PC y revisar que lleguen las tiendas y el inventario (el PC publica solo; **Sincronizar ahora** fuerza la bajada).
- [ ] Probar un día completo: vender (también sin internet), esperar a que **Pendientes por subir** llegue a 0 y confirmar que las ventas aparecen en el PC y que el inventario baja. **No hay «cerrar jornada»: se envía solo.**
- [ ] Probar «Olvidé mi PIN»: subir a `CashFlow-Sync/configuracion/<id>/` un archivo `RestablecerPIN_AAAA-MM-DD.json` con la fecha del día.
- [ ] Decidir la firma de entrega **antes** de dar la app a otro vendedor (`docs/FIRMA-APK.md`).

## PC

- [ ] Respaldo de la base **antes** de abrir la versión nueva (hay migraciones sin aplicar).
- [ ] El resto está en el `URGENTE.md` del proyecto del PC.

## Opcional

- [ ] Actualizar el Apps Script: pegar `docs/drive-script/Codigo.gs` e **Implementar > Gestionar implementaciones > Nueva versión** (misma dirección). Endurece qué carpetas puede tocar la clave del celular; sin esto todo funciona.

## Para saber

- 5 pruebas de Rust no corren sin una base PostgreSQL de pruebas (`DATABASE_URL`).
- En celulares antiguos con tema oscuro o de otro color, los fondos suaves salen con los colores del tema claro.
- Nada de esto se ha probado todavía en un celular real; ver `docs/PRUEBA-PILOTO.md` y `docs/PRUEBAS-ANDROID-DRIVE.md`.
