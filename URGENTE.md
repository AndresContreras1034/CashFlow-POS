# URGENTE: para mañana (21 de diciembre de 2026)

## Celular, en este orden

- [ ] Instalar encima, sin desinstalar, `Descargas\CashFlow-celular-2026-12-20.apk` (el de las 22:35).
- [ ] En el PC, «Publicar ahora». En el celular, Jornada: usar el nombre completo del PC y revisar que salgan las 3 tiendas.
- [ ] Probar un día completo: vender (también sin internet), cerrar, vincular el celular, confirmar que llegan las ventas y que el inventario baja.
- [ ] Probar «Olvidé mi PIN»: subir a `CashFlow-Sync/configuracion/<id>/` un archivo `RestablecerPIN_AAAA-MM-DD.json` con la fecha del día.
- [ ] Revisar Inventario y los colores; si algo está mal, captura.
- [ ] Decidir la firma de entrega **antes** de dar la app a otro vendedor (`docs/FIRMA-APK.md`).

## PC

- [ ] Respaldo de la base **antes** de abrir la versión nueva (hay migraciones sin aplicar).
- [ ] El resto está en el `URGENTE.md` del proyecto del PC (lo lleva la otra sesión).

## Opcional

- [ ] Actualizar el Apps Script: pegar `docs/drive-script/Codigo.gs` e **Implementar > Gestionar implementaciones > Nueva versión** (misma dirección). Solo endurece qué carpetas puede escribir el celular; sin esto todo funciona.

## Hecho hoy (sin probar en el celular)

- [x] Recuperar el PIN sin archivo.
- [x] Colores en celulares antiguos.
- [x] Pruebas de reenvío, de corregir vendedor y del PIN (470 pruebas en verde).
- [x] Firma de entrega preparada, sin activar.
- [x] Manual, SAD (MD y PDF) y APK actualizados.
- [x] Subido a GitHub, rama `movil-dulceria`.

## Para saber

- 5 pruebas de Rust no corren sin una base PostgreSQL de pruebas (`DATABASE_URL`).
- En celulares antiguos con tema oscuro o de otro color, los fondos suaves salen con los colores del tema claro.
