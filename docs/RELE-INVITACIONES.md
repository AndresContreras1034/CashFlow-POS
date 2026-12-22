# Relé: vincular celulares con un código (contrato 1.2)

**Problema que resuelve.** Un celular que se instala y vende sin que el PC lo haya «aceptado» no sube sus ventas.
Con una invitación, el celular queda **activo y atado a su trabajador en el relé al instante**; el PC no tiene que estar
encendido ni pulsar «Aceptar este celular».

## Flujo
1. PC → Ajustes → Sincronización → elegir trabajador → «Crear código de vinculación».
   `POST /v1/enrollment-codes {worker_ref, worker_name, ttl_minutes:10080, max_uses:3, auto_approve:true}`.
2. El PC muestra `CFP1.` + base64url(JSON `{"u":"<url del relé>","c":"<código>","w":"<nombre del trabajador>"}`) (una sola vez; no se guarda).
3. El celular lo pega: `POST /v1/devices {code:c, role:"mobile", name, public_key, enc_public_key?}` contra `u`. Queda `active`
   con `worker_ref` fijado por el código (si envía otro `worker_ref`, el relé lo rechaza).
4. El celular sube sus jornadas (`POST /v1/outbox`, jornada **firmada**: `cashflow-signed-workday` con la MISMA clave Ed25519 del relé).
5. El PC, al sondear: ve en `GET /v1/devices` un celular `approved_by_office` por `enrolled_via:"invitation"` →
   lo reconoce, lo audita (`relay_phone_joined`), publica su configuración (`cashflow-worker-setup`), agenda e inventario,
   y al importar su primera jornada vincula su clave de firma solo, **si** (a) `short_id(public_key del archivo)` es el
   `device_id` que la subió al relé y (b) `worker.id` de la jornada es el `worker_ref` de la invitación. Si no, la jornada
   se rechaza como siempre («no está vinculado»).

## Valores por defecto
- Transporte: al registrar el PC en el relé pasa a **Ambos** (Drive + relé; sin Drive configurado, relé solo). Sin relé, Drive.
- Dirección del relé precargada: `https://rele.toonkirby01.workers.dev` (editable).
- Idempotencia por `(device_id, export_id)`: lo que llega por ambos medios no se duplica.

## Casos cubiertos (pruebas `relay_tests.rs`)
PC apagado al vincular · invitación agotada, caducada o revocada · mismo celular reinstalado (misma clave) · celular robado
(revocar celular) · trabajador distinto al de la invitación · límite de 3 por trabajador · relé caído o en contrato 1.1 al crear.

## Prueba contra el servidor local
`node scripts/probar-rele-local.mjs` (arranca `node src/server.ts` de la rama `cloudflare-1-2` de `rele-render`, o usa
`RELE_LOCAL_URL`/`RELE_LOCAL_BOOT`). Solo acepta `http://127.0.0.1` o `localhost`; nunca producción.
