/**
 * Versión 2026-12-21b. Cambios respecto a la anterior (compatibles: el APK v11 y el PC siguen igual):
 *  - Topes de escritura del celular (KEY): máx. 400 archivos por carpeta de vendedor en jornadas/,
 *    3000 en jornadas/, 500 carpetas de vendedor y 500 archivos en avances/; con error claro.
 *  - `list` y `list_tree` ya no fallan con «Demasiados archivos»: devuelven hasta 5000 y, si hubo más,
 *    agregan `truncated: true` (campo extra que los clientes ignoran).
 *  - Retención del archivo de inventario/configuración: de 30 a 3 días (nada lo lee).
 *  - La KEY ya no lee configuracion/<id>/archivo, ni Jornada_* de jornadas/, ni en rechazadas/ algo
 *    que no sea la nota *.motivo.txt; Perfil_* no se puede reemplazar desde el celular; los archivos
 *    Perfil_/EnVivo_/Ubicacion_<id> solo se escriben en la carpeta jornadas/<id>.
 *  - Claves comparadas en tiempo constante.
 *  - Limpieza nocturna: vuelve a leer la fecha dentro del candado antes de borrar.
 *  - `batch`: máx. 40 MB de contenido por llamada (se rechaza completo, antes de ejecutar nada).
 *
 * CashFlow-Sync: puente entre CashFlow POS (celular y PC) y la carpeta de Drive del negocio.
 * Se pega en https://script.google.com con la cuenta de Google del negocio (una cuenta solo
 * para la app). La carpeta `CashFlow-Sync` debe estar en «Mi unidad» de esa cuenta (una sola).
 * Instrucciones en docs/SINCRONIZACION-DRIVE-CELULAR.md.
 *
 * Un solo script, dos claves:
 *  - KEY        (celulares, va dentro del APK): leer; escribir solo en jornadas/ y avances/.
 *  - ADMIN_KEY  (solo el PC, nunca se reparte): listar todo, leer, escribir y borrar en toda la
 *               carpeta. Con ella el PC no necesita «Drive para escritorio».
 * Un celular perdido nunca puede borrar el inventario.
 */
var ROOT_NAME = 'CashFlow-Sync';
var MAX_ENTRIES = 5000;
var MAX_CONTENT = 20 * 1024 * 1024;
/** Contenido total (caracteres) que puede llevar una llamada `batch`. */
var MAX_BATCH_CONTENT = 40 * 1024 * 1024;
/** Topes de lo que el celular (KEY) puede crear; el PC (ADMIN_KEY) no tiene tope. */
var MAX_PER_VENDOR = 1500;
var MAX_JORNADAS_TOTAL = 3000;
var MAX_VENDOR_DIRS = 500;
var MAX_AVANCES_TOTAL = 500;

/** Ejecutar una vez desde el editor: crea las dos claves, las muestra y programa la limpieza. */
function configurar() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('KEY')) props.setProperty('KEY', newKey());
  if (!props.getProperty('ADMIN_KEY')) props.setProperty('ADMIN_KEY', newKey());
  // Primero las claves: aunque falte la carpeta, el vendedor las ve y las puede copiar.
  Logger.log('Clave del CELULAR (va en el APK): ' + props.getProperty('KEY'));
  Logger.log('Clave del PC (no se reparte): ' + props.getProperty('ADMIN_KEY'));
  try {
    Logger.log('Carpeta: ' + rootFolder().getName());
  } catch (error) {
    Logger.log('ATENCIÓN: ' + error.message + ' Créala en Mi unidad y vuelve a ejecutar configurar.');
  }
  programarLimpieza();
}

function newKey() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

/**
 * La carpeta raíz. Su ID se guarda en la caché del script (30 min) para no buscarla por nombre
 * en cada llamada; si ya no existe o está en la papelera, se vuelve a buscar por nombre.
 * Dentro de una misma ejecución se reutiliza el objeto ya encontrado.
 */
var ROOT_CACHE_KEY = 'ROOT_ID';
var ROOT_CACHE_SECONDS = 1800;
var rootMemo = null;

function rootCache() {
  try { return typeof CacheService !== 'undefined' ? CacheService.getScriptCache() : null; } catch (error) { return null; }
}

function rootFolder() {
  if (rootMemo) return rootMemo;
  var cache = rootCache();
  var cachedId = cache ? cache.get(ROOT_CACHE_KEY) : null;
  if (cachedId) {
    try {
      var cached = DriveApp.getFolderById(cachedId);
      if (!cached.isTrashed()) { rootMemo = cached; return cached; }
    } catch (error) { /* ya no existe: se busca por nombre */ }
    try { cache.remove(ROOT_CACHE_KEY); } catch (error) { /* sin caché no pasa nada */ }
  }
  var found = DriveApp.getRootFolder().getFoldersByName(ROOT_NAME);
  if (!found.hasNext()) throw new Error('No existe la carpeta ' + ROOT_NAME + ' en Mi unidad.');
  var folder = found.next();
  if (found.hasNext()) throw new Error('Hay más de una carpeta ' + ROOT_NAME + ' en Mi unidad; deja solo una.');
  if (cache) { try { cache.put(ROOT_CACHE_KEY, folder.getId(), ROOT_CACHE_SECONDS); } catch (error) { /* opcional */ } }
  rootMemo = folder;
  return folder;
}

/** La más antigua con ese nombre (Drive permite repetidas). */
function childFolder(parent, name) {
  var found = parent.getFoldersByName(name);
  var best = null;
  var bestDate = null;
  while (found.hasNext()) {
    var folder = found.next();
    if (!best) { best = folder; continue; }
    // La fecha solo se pide si hay repetidas, y una vez por carpeta.
    if (bestDate === null) bestDate = best.getDateCreated();
    var date = folder.getDateCreated();
    if (date < bestDate) { best = folder; bestDate = date; }
  }
  return best;
}

function newestByName(folder, name) {
  var found = folder.getFilesByName(name);
  var best = null;
  var bestDate = null;
  while (found.hasNext()) {
    var file = found.next();
    if (!best) { best = file; continue; }
    // La fecha solo se pide si hay repetidos, y una vez por archivo.
    if (bestDate === null) bestDate = best.getLastUpdated();
    var date = file.getLastUpdated();
    if (date > bestDate) { best = file; bestDate = date; }
  }
  return best;
}

/** Cada tramo es un nombre simple: nada de `..`, barras ni rutas que salgan de CashFlow-Sync. */
function checkSegment(segment) {
  var text = String(segment);
  if (!text || text === '.' || text === '..' || /[\/\\:]/.test(text) || text.length > 200) {
    throw new Error('Ruta no válida.');
  }
  return text;
}

function walk(path, create) {
  var folder = rootFolder();
  for (var i = 0; i < path.length; i++) {
    var name = checkSegment(path[i]);
    var next = childFolder(folder, name);
    if (!next) {
      if (!create) return null;
      next = folder.createFolder(name);
    }
    folder = next;
  }
  return folder;
}

/** Un solo nivel: lo que usa el celular. Con más de MAX_ENTRIES devuelve las primeras y `truncated`. */
function listEntries(folder) {
  var state = { entries: [], truncated: false };
  if (!folder) return state;
  var folders = folder.getFolders();
  while (folders.hasNext()) {
    if (state.entries.length >= MAX_ENTRIES) { state.truncated = true; return state; }
    var d = folders.next();
    state.entries.push({ name: d.getName(), isDir: true, lastModified: d.getLastUpdated().getTime(), size: 0 });
  }
  var files = folder.getFiles();
  while (files.hasNext()) {
    if (state.entries.length >= MAX_ENTRIES) { state.truncated = true; return state; }
    var f = files.next();
    state.entries.push({ name: f.getName(), isDir: false, lastModified: f.getLastUpdated().getTime(), size: f.getSize() });
  }
  return state;
}

/**
 * Todos los archivos bajo `folder`, con su ruta relativa a CashFlow-Sync: lo que usa el PC.
 * Con más de MAX_ENTRIES deja de listar y marca `state.truncated` (no lanza error).
 */
function collect(folder, prefix, state) {
  var files = folder.getFiles();
  while (files.hasNext()) {
    if (state.entries.length >= MAX_ENTRIES) { state.truncated = true; return; }
    var f = files.next();
    state.entries.push({ path: prefix.concat([f.getName()]).join('/'), size: f.getSize(), lastModified: f.getLastUpdated().getTime() });
  }
  var folders = folder.getFolders();
  while (folders.hasNext()) {
    var d = folders.next();
    collect(d, prefix.concat([d.getName()]), state);
    if (state.truncated) return;
  }
}

function listTree(path) {
  var folder = walk(path, false);
  var state = { entries: [], truncated: false };
  if (folder) collect(folder, path, state);
  return state;
}

/** Cuenta archivos bajo `folder` (con subcarpetas) y se detiene al llegar a `limit`. */
function countFiles(folder, limit) {
  var count = 0;
  var files = folder.getFiles();
  while (files.hasNext()) {
    files.next();
    count++;
    if (count >= limit) return count;
  }
  var folders = folder.getFolders();
  while (folders.hasNext()) {
    count += countFiles(folders.next(), limit - count);
    if (count >= limit) return count;
  }
  return count;
}

function countFolders(folder, limit) {
  var count = 0;
  var folders = folder.getFolders();
  while (folders.hasNext()) {
    folders.next();
    count++;
    if (count >= limit) return count;
  }
  return count;
}

/**
 * Topes de lo que el celular puede crear (se mira justo antes de crear un archivo nuevo).
 * `folder` es la carpeta destino, o null si todavía no existe. Reemplazar un archivo que ya
 * existe nunca llega aquí: no crece nada.
 */
function checkPhoneQuota(path, folder) {
  if (path[0] === 'avances') {
    if (folder && countFiles(folder, MAX_AVANCES_TOTAL) >= MAX_AVANCES_TOTAL) {
      throw new Error('Demasiados archivos en avances/; avisa al administrador.');
    }
    return;
  }
  var base = walk(['jornadas'], false);
  if (!base) return;
  if (path.length >= 2) {
    var vendor = childFolder(base, path[1]);
    if (!vendor) {
      if (countFolders(base, MAX_VENDOR_DIRS) >= MAX_VENDOR_DIRS) {
        throw new Error('Demasiados vendedores en jornadas/ (máximo ' + MAX_VENDOR_DIRS + '); avisa al administrador.');
      }
    } else if (countFiles(vendor, MAX_PER_VENDOR) >= MAX_PER_VENDOR) {
      throw new Error('Demasiadas jornadas pendientes de este vendedor en Drive (máximo ' + MAX_PER_VENDOR + '); avisa al administrador.');
    }
  }
  if (countFiles(base, MAX_JORNADAS_TOTAL) >= MAX_JORNADAS_TOTAL) {
    throw new Error('Demasiados archivos pendientes en jornadas/ (máximo ' + MAX_JORNADAS_TOTAL + '); avisa al administrador.');
  }
}

/**
 * Un solo candado por llamada: dentro de `batch` se toma una vez y las escrituras lo reutilizan.
 */
var lockHeld = false;

function withLock(fn) {
  if (lockHeld) return fn();
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  lockHeld = true;
  try {
    return fn();
  } finally {
    lockHeld = false;
    lock.releaseLock();
  }
}

/**
 * El celular solo escribe jornadas, perfiles y avances (archivos .json); nunca el inventario
 * del PC. El PC (`admin`) escribe donde haga falta y siempre reemplaza.
 */
function writeFile(path, name, content, replace, admin) {
  if (!name || content === undefined || content === null) throw new Error('Archivo no válido.');
  checkSegment(name);
  if (!admin) {
    if (!/\.json$/.test(name) || !content) throw new Error('Archivo no válido.');
    if (path[0] !== 'jornadas' && path[0] !== 'avances') throw new Error('Carpeta de solo lectura.');
    // Sin carpetas sin fin ni jornadas pisadas: una jornada enviada no se reemplaza desde el celular.
    if (path.length > 3) throw new Error('Ruta demasiado profunda.');
    // Jornada_ y Perfil_ se escriben una sola vez (Perfil_ reserva el ID del vendedor): nunca se reemplazan.
    if (/^(Jornada|Perfil)_/.test(name)) replace = false;
    // Perfil_/EnVivo_/Ubicacion_<id>.json solo viven en la carpeta jornadas/<id> de ese vendedor.
    var owned = /^(?:Perfil|EnVivo|Ubicacion)_(.+)\.json$/.exec(name);
    if (owned && path[0] === 'jornadas' && path.length === 2 && owned[1] !== path[1]) {
      throw new Error('El archivo no corresponde a esta carpeta de vendedor.');
    }
  }
  if (String(content).length > MAX_CONTENT) throw new Error('Archivo demasiado grande.');
  return withLock(function () {
    var folder = walk(path, false);
    var existing = folder ? newestByName(folder, name) : null;
    if (existing) {
      if (!replace) return 'exists';
      existing.setContent(String(content));
    } else {
      if (!admin) checkPhoneQuota(path, folder);
      if (!folder) folder = walk(path, true);
      folder.createFile(name, String(content), /\.json$/i.test(name) ? 'application/json' : 'text/plain');
    }
    return 'created';
  });
}

/**
 * Borra de verdad si el servicio avanzado «Drive» está activado en el proyecto
 * (Servicios → Drive API); si no, lo manda a la papelera, que sigue ocupando espacio
 * hasta vaciarla.
 */
function removeFile(path, name) {
  checkSegment(name);
  withLock(function () {
    var folder = walk(path, false);
    var file = folder && newestByName(folder, name);
    if (!file) throw new Error('No existe ' + name + '.');
    try {
      Drive.Files.remove(file.getId());
    } catch (error) {
      file.setTrashed(true);
    }
  });
}

/* ---------------------------------------------------------------------------
 * Limpieza automática de almacenamiento (la cuenta es solo de la app).
 *
 * Corre sola cada noche (se programa con `configurar`). Solo toca historial que ya no sirve:
 *  - inventario/archivo y configuracion/<id>/archivo: más de 3 días (ARCHIVE_DAYS; nada lo lee).
 *  - avances: más de 7 días (el celular ya los ignora).
 *  - Versiones anteriores de EnVivo_* y avances: Drive guarda una por cada vez que se
 *    sobrescribe un archivo y ocupan espacio; se conserva solo la actual.
 *  - La papelera de la cuenta.
 * Nunca toca `jornadas/` (ventas sin procesar). `procesadas/` y `rechazadas/` las limpia el PC,
 * que antes comprueba que la jornada esté guardada en su base.
 * ------------------------------------------------------------------------- */
var DAY_MS = 24 * 60 * 60 * 1000;
var CLEAN_BUDGET_MS = 5 * 60 * 1000;
/** Días que se conserva el archivo de inventario/configuración (ningún cliente lo lee). */
var ARCHIVE_DAYS = 3;

/** Días que se conserva un archivo según su ruta (con el nombre al final); 0 = nunca se borra. */
function retentionDays(parts) {
  if (parts[0] === 'inventario' && parts[1] === 'archivo') return ARCHIVE_DAYS;
  if (parts[0] === 'configuracion' && parts.length >= 4 && parts[2] === 'archivo') return ARCHIVE_DAYS;
  if (parts[0] === 'avances') return 7;
  return 0;
}

function trimRevisions(file) {
  var id = file.getId();
  var list = Drive.Revisions.list(id);
  var items = list.items || list.revisions || [];
  if (items.length < 2) return 0;
  items.sort(function (a, b) {
    return String(a.modifiedDate || a.modifiedTime).localeCompare(String(b.modifiedDate || b.modifiedTime));
  });
  var removed = 0;
  for (var i = 0; i < items.length - 1; i++) {
    try {
      Drive.Revisions.remove(id, items[i].id);
      removed++;
    } catch (error) { /* la vigente o una anclada no se puede quitar */ }
  }
  return removed;
}

/** Fecha de modificación actual (se vuelve a pedir el archivo a Drive; si no se puede, la del objeto). */
function freshUpdated(file) {
  try {
    return DriveApp.getFileById(file.getId()).getLastUpdated().getTime();
  } catch (error) {
    return file.getLastUpdated().getTime();
  }
}

function cleanFolder(folder, parts, state) {
  var files = folder.getFiles();
  while (files.hasNext()) {
    if (Date.now() - state.start > CLEAN_BUDGET_MS) { state.partial = true; return; }
    var file = files.next();
    var fileName = file.getName();
    var path = parts.concat([fileName]);
    var days = retentionDays(path);
    var isLive = parts[0] === 'avances' || /^EnVivo_/.test(fileName);
    // Se mira sin candado; el candado solo se toma para tocar este archivo (así no frena las escrituras).
    if (days === 0 && !(state.versions && isLive)) continue;
    var expiredBefore = days > 0 && Date.now() - file.getLastUpdated().getTime() > days * DAY_MS;
    if (!expiredBefore && !(state.versions && isLive)) continue;
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) { state.partial = true; return; }
    try {
      // Con el candado tomado se vuelve a leer la fecha: si lo escribieron mientras tanto, no se borra.
      if (expiredBefore && Date.now() - freshUpdated(file) > days * DAY_MS) {
        state.freed += file.getSize();
        try { Drive.Files.remove(file.getId()); } catch (error) { file.setTrashed(true); }
        state.deleted++;
      } else if (state.versions && isLive) {
        try { state.revisions += trimRevisions(file); } catch (error) { state.versions = false; }
      }
    } finally {
      lock.releaseLock();
    }
  }
  var folders = folder.getFolders();
  while (folders.hasNext()) {
    var sub = folders.next();
    cleanFolder(sub, parts.concat([sub.getName()]), state);
    if (state.partial) return;
  }
}

/** Se ejecuta sola cada noche; también se puede ejecutar a mano desde el editor. */
function limpiar() {
  // Sin candado general: cada archivo se limpia con su propio candado corto (ver cleanFolder).
  var state = { start: Date.now(), deleted: 0, freed: 0, revisions: 0, versions: true, partial: false };
  cleanFolder(rootFolder(), [], state);
  var lock = LockService.getScriptLock();
  if (lock.tryLock(10000)) {
    try {
      Drive.Files.emptyTrash();
    } catch (error) {
      Logger.log('Papelera sin vaciar: ' + error.message);
    } finally {
      lock.releaseLock();
    }
  }
  Logger.log('Limpieza: ' + state.deleted + ' archivo(s), ' + Math.ceil(state.freed / 1024) + ' KB, ' +
    state.revisions + ' versión(es) vieja(s)' + (state.partial ? ' (quedó a medias: seguirá mañana)' : '') +
    (state.versions ? '' : ' (versiones: activa el servicio Drive API)'));
}

/** Deja una sola limpieza programada, a las 3 de la madrugada. Se llama desde `configurar`. */
function programarLimpieza() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'limpiar') ScriptApp.deleteTrigger(trigger);
  });
  ScriptApp.newTrigger('limpiar').timeBased().everyDays(1).atHour(3).create();
  Logger.log('Limpieza diaria programada (3 a. m.).');
}

/**
 * Quién llama: 'admin' (PC), 'phone' (celular) o error. Nunca coincide una clave vacía.
 * Si por error las dos claves fueran iguales, gana el celular (el rol sin permisos de más):
 * el PC dejaría de poder borrar, pero un celular nunca llega a administrador.
 */
function role(request) {
  var props = PropertiesService.getScriptProperties();
  var key = typeof request.key === 'string' ? request.key : '';
  // Las dos comparaciones se hacen siempre y en tiempo constante.
  var isPhone = safeEqual(key, props.getProperty('KEY'));
  var isAdmin = safeEqual(key, props.getProperty('ADMIN_KEY'));
  if (isPhone) return 'phone';
  if (isAdmin) return 'admin';
  throw new Error('La clave de conexión no es válida.');
}

/** Igualdad sin cortar en la primera diferencia. Una clave vacía o ausente nunca coincide. */
function safeEqual(given, expected) {
  var a = typeof given === 'string' ? given : '';
  var b = typeof expected === 'string' ? expected : '';
  var diff = a.length ^ b.length;
  var length = Math.max(a.length, b.length);
  for (var i = 0; i < length; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0 && a.length > 0;
}

/** Máximo de operaciones por llamada `batch`. */
var MAX_BATCH = 25;

/** Una orden con el rol ya conocido. Devuelve el resultado sin el `ok`. */
function execute(request, admin) {
  var path = (request.path || []).map(checkSegment);
  var command = request.command;
  // La clave del celular va dentro del APK: no debe poder leer el historial de ventas ni los archivos viejos.
  if (!admin && (command === 'list' || command === 'read') &&
      (path[0] === 'procesadas' || (path[0] === 'inventario' && path[1] === 'archivo') ||
       (path[0] === 'configuracion' && path[2] === 'archivo'))) {
    throw new Error('Esa carpeta no es para el celular.');
  }
  if (!admin && command === 'read') {
    var wanted = String(request.name);
    // De jornadas/ el celular solo lee perfiles (para asignar IDs); de rechazadas/ solo las notas de motivo.
    if ((path[0] === 'jornadas' && /^Jornada_/.test(wanted)) ||
        (path[0] === 'rechazadas' && !/\.motivo\.txt$/.test(wanted))) {
      throw new Error('Esa carpeta no es para el celular.');
    }
  }
  if (command === 'list') {
    var listed = listEntries(walk(path, false));
    return listed.truncated ? { entries: listed.entries, truncated: true } : { entries: listed.entries };
  }
  if (command === 'read') {
    var folder = walk(path, false);
    var file = folder && newestByName(folder, checkSegment(request.name));
    if (!file) throw new Error('No existe ' + request.name + '.');
    return { content: file.getBlob().getDataAsString('UTF-8') };
  }
  if (command === 'write') {
    // El PC siempre reemplaza; el celular solo si lo pide (`replace`).
    var replace = admin ? request.replace !== false : request.replace === true;
    var result = writeFile(path, String(request.name), request.content === undefined ? '' : String(request.content), replace, admin);
    return admin ? {} : { result: result };
  }
  if (admin && command === 'list_tree') {
    var tree = listTree(path);
    return tree.truncated ? { entries: tree.entries, truncated: true } : { entries: tree.entries };
  }
  if (admin && command === 'remove') {
    removeFile(path, String(request.name));
    return {};
  }
  throw new Error('Orden no válida.');
}

/**
 * Varias órdenes en una sola llamada (cada llamada a Apps Script tarda segundos).
 * Cada una pasa por `execute`: mismas validaciones y permisos que su orden suelta.
 * Un error en una no tumba las demás. No se anidan.
 */
function runBatch(ops, admin) {
  if (!Array.isArray(ops)) throw new Error('Orden no válida.');
  if (ops.length > MAX_BATCH) throw new Error('Demasiadas operaciones (máximo ' + MAX_BATCH + ').');
  // Antes de ejecutar nada: un lote con demasiado contenido se rechaza completo.
  var total = 0;
  ops.forEach(function (op) {
    if (op && op.command === 'write' && op.content !== undefined && op.content !== null) total += String(op.content).length;
  });
  if (total > MAX_BATCH_CONTENT) {
    throw new Error('El lote es demasiado grande (máximo ' + Math.floor(MAX_BATCH_CONTENT / (1024 * 1024)) + ' MB de contenido).');
  }
  var needsLock = ops.some(function (op) { return op && (op.command === 'write' || op.command === 'remove'); });
  var run = function () {
    return ops.map(function (op) {
      try {
        if (!op || typeof op !== 'object' || op.command === 'batch') throw new Error('Orden no válida.');
        var out = execute(op, admin);
        out.ok = true;
        return out;
      } catch (error) {
        return { ok: false, error: String((error && error.message) || error) };
      }
    });
  };
  return { results: needsLock ? withLock(run) : run() };
}

function handle(request) {
  var admin = role(request) === 'admin';
  if (request.command === 'batch') return runBatch(request.ops, admin);
  return execute(request, admin);
}

function doPost(e) {
  rootMemo = null;
  lockHeld = false;
  var response;
  try {
    response = handle(JSON.parse(e.postData.contents));
    response.ok = true;
  } catch (error) {
    response = { ok: false, error: String((error && error.message) || error) };
  }
  return ContentService.createTextOutput(JSON.stringify(response)).setMimeType(ContentService.MimeType.JSON);
}
