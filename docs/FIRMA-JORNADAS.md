# Firma de jornadas: contrato entre el celular y el PC

Este documento describe lo que la app del celular (línea `vmobile-rutas-comerciales`) debe
hacer para que el PC acepte sus jornadas firmadas. El lado del PC ya está implementado en
`src-tauri/src/modules/sales/workday_signature.rs` y `workday_devices.rs`.

## Por qué

Antes, el archivo JSON de la jornada podía editarse en cualquier computador (por ejemplo,
para bajar precios o cambiar cantidades) y el PC lo importaba como válido. Con la firma, el
PC comprueba que el archivo salió tal cual de un celular que alguien autorizó.

## 1. Clave del celular

- Al instalarse, la app genera **una** clave Ed25519 y la guarda en el almacenamiento seguro
  del equipo (Android Keystore si el nivel de API lo permite; si no, almacenamiento privado
  cifrado de la app). La clave privada **nunca** sale del celular ni viaja en ningún archivo.
- La clave pública (32 bytes) se representa en **hexadecimal en minúsculas** (64 caracteres).
- La app muestra en su pantalla de ajustes la **huella** de la clave, para que quien vincula el
  celular en el PC la compare:

  ```
  huella = primeros 16 caracteres de HEX_MAYÚSCULAS(SHA-256(clave_pública_32_bytes)),
           en 4 grupos de 4 separados por guion.  Ej.: 3F9A-0C21-B7D4-88E1
  ```

- Si la app se reinstala, se genera una clave nueva. El PC la rechazará hasta que alguien
  revoque el vínculo anterior y vincule la nueva (queda en la auditoría).

## 2. Archivo firmado

La app exporta la jornada (`WorkdayExport`, `schema_version: 1`, sin cambios) **como texto**
y la envuelve así:

```json
{
  "format": "cashflow-signed-workday",
  "format_version": 1,
  "algorithm": "ed25519",
  "public_key": "<64 hex>",
  "signature": "<128 hex>",
  "payload": "<el WorkdayExport serializado como texto JSON>"
}
```

- `signature` = Ed25519 sobre los **bytes UTF-8 exactos** de `payload`. Se firma el texto,
  no el objeto, para no depender del orden de claves ni de los espacios.
- `payload.source.device_id` identifica al celular y debe ser estable para esa instalación.
- Un archivo puede contener varias jornadas firmadas en una lista
  (`[envoltorio, envoltorio]` o `{ "workdays": [envoltorio, ...] }`): cada una lleva su firma.

## 3. Precios: devolver el id del inventario recibido

El inventario que el PC envía al celular (`inventory_snapshot`) ahora trae `snapshot_id`.
La app debe copiarlo en cada jornada como campo de primer nivel:

```json
{ "schema_version": 1, "catalog_snapshot_id": "<snapshot_id del último inventario cargado>", ... }
```

Con eso el PC revisa cada línea vendida contra **los precios que tenía el celular** y no
contra el catálogo actual (que pudo cambiar después). Si falta o no se reconoce, el PC usa
el catálogo actual. Las diferencias no bloquean la importación: se muestran al recibir la
jornada y quedan en la auditoría de cada venta.

## 4. Qué hace el PC

| Caso | Resultado |
|---|---|
| Archivo sin firma y "Exigir firma" apagado | Se acepta, marcado como *sin firma* |
| Archivo sin firma y "Exigir firma" encendido | Rechazado |
| Firmado por un celular no vinculado | Rechazado; la vista previa muestra la huella y un botón para vincularlo |
| Firmado por el celular vinculado | Se acepta |
| Firmado con otra clave para ese `device_id` | Rechazado (posible falsificación o reinstalación) |
| Celular revocado | Rechazado hasta volver a vincularlo |
| Contenido modificado después de firmar | Rechazado: la firma no coincide |

La vinculación, la revocación y el cambio de política quedan en la auditoría a nombre del
usuario con sesión.

## 5. Despliegue

1. **Hoy:** el PC acepta archivos firmados y sin firma ("Exigir firma" apagado por defecto).
2. Publicar la versión del celular que firma y devuelve `catalog_snapshot_id`.
3. Al recibir la primera jornada firmada de cada celular, vincularlo comparando la huella.
4. Cuando todos los celulares estén vinculados: Trabajadores → *Celulares vinculados* →
   activar **Exigir firma en todas las jornadas**.

## 6. Ejemplo de firma (Rust, lado Tauri del celular)

```rust
use ed25519_dalek::{Signer, SigningKey};

fn sign_workday(key: &SigningKey, workday_json: &str) -> serde_json::Value {
    serde_json::json!({
        "format": "cashflow-signed-workday",
        "format_version": 1,
        "algorithm": "ed25519",
        "public_key": hex::encode(key.verifying_key().to_bytes()),
        "signature": hex::encode(key.sign(workday_json.as_bytes()).to_bytes()),
        "payload": workday_json,
    })
}
```

Las pruebas del PC que fijan este contrato están en
`src-tauri/tests/workday_signing_integration.rs`.

## Vinculación de celulares nuevos (cambio 2026-12-21)

- **Un celular nuevo ya no se vincula solo.** Antes, `autoImport.ts` vinculaba automáticamente cualquier celular sin vincular cuyo `worker.id` fuera de un vendedor activo. Como la clave del APK es común, quien la tuviera podía firmar jornadas a nombre de un vendedor. Ahora esa jornada queda «sin vincular» (aviso arriba: «celular nuevo sin vincular · huella …») hasta que el administrador pulse **Aceptar este celular** (o **Vincular este celular** en Trabajadores → Sincronizar). Un celular ya vinculado con la misma clave sigue importando solo.
- **Riesgo residual (hallazgo 2):** `register_phone` crea un vendedor activo a partir de cualquier `Perfil_<ID>.json` que aparezca en la carpeta de Drive. Ya no basta para importar ventas (falta vincular el celular y comprobar la huella), pero quien tenga acceso de escritura a la carpeta puede hacer aparecer vendedores falsos en la lista. Mitigación: revisar Trabajadores y borrar los que no se reconozcan; no compartir la carpeta de Drive. Además, si la política «exigir firma» está apagada, un archivo **sin firma** sigue aceptándose (se activa sola al configurar Drive por primera vez; no la apagues).
