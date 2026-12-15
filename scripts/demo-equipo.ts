/**
 * Genera el escenario «equipo» de demostración: 5 jornadas firmadas (una por
 * vendedor), el SQL que prepara la base del PC y el LEEME para el usuario.
 *
 *   npm run demo:equipo                         -> escribe en C:/Users/toonk/Downloads/demo-equipo
 *   npm run demo:equipo -- --salida C:/otra --sql ruta/demo-equipo-preparar.sql
 *
 * No abre ninguna base de datos: solo escribe archivos. Ver `docs/DATOS-DEMO.md`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DEMO_PRODUCTS, barcodeOf, buildInventory, cents } from '../src/demo/datosDemo';
import {
  EQUIPO, EQUIPO_BUSINESS, EQUIPO_DAY, EQUIPO_STORES, MUNICIPIOS, buildMemberWorkday, equipoResults,
  memberSeed, memberStores, storeAddress, storeCoords,
} from '../src/demo/equipoDemo';
import { asList, deviceKey, signDemoWorkdays, verifySignedFile } from '../src/demo/firmaDemo';
import { inspectLocal } from '../src/demo/inspeccion';
import { signedContent, workdaySyncName } from '../src/utils/driveSync';
import { consolidate, previewImport, stockImpact } from '../src/utils/workday';
import { haversineKm } from '../src/utils/workday';

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const outDir = resolve(option('salida') ?? 'C:/Users/toonk/Downloads/demo-equipo');
const sqlPath = option('sql');

const write = (path: string, content: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const money = (value: number) => `$${new Intl.NumberFormat('es-CO').format(Math.round(value / 100))}`;
const sqlText = (value: string) => `'${value.replace(/'/g, "''")}'`;
const fail = (message: string): never => { throw new Error(message); };

async function main() {
  // ---- Validación de ubicaciones ----
  const perWorker = new Map<string, number>();
  for (const member of EQUIPO) {
    if (member.storeIds.length !== 6) fail(`${member.worker.id} no tiene 6 tiendas`);
    perWorker.set(member.worker.id, member.storeIds.length);
  }
  const assigned = EQUIPO.flatMap(member => member.storeIds);
  if (new Set(assigned).size !== 30 || assigned.length !== 30) fail('Las 30 tiendas deben asignarse una sola vez');
  for (const store of EQUIPO_STORES) {
    const [lat, lng] = storeCoords(store);
    const { center, radius } = MUNICIPIOS[store.municipio];
    const meters = haversineKm({ latitude: lat, longitude: lng }, { latitude: center[0], longitude: center[1] }) * 1000;
    if (meters > radius) fail(`${store.name} queda a ${Math.round(meters)} m del centro de ${store.municipio}`);
    // Bogotá está cerca de -74.08; el Tequendama, al oeste de -74.30.
    if (lng > -74.3 || lat > 4.7 || lat < 4.45) fail(`${store.name} queda fuera de la zona del Tequendama`);
  }
  const names = new Set(EQUIPO_STORES.map(store => store.name));
  if (names.size !== 30) fail('Nombres de tienda repetidos');

  // ---- Jornadas firmadas ----
  const inventory = buildInventory();
  const workdays = [];
  const devices = [];
  const written: { file: string; workerId: string }[] = [];
  const previewFiles = [];
  for (const member of EQUIPO) {
    const key = deviceKey(memberSeed(member));
    const { workday, visitPoints } = buildMemberWorkday(member);
    for (const point of visitPoints) {
      const store = EQUIPO_STORES.find(item => item.id === point.storeId)!;
      const [lat, lng] = storeCoords(store);
      const meters = haversineKm(point, { latitude: lat, longitude: lng }) * 1000;
      if (meters > 60) fail(`La visita ${point.visitId} queda a ${Math.round(meters)} m de la tienda`);
    }
    for (const visit of workday.visits) {
      if (!visit.departed_at) fail(`Visita sin salida: ${visit.id}`);
      if (Date.parse(visit.departed_at) <= Date.parse(visit.arrived_at)) fail(`Salida anterior a la llegada: ${visit.id}`);
    }
    if (workday.source.device_id !== member.deviceId) fail('device_id inesperado');
    const [file] = asList(await signDemoWorkdays([workday], key));
    if (!verifySignedFile(file)) fail(`Firma inválida: ${workday.export_id}`);
    const report = inspectLocal(file);
    if (!report.ok) fail(`Jornada ${workday.export_id} no válida: ${report.errors.join('; ')}`);
    const name = workdaySyncName(workday);
    write(join(outDir, name), signedContent(file));
    written.push({ file: name, workerId: member.worker.id });
    previewFiles.push({ fileName: name, raw: JSON.parse(file.payload) });
    workdays.push(workday);
    devices.push({
      device_id: member.deviceId, public_key: key.publicKeyHex, fingerprint: key.fingerprint,
      label: `Celular de prueba (demo) - ${member.worker.name}`, worker: member.worker,
    });
  }

  // ---- Simulación del consolidado con el código real del PC (sin base de datos) ----
  const preview = previewImport(previewFiles, [], inventory.products, { knownWorkerIds: EQUIPO.map(member => member.worker.id) });
  const problems = preview.items.filter(item => item.status !== 'ready' || item.errors.length > 0 || item.warnings.length > 0);
  if (problems.length > 0) fail(`Avisos en la vista previa: ${JSON.stringify(problems.map(item => [item.fileName, item.status, item.errors, item.warnings]))}`);
  const stats = consolidate(workdays);
  const impact = stockImpact(workdays, inventory.products);
  const results = equipoResults(workdays);
  if (stats.salesTotal !== results.members.reduce((sum, row) => sum + row.total, 0)) fail('El consolidado no coincide con los totales');
  const negatives = results.products.filter(product => product.shortfall > 0);
  if (negatives.length !== impact.filter(row => row.negative).length) fail('Productos en negativo distintos entre simulaciones');
  if (negatives.length < 3) fail('Debería haber varios productos en negativo');

  // ---- Archivos de apoyo ----
  write(join(outDir, 'celulares-de-prueba.json'), json(devices));
  write(join(outDir, 'resultados-esperados.json'), json({
    day: EQUIPO_DAY,
    consolidated: { workdays: stats.workdays, visits: stats.visits, invoicedVisits: stats.invoicedVisits, sales: stats.salesCount, total: stats.salesTotal, byMethod: stats.byMethod },
    ...results,
  }));

  // ---- SQL de preparación (idempotente, una transacción) ----
  const sql: string[] = [];
  sql.push(
    '-- Escenario «equipo» de demo: 5 vendedores, 30 tiendas del Tequendama con ubicación, 10 productos de',
    '-- dulcería y los 5 celulares de prueba vinculados. Generado por scripts/demo-equipo.ts (repo del celular).',
    '-- Una sola transacción e idempotente. NO importa ventas: eso lo hace el usuario a mano.',
    '-- Solo toca datos de demo: trabajadores *.demo, clientes 9101-9130, códigos 77099000..., celulares movil-*.demo.',
    'BEGIN;', '',
    'CREATE TEMP TABLE demo_products (barcode text, name text, stock int, price bigint) ON COMMIT DROP;',
    'INSERT INTO demo_products VALUES',
    DEMO_PRODUCTS.map(p => ` (${sqlText(barcodeOf(p.sku))},${sqlText(p.name)},${p.stock},${cents(p.price)})`).join(',\n') + ';', '',
    `DO $$
DECLARE r record; pid int;
        cat_id int := (SELECT id FROM categories WHERE name = 'Dulces y chocolates');
BEGIN
  IF cat_id IS NULL THEN RAISE EXCEPTION 'Falta la categoría Dulces y chocolates'; END IF;
  FOR r IN SELECT * FROM demo_products LOOP
    IF NOT EXISTS (SELECT 1 FROM product_variants WHERE barcode = r.barcode) THEN
      INSERT INTO products (category_id, name, brand) VALUES (cat_id, r.name, 'Demo') RETURNING id INTO pid;
      INSERT INTO product_variants (product_id, attributes, sku, barcode, price, cost, stock, stock_min)
      VALUES (pid, '{}'::jsonb, 'DEMO-' || right(r.barcode, 4), r.barcode, r.price, (r.price * 0.7)::bigint, r.stock, 0);
    END IF;
  END LOOP;
END $$;`, '',
    '-- Vendedores (trabajadores de campo).',
    'INSERT INTO field_workers (id, name, role, is_active) VALUES',
    EQUIPO.map(m => ` (${sqlText(m.worker.id)},${sqlText(m.worker.name)},'Vendedor',TRUE)`).join(',\n'),
    'ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role, is_active = TRUE, updated_at = NOW();', '',
    '-- Tiendas de barrio: el municipio es lo que va tras la última coma de la dirección.',
    'INSERT INTO customers (id, name, phone, address, notes, created_by, is_active) VALUES',
    EQUIPO_STORES.map(st => ` (${st.id},${sqlText(st.name)},${sqlText(st.phone)},${sqlText(storeAddress(st))},'Tienda demo de ruta','demo',TRUE)`).join(',\n'),
    'ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, phone = EXCLUDED.phone, address = EXCLUDED.address, is_active = TRUE;', '',
    '-- Ubicación: el servidor la conoce por workday_customers (clave TDA:<id>, la de la ruta enviada al celular).',
    'INSERT INTO workday_customers (device_id, customer_key, customer_id, latitude, longitude) VALUES',
    EQUIPO.flatMap(m => memberStores(m).map(st => {
      const [lat, lng] = storeCoords(st);
      return ` (${sqlText(m.deviceId)},'TDA:${st.id}',${st.id},${lat},${lng})`;
    })).join(',\n'),
    'ON CONFLICT (device_id, customer_key) DO UPDATE SET customer_id = EXCLUDED.customer_id, latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude;', '',
    'INSERT INTO route_assignments (customer_id, worker_id) VALUES',
    EQUIPO.flatMap(m => m.storeIds.map(id => ` (${id},${sqlText(m.worker.id)})`)).join(',\n'),
    'ON CONFLICT (customer_id) DO UPDATE SET worker_id = EXCLUDED.worker_id;', '',
    '-- Celulares de prueba ya vinculados (misma huella que calcula el PC: 16 hex del SHA-256 de la clave pública).',
    'INSERT INTO workday_devices (device_id, public_key, fingerprint, label, paired_by) VALUES',
    devices.map(d => ` (${sqlText(d.device_id)},${sqlText(d.public_key)},${sqlText(d.fingerprint)},${sqlText(d.label)},'demo')`).join(',\n'),
    'ON CONFLICT (device_id) DO UPDATE SET public_key = EXCLUDED.public_key, fingerprint = EXCLUDED.fingerprint,',
    '  label = EXCLUDED.label, paired_by = EXCLUDED.paired_by, paired_at = NOW(), revoked_by = NULL, revoked_at = NULL;', '',
    'COMMIT;', '',
  );
  if (sqlPath) write(resolve(sqlPath), sql.join('\n'));

  // ---- LEEME ----
  const byId = new Map(EQUIPO.map(member => [member.worker.id, member]));
  const lines: string[] = [];
  lines.push(
    '# Demo del equipo: 5 vendedores en el Tequendama', '',
    `Jornada del **${EQUIPO_DAY}**, firmada por el celular de cada vendedor. ${EQUIPO_BUSINESS}.`,
    'Estos archivos NO están importados: los importas tú a mano (ver «Cómo importarlos»).', '',
    '## Qué contiene cada archivo', '',
    '| Archivo | Vendedor | Celular (device_id) | Huella | Tiendas | Visitas | Con venta | Ventas | Unidades | Total vendido |',
    '|---|---|---|---|---|---|---:|---:|---:|---:|',
  );
  for (const [index, member] of EQUIPO.entries()) {
    const row = results.members[index];
    const device = devices[index];
    const municipios = [...new Set(memberStores(member).map(store => store.municipio))].join(' y ');
    lines.push(`| \`${written[index].file}\` | ${member.worker.name} (\`${member.worker.id}\`) | \`${device.device_id}\` | \`${device.fingerprint}\` | ${municipios} (6) | ${row.visits} | ${row.invoiced} | ${row.sales} | ${row.units} | ${money(row.total)} |`);
  }
  lines.push(
    `| **Equipo** | | | | 30 | **${stats.visits}** | **${stats.invoicedVisits}** | **${stats.salesCount}** | **${results.members.reduce((n, r) => n + r.units, 0)}** | **${money(stats.salesTotal)}** |`, '',
    'Cada visita trae hora de llegada y de salida y la coordenada GPS cerca de la tienda (a menos de 60 m). Las visitas sin venta traen su motivo (cerrado, ya tiene mercancía, precio, no estaba el dueño).',
    'Por política del celular, una tienda se visita una vez al día: por eso cada vendedor tiene 5 o 6 visitas (6 tiendas asignadas).', '',
    '## Los 5 celulares ya están vinculados', '',
    'Quedaron vinculados en la base con su huella; al importar no te pedirá «Vincular». Si la huella que ves en pantalla no coincide con esta tabla, no es el archivo de este escenario.', '',
    '| Celular | Huella |', '|---|---|',
    ...devices.map(device => `| \`${device.device_id}\` | \`${device.fingerprint}\` |`), '',
    '## Totales esperados por producto', '',
    'Existencias iniciales en el PC = las del inventario demo. Si todo el equipo se importa:', '',
    '| Producto | Código | Existencias | ' + EQUIPO.map(m => m.worker.id.replace('.demo', '')).join(' | ') + ' | Vendidas | Queda | Faltante | Pedir (sugerido) | Ingreso |',
    '|---|---|---:|' + EQUIPO.map(() => '---:|').join('') + '---:|---:|---:|---:|---:|',
    ...results.products.map(product =>
      `| ${product.name} | ${product.barcode} | ${product.stock} | ${EQUIPO.map(m => product.bySeller[m.worker.id] ?? 0).join(' | ')} | ${product.sold} | ${product.balance} | ${product.shortfall || '-'} | ${product.suggested || '-'} | ${money(product.revenue)} |`),
    '',
    `Productos que quedan en negativo (panel «Pedido para reponer»): **${negatives.length}**.`, '',
    ...negatives.map(product => `- ${product.name}: quedan en **${product.balance}** (faltan ${product.shortfall}; sugerido pedir ${product.suggested}).`),
    '',
    `Unidades a pedir (suma de lo sugerido): **${negatives.reduce((n, product) => n + product.suggested, 0)}**. Cantidad sugerida = faltante + 20 % (sin mínimo de stock), redondeado hacia arriba.`, '',
    '## Cómo importarlos', '',
    '1. Abre el PC → **Trabajadores** → **Recepción de jornadas**.',
    '2. Selecciona los 5 archivos `Jornada_*_2026-12-15_*.json` de esta carpeta (o uno por uno).',
    '3. En «Revisa antes de agregar» deben verse **5 de 5** listos, sin avisos de «sin hora de salida» y sin el candado de firma.',
    '4. Agrégalos. Al terminar aparece el panel **Pedido para reponer** con los productos de arriba.',
    `5. Para repetir la prueba: ejecuta \`scripts/sql/demo-equipo-reversa.sql\` (quita las ventas importadas del equipo y las deja listas otra vez) y vuelve a importar.`, '',
    '## Dónde están las tiendas', '',
    '| Vendedor | Tienda | Dirección | Latitud | Longitud |', '|---|---|---|---:|---:|',
    ...EQUIPO.flatMap(member => memberStores(member).map(store => {
      const [lat, lng] = storeCoords(store);
      return `| ${member.worker.name} | ${store.name} (${store.id}) | ${storeAddress(store)} | ${lat} | ${lng} |`;
    })),
    '',
    '_Nombres, teléfonos y direcciones son inventados; las coordenadas caen en el casco urbano de cada municipio._', '',
    '## Claves de prueba', '',
    'Cada celular de prueba firma con una clave fija derivada de su identificador (no es un secreto, solo sirve para la demo). El generador es `npm run demo:equipo` en el repo del celular (`scripts/demo-equipo.ts`).', '',
  );
  void byId;
  write(join(outDir, 'LEEME.md'), lines.join('\n'));

  console.log(`Listo: ${written.length} jornadas firmadas en ${outDir}`);
  console.log(`Total ${money(stats.salesTotal)} · ${stats.salesCount} ventas · ${stats.visits} visitas · en negativo: ${negatives.map(p => `${p.name} ${p.balance}`).join('; ')}`);
  for (const device of devices) console.log(`${device.device_id}  ${device.fingerprint}`);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
