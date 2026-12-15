/**
 * Genera la semana de demostración del equipo: 6 jornadas firmadas (2026-12-09 a 2026-12-14)
 * por cada uno de los 5 vendedores = 30 archivos. NO toca la base de datos.
 *
 *   npm run demo:semana -- [--salida C:/.../demo-equipo/semana] [--drive "G:/Mi unidad/CashFlow-Sync"]
 *
 * Con --drive copia cada archivo a jornadas/<id>/ (escritura atómica .part -> .json, sin pisar nada).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEMO_PRODUCTS, barcodeOf, buildInventory } from '../src/demo/datosDemo';
import { EQUIPO, EQUIPO_DAY, buildMemberWorkday, memberStores, storeCoords, EQUIPO_STORES } from '../src/demo/equipoDemo';
import { asList, deviceKey, signDemoWorkdays, verifySignedFile } from '../src/demo/firmaDemo';
import { inspectLocal } from '../src/demo/inspeccion';
import { SEMANA_DAYS, planSemana } from '../src/demo/semanaDemo';
import { memberSeed } from '../src/demo/equipoDemo';
import { signedContent, workdaySyncName } from '../src/utils/driveSync';
import type { WorkdayExport } from '../src/types/workforce';
import { consolidate, haversineKm, previewImport, stockImpact, validateWorkday } from '../src/utils/workday';

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const base = 'C:/Users/toonk/Downloads/demo-equipo';
const outDir = resolve(option('salida') ?? join(base, 'semana'));
const driveRoot = option('drive');
const fail = (message: string): never => { throw new Error(message); };
const money = (value: number) => `$${new Intl.NumberFormat('es-CO').format(Math.round(value / 100))}`;
const MARK = '<!-- SEMANA-INICIO -->';

async function main() {
  mkdirSync(outDir, { recursive: true });
  const inventory = buildInventory();
  const shortOf = (sku: string) => DEMO_PRODUCTS.find(p => p.sku === sku)!.name;
  void shortOf;
  const files: { name: string; workerId: string; day: string; content: string; workday: WorkdayExport; exportShort: string }[] = [];
  const previewFiles: { fileName: string; raw: unknown }[] = [];
  const seenIds = new Set<string>();

  // IDs ya usados: las 5 jornadas del 12-15 y las de camilo.demo en Drive o en la carpeta del demo.
  const used = new Set<string>();
  const collect = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (!/^(semana|procesadas|rechazadas)$/.test(entry.name)) collect(path); continue; }
      if (!entry.name.endsWith('.json') || !entry.name.startsWith('Jornada_')) continue;
      try {
        const payload = JSON.parse(JSON.parse(readFileSync(path, 'utf8')).payload);
        used.add(payload.export_id); used.add(payload.shift.id);
      } catch { /* no es una jornada */ }
    }
  };
  collect(base);
  if (driveRoot) collect(join(driveRoot, 'jornadas'));
  if (used.size < 10) fail('No se leyeron las jornadas existentes del 12-15');

  for (const member of EQUIPO) {
    const key = deviceKey(memberSeed(member));
    let previous = '';
    for (const { day, plan } of planSemana(member)) {
      const { workday, visitPoints } = buildMemberWorkday(member, day, plan);
      // Tiendas: solo las 6 asignadas, una vez al día.
      const own = new Set(member.storeIds.map(String));
      const visited = workday.visits.map(visit => visit.customer_key.replace('TDA:', ''));
      if (visited.some(id => !own.has(id)) || new Set(visited).size !== visited.length) fail(`Tiendas inválidas ${member.worker.id} ${day}`);
      if (visited.length < 4 || visited.length > 6) fail(`Visitas fuera de 4-6: ${member.worker.id} ${day}`);
      for (const point of visitPoints) {
        const store = EQUIPO_STORES.find(item => item.id === point.storeId)!;
        const [lat, lng] = storeCoords(store);
        const meters = haversineKm(point, { latitude: lat, longitude: lng }) * 1000;
        if (meters > 60) fail(`Visita a ${Math.round(meters)} m: ${member.worker.id} ${day}`);
        if (point.longitude > -74.3) fail('Coordenada fuera del Tequendama');
      }
      for (const visit of workday.visits) {
        if (!visit.arrived_at || !visit.departed_at || Date.parse(visit.departed_at) <= Date.parse(visit.arrived_at)) fail(`Horas incompletas ${visit.id}`);
        if (!visit.arrived_at.startsWith(day) || !visit.departed_at.startsWith(day)) fail(`Visita fuera del día ${visit.id}`);
      }
      if (workday.shift.opened_at.slice(0, 10) !== day) fail('Turno en otro día');
      if (workday.source.device_id !== member.deviceId) fail('device_id inesperado');
      if (used.has(workday.export_id) || used.has(workday.shift.id) || seenIds.has(workday.export_id)) fail(`ID repetido ${workday.export_id}`);
      seenIds.add(workday.export_id);
      const signature = JSON.stringify(workday.sales.map(sale => sale.items.map(item => [item.barcode, item.quantity])));
      if (signature === previous) fail(`El día repite al anterior: ${member.worker.id} ${day}`);
      previous = signature;

      const [file] = asList(await signDemoWorkdays([workday], key));
      if (!verifySignedFile(file)) fail('Firma inválida');
      if (file.public_key !== key.publicKeyHex) fail('Clave distinta');
      const report = inspectLocal(file);
      if (!report.ok) fail(`No válida ${workday.export_id}: ${report.errors.join('; ')}`);
      const check = validateWorkday(JSON.parse(file.payload));
      if (check.errors.length > 0) fail(check.errors.join('; '));
      const name = workdaySyncName(workday);
      files.push({ name, workerId: member.worker.id, day, content: signedContent(file), workday, exportShort: workday.export_id });
      previewFiles.push({ fileName: name, raw: JSON.parse(file.payload) });
    }
  }
  if (files.length !== 30 || new Set(files.map(f => `${f.workerId}/${f.name}`)).size !== 30) fail('Debe haber 30 archivos distintos');

  // ---- Simulación con el código real del PC, sin base de datos ----
  const preview = previewImport(previewFiles, [], inventory.products, { knownWorkerIds: EQUIPO.map(m => m.worker.id) });
  const problems = preview.items.filter(item => item.status !== 'ready' || item.errors.length > 0 || item.warnings.length > 0);
  if (problems.length > 0) fail(`Avisos en la vista previa: ${JSON.stringify(problems.map(i => [i.fileName, i.status, i.errors, i.warnings]))}`);

  // Las 5 del 12-15 (ya existentes, solo lectura) para el escenario combinado.
  const today: WorkdayExport[] = EQUIPO.map(member => {
    const name = readdirSync(base).find(n => n.startsWith(`Jornada_${member.worker.id}_${EQUIPO_DAY}`)) ?? fail('Falta la del 12-15');
    return JSON.parse(JSON.parse(readFileSync(join(base, name), 'utf8')).payload) as WorkdayExport;
  });
  const week = files.map(f => f.workday);
  const preview35 = previewImport(
    [...previewFiles, ...today.map(w => ({ fileName: `hoy-${w.worker.id}`, raw: w }))], [], inventory.products,
    { knownWorkerIds: EQUIPO.map(m => m.worker.id) },
  );
  if (preview35.items.some(item => item.status !== 'ready')) fail('Las 35 juntas no quedan listas');

  const sold = (workdays: WorkdayExport[], barcode: string, filter?: (w: WorkdayExport) => boolean) =>
    workdays.filter(w => !filter || filter(w)).flatMap(w => w.sales).filter(s => s.status === 'completed')
      .flatMap(s => s.items).filter(i => i.barcode === barcode).reduce((n, i) => n + i.quantity, 0);
  const units = (w: WorkdayExport) => w.sales.filter(s => s.status === 'completed').reduce((n, s) => n + s.items.reduce((m, i) => m + i.quantity, 0), 0);
  const total = (w: WorkdayExport) => w.sales.filter(s => s.status === 'completed').reduce((n, s) => n + s.total, 0);

  // ---- Escritura local ----
  const manifest: Record<string, unknown>[] = [];
  for (const f of files) {
    writeFileSync(join(outDir, f.name), f.content);
    manifest.push({ file: f.name, worker: f.workerId, day: f.day, export_id: f.workday.export_id, shift_id: f.workday.shift.id,
      visits: f.workday.visits.length, sales: f.workday.sales.length, units: units(f.workday), total: total(f.workday) });
  }
  const stats = consolidate(week);
  const impact30 = stockImpact(week, inventory.products);
  const impact35 = stockImpact([...week, ...today], inventory.products);

  const productRows = (workdays: WorkdayExport[]) => DEMO_PRODUCTS.map(p => {
    const b = barcodeOf(p.sku);
    const s = sold(workdays, b);
    return { p, b, s, left: p.stock - s, ask: p.stock - s < 0 ? Math.ceil((s - p.stock) * 1.2) : 0 };
  });
  const rows30 = productRows(week);
  const rows35 = productRows([...week, ...today]);
  for (const row of rows30) {
    const imp = impact30.find(i => i.barcode === row.b);
    if (imp && imp.after !== row.left) fail('stockImpact no coincide');
  }
  for (const row of rows35) {
    const imp = impact35.find(i => i.barcode === row.b);
    if (imp && imp.after !== row.left) fail('stockImpact(35) no coincide');
  }
  const exceed = rows30.filter(r => r.s > r.p.stock).length;
  if (exceed < 3) fail('Deberían superar el stock varios productos');
  writeFileSync(join(outDir, 'resultados-esperados-semana.json'), `${JSON.stringify({
    consolidated: { workdays: stats.workdays, visits: stats.visits, invoicedVisits: stats.invoicedVisits, sales: stats.salesCount, total: stats.salesTotal },
    files: manifest,
    products30: rows30.map(r => ({ barcode: r.b, name: r.p.name, stock: r.p.stock, sold: r.s, left: r.left })),
    products35: rows35.map(r => ({ barcode: r.b, name: r.p.name, stock: r.p.stock, sold: r.s, left: r.left })),
  }, null, 2)}\n`);

  // ---- Drive (atómico: .part -> .json; no pisa nada) ----
  const drive: string[] = [];
  if (driveRoot) {
    for (const f of files) {
      const dir = join(driveRoot, 'jornadas', f.workerId);
      mkdirSync(dir, { recursive: true });
      const target = join(dir, f.name);
      if (existsSync(target)) fail(`Ya existe en Drive: ${target}`);
      const part = `${target}.part`;
      writeFileSync(part, f.content);
      renameSync(part, target);
      drive.push(target);
    }
  }

  // ---- LEEME ----
  const day = (w: WorkdayExport) => w.shift.opened_at.slice(0, 10);
  const L: string[] = [];
  L.push(MARK, '', '# Semana: 6 jornadas por vendedor (2026-12-09 a 2026-12-14)', '',
    `30 archivos firmados (5 vendedores x 6 días) en la carpeta \`semana/\` de aquí y copiados en Drive \`CashFlow-Sync/jornadas/<vendedor>/\`. Cada celular usa **la misma clave y device_id** (\`movil-<id>.demo\`) que el archivo del 2026-12-15, así que se vincula **una sola vez**. Nombre: \`Jornada_<id>_<AAAA-MM-DD>_expshift.json\` (los 8 primeros del export_id son «expshift» en todos; lo que distingue es la fecha). Cada jornada tiene su propio \`export_id\`/\`shift_id\` (\`exp-shift-<id>-<AAAAMMDD>-<AAAAMMDDhhmmss>\`), distintos de los del 12-15 y de camilo.demo. Visitas: 4 a 6 por día, solo a las 6 tiendas del vendedor, con llegada y salida y GPS a menos de 60 m. Estos archivos NO están importados.`, '',
    '## Qué hay en cada archivo (visitas / con venta / unidades / total)', '',
    '| Vendedor | ' + SEMANA_DAYS.map(d => d.slice(5)).join(' | ') + ' | Semana |', '|---|' + SEMANA_DAYS.map(() => '---|').join('') + '---|');
  for (const m of EQUIPO) {
    const mine = files.filter(f => f.workerId === m.worker.id).map(f => f.workday);
    const cell = (w: WorkdayExport) => `${w.visits.length}v / ${w.visits.filter(v => v.outcome === 'invoiced').length} ven / ${units(w)} u / ${money(total(w))}`;
    L.push(`| ${m.worker.name} (\`${m.worker.id}\`) | ${mine.map(cell).join(' | ')} | ${mine.reduce((n, w) => n + w.visits.length, 0)}v / ${mine.reduce((n, w) => n + units(w), 0)} u / ${money(mine.reduce((n, w) => n + total(w), 0))} |`);
  }
  L.push('', '### Total del equipo por día', '', '| Día | Visitas | Ventas | Unidades | Total |', '|---|---:|---:|---:|---:|');
  for (const d of SEMANA_DAYS) {
    const ws = week.filter(w => day(w) === d);
    L.push(`| ${d} | ${ws.reduce((n, w) => n + w.visits.length, 0)} | ${ws.reduce((n, w) => n + w.sales.length, 0)} | ${ws.reduce((n, w) => n + units(w), 0)} | ${money(ws.reduce((n, w) => n + total(w), 0))} |`);
  }
  L.push(`| **Semana** | **${stats.visits}** | **${stats.salesCount}** | **${week.reduce((n, w) => n + units(w), 0)}** | **${money(stats.salesTotal)}** |`, '',
    '### Archivos', '', '| Archivo | export_id | Visitas | Ventas | Unidades | Total |', '|---|---|---:|---:|---:|---:|',
    ...files.map(f => `| \`${f.name}\` | \`${f.workday.export_id}\` | ${f.workday.visits.length} | ${f.workday.sales.length} | ${units(f.workday)} | ${money(total(f.workday))} |`), '',
    '## Unidades vendidas por producto y vendedor (30 jornadas)', '',
    '| Producto | ' + EQUIPO.map(m => m.worker.id.replace('.demo', '')).join(' | ') + ' | Total |', '|---|' + EQUIPO.map(() => '---:|').join('') + '---:|',
    ...rows30.map(r => `| ${r.p.name} | ${EQUIPO.map(m => sold(week, r.b, w => w.worker.id === m.worker.id)).join(' | ')} | ${r.s} |`), '',
    '## Existencias iniciales contra lo que quedaría', '',
    '«Solo las 30» = importar únicamente estas. «30 + las 5 del 12-15» = además las 5 de hoy. Negativo = panel «Pedido para reponer» (sugerido = faltante + 20 %, hacia arriba).', '',
    '| Producto | Existencias | Vendidas (30) | Queda (30) | Pedir (30) | Vendidas (35) | Queda (30 + 5 de hoy) | Pedir (35) |', '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...rows30.map((r, i) => `| ${r.p.name} | ${r.p.stock} | ${r.s} | ${r.left} | ${r.ask || '-'} | ${rows35[i].s} | ${rows35[i].left} | ${rows35[i].ask || '-'} |`), '',
    `En negativo con las 30: **${rows30.filter(r => r.left < 0).length}** productos (unidades a pedir: ${rows30.reduce((n, r) => n + r.ask, 0)}). Con las 35: **${rows35.filter(r => r.left < 0).length}** (unidades a pedir: ${rows35.reduce((n, r) => n + r.ask, 0)}). Si además reintentas las ventas pendientes de camilo.demo, su descuento se suma.`, '',
    '## Cómo importarlas desde el PC', '',
    '1. Espera a que Drive para escritorio sincronice (carpeta `CashFlow-Sync/jornadas/<vendedor>/`).',
    '2. PC → **Trabajadores** → **Recepción de jornadas** → **«Traer de Drive»**: deben aparecer **30 nuevas** (más las del 12-15 si no las has traído).',
    '3. La primera vez, cada celular pide **«Vincular este celular»**; compara la huella y púlsalo (una sola vez por celular; sirve para todas sus jornadas):',
    '', '| Vendedor | Huella |', '|---|---|',
    ...EQUIPO.map(m => `| ${m.worker.name} (\`${m.deviceId}\`) | \`${deviceKey(memberSeed(m)).fingerprint}\` |`), '',
    '4. Orden recomendado: del **09 al 14** (de la más antigua a la más reciente), para que el stock baje día a día como en la vida real; la última y las del 12-15 son las que más negativo dejan.',
    '5. Al importar aparece el panel **«Pedido para reponer»** con los productos que quedan en negativo (ver tabla de arriba).',
    '6. Regenerar: `npm run demo:semana -- --drive "G:/Mi unidad/CashFlow-Sync"` en el repo `wt-equipo-movil` (es determinista; no pisa archivos que ya existan en Drive). Ojo: `npm run demo:equipo` reescribe este LEEME y quita esta sección.', '');
  const leeme = join(base, 'LEEME.md');
  const current = readFileSync(leeme, 'utf8');
  const cut = current.indexOf(MARK);
  writeFileSync(leeme, `${(cut >= 0 ? current.slice(0, cut) : `${current.trimEnd()}\n\n`)}${L.join('\n')}`);

  console.log(`Listo: ${files.length} jornadas en ${outDir}${driveRoot ? ` y ${drive.length} en Drive` : ''}`);
  console.log(`Semana: ${stats.visits} visitas, ${stats.salesCount} ventas, ${money(stats.salesTotal)}`);
  for (const r of rows30) console.log(`${r.p.name}: stock ${r.p.stock} vendidas ${r.s} queda ${r.left} | con hoy ${rows35[DEMO_PRODUCTS.indexOf(r.p)].left}`);
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
