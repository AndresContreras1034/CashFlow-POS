/**
 * Genera los datos de demostración (dulcería colombiana, un vendedor, una semana
 * de ventas que supera el inventario). Ver `docs/DATOS-DEMO.md`.
 *
 *   npm run demo:datos                      -> escribe en demo-datos/
 *   npm run demo:datos -- --salida C:/otra  -> escribe en otra carpeta
 *
 * Solo escribe archivos en la carpeta de salida; no abre ninguna base de datos.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  DEMO_BUSINESS, DEMO_DAYS, DEMO_DEVICE_ID, DEMO_PRODUCTS, DEMO_WORKER,
  barcodeOf, buildDemoWorkdays, buildInventory, buildSetupFile, expectedResults, resultsMarkdown,
} from '../src/demo/datosDemo';
import { asList, deviceKey, signDemoWorkdays, verifySignedFile } from '../src/demo/firmaDemo';
import { inspectLocal } from '../src/demo/inspeccion';
import { safeId, signedContent, workdaySyncName } from '../src/utils/driveSync';

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const outDir = resolve(option('salida') ?? 'demo-datos');
const updateDocs = option('salida') === undefined;

const write = (path: string, content: string | Uint8Array) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
};
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

const xml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const column = (index: number) => String.fromCharCode(65 + index);

/** Rellena la hoja PRODUCTOS de `plantilla_inventario.xlsx` (mismas 12 columnas que lee el PC). */
function buildProductsXlsx(): Uint8Array {
  const files = unzipSync(new Uint8Array(readFileSync('plantilla_inventario.xlsx')));
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  const text = (ref: string, value: string) => `<c r="${ref}" t="inlineStr"><is><t>${xml(value)}</t></is></c>`;
  const number = (ref: string, value: number) => `<c r="${ref}"><v>${value}</v></c>`;
  const rows = DEMO_PRODUCTS.map((product, index) => {
    const row = index + 2;
    const cells = [
      text(`A${row}`, product.name),
      text(`B${row}`, 'Demo'),
      text(`C${row}`, product.category),
      text(`D${row}`, ''),
      text(`E${row}`, `DEMO-${product.sku}`),
      text(`F${row}`, barcodeOf(product.sku)),
      number(`G${row}`, product.price),
      number(`H${row}`, product.cost),
      number(`I${row}`, product.stock),
      number(`J${row}`, product.stockMin),
      text(`K${row}`, ''),
      text(`L${row}`, 'No'),
    ];
    return `<row r="${row}" spans="1:12">${cells.join('')}</row>`;
  });
  const patched = sheet
    .replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:${column(11)}${DEMO_PRODUCTS.length + 1}"/>`)
    .replace('</row></sheetData>', `</row>${rows.join('')}</sheetData>`);
  if (patched === sheet) throw new Error('No se pudo rellenar la plantilla de inventario.');
  files['xl/worksheets/sheet1.xml'] = strToU8(patched);
  return zipSync(files);
}

async function main() {
  rmSync(join(outDir, 'jornadas'), { recursive: true, force: true });
  rmSync(join(outDir, 'CashFlow-Sync'), { recursive: true, force: true });

  const key = deviceKey();
  const inventory = buildInventory();
  const setup = buildSetupFile();
  const workdays = buildDemoWorkdays();
  const results = expectedResults(workdays);
  const inventoryName = `Inventario_${inventory.generated_on}_demo.json`;
  const setupName = `Configuracion_${safeId(DEMO_WORKER.id)}.json`;

  write(join(outDir, inventoryName), json(inventory));
  write(join(outDir, setupName), json(setup));
  write(join(outDir, 'productos-pc.xlsx'), buildProductsXlsx());

  // Cada día firmado por separado, como lo sube el celular; y la semana en un solo archivo.
  for (const workday of workdays) {
    const [file] = asList(await signDemoWorkdays([workday], key));
    if (!verifySignedFile(file)) throw new Error(`Firma inválida: ${workday.export_id}`);
    const report = inspectLocal(file);
    if (!report.ok) throw new Error(`Jornada ${workday.export_id} no válida: ${report.errors.join('; ')}`);
    const name = workdaySyncName(workday);
    write(join(outDir, 'jornadas', name), signedContent(file));
    write(join(outDir, 'CashFlow-Sync', 'jornadas', safeId(DEMO_WORKER.id), name), signedContent(file));
  }
  const week = await signDemoWorkdays(workdays, key);
  write(join(outDir, 'Semana-completa_firmada.json'), json(week));
  write(join(outDir, 'CashFlow-Sync', 'inventario', inventoryName), json(inventory));
  write(join(outDir, 'CashFlow-Sync', 'inventario', setupName), json(setup));

  write(join(outDir, 'celular-de-prueba.json'), json({
    device_id: DEMO_DEVICE_ID,
    public_key: key.publicKeyHex,
    fingerprint: key.fingerprint,
    label: 'Celular de prueba (demo)',
    worker: { id: DEMO_WORKER.id, name: DEMO_WORKER.name },
    business: DEMO_BUSINESS,
  }));
  write(join(outDir, 'resultados-esperados.json'), json(results));
  const markdown = resultsMarkdown(results);
  write(join(outDir, 'resultados-esperados.md'), `${markdown}\n`);

  if (updateDocs) {
    const docPath = resolve('docs', 'DATOS-DEMO.md');
    try {
      const doc = readFileSync(docPath, 'utf8');
      const next = doc
        .replace(/(<!-- RESULTADOS:INICIO -->)[\s\S]*?(<!-- RESULTADOS:FIN -->)/, `$1\n${markdown}\n$2`)
        .replace(/(<!-- DISPOSITIVO:INICIO -->)[\s\S]*?(<!-- DISPOSITIVO:FIN -->)/,
          `$1\n- Identificador del celular (\`device_id\`): \`${DEMO_DEVICE_ID}\`\n`
          + `- Huella: \`${key.fingerprint}\`\n- Clave pública: \`${key.publicKeyHex}\`\n$2`);
      if (next !== doc) writeFileSync(docPath, next);
    } catch {
      // Sin documento no hay nada que actualizar.
    }
  }

  console.log(`Listo: ${workdays.length} jornadas firmadas y ${DEMO_PRODUCTS.length} productos en ${outDir}`);
  console.log(`Días: ${DEMO_DAYS[0]} a ${DEMO_DAYS[DEMO_DAYS.length - 1]}. Huella del celular de prueba: ${key.fingerprint}`);
  console.log(`Productos que se pasan del inventario: ${results.overProducts} de ${results.products.length}`);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
