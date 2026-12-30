# PostgreSQL incluido

Esta carpeta recibe los binarios de PostgreSQL que el instalador empaqueta para
la **base incluida** (ver `docs/BASE_INCLUIDA.md`). No se versionan: se
descargan con

```powershell
node scripts/fetch-postgres.mjs
```

Sin ellos la app compila y funciona igual, pero el asistente de conexión no
ofrece la opción "Base incluida".
