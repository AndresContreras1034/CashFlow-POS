/**
 * CashFlow-Sync: puente entre la app del celular y la carpeta de Drive del negocio.
 * Se pega en https://script.google.com con la MISMA cuenta de Google que usa el PC.
 * Instrucciones en docs/SINCRONIZACION-DRIVE-CELULAR.md.
 */
var ROOT_NAME = 'CashFlow-Sync';

/** Ejecutar una vez desde el editor: crea la clave y la muestra en el registro. */
function configurar() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('KEY');
  if (!key) {
    key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    props.setProperty('KEY', key);
  }
  Logger.log('Carpeta: ' + rootFolder().getName());
  Logger.log('Clave: ' + key);
}

function rootFolder() {
  var found = DriveApp.getRootFolder().getFoldersByName(ROOT_NAME);
  if (!found.hasNext()) throw new Error('No existe la carpeta ' + ROOT_NAME + ' en Mi unidad.');
  var folder = found.next();
  if (found.hasNext()) throw new Error('Hay más de una carpeta ' + ROOT_NAME + ' en Mi unidad; deja solo una.');
  return folder;
}

/** La más antigua con ese nombre (Drive permite repetidas). */
function childFolder(parent, name) {
  var found = parent.getFoldersByName(name);
  var best = null;
  while (found.hasNext()) {
    var folder = found.next();
    if (!best || folder.getDateCreated() < best.getDateCreated()) best = folder;
  }
  return best;
}

function walk(path, create) {
  var folder = rootFolder();
  for (var i = 0; i < path.length; i++) {
    var name = String(path[i]);
    var next = childFolder(folder, name);
    if (!next) {
      if (!create) return null;
      next = folder.createFolder(name);
    }
    folder = next;
  }
  return folder;
}

function listEntries(folder) {
  var entries = [];
  if (!folder) return entries;
  var folders = folder.getFolders();
  while (folders.hasNext()) {
    var d = folders.next();
    entries.push({ name: d.getName(), isDir: true, lastModified: d.getLastUpdated().getTime(), size: 0 });
  }
  var files = folder.getFiles();
  while (files.hasNext()) {
    var f = files.next();
    entries.push({ name: f.getName(), isDir: false, lastModified: f.getLastUpdated().getTime(), size: f.getSize() });
  }
  return entries;
}

function newestByName(folder, name) {
  var found = folder.getFilesByName(name);
  var best = null;
  while (found.hasNext()) {
    var file = found.next();
    if (!best || file.getLastUpdated() > best.getLastUpdated()) best = file;
  }
  return best;
}

/** El celular solo escribe jornadas, perfiles y avances; nunca el inventario del PC. */
function writeFile(path, name, content, replace) {
  if (!/^[^\/\\]+\.json$/.test(name) || !content) throw new Error('Archivo no válido.');
  if (path[0] === 'inventario' || path[0] === 'configuracion') throw new Error('Carpeta de solo lectura.');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var folder = walk(path, true);
    var existing = newestByName(folder, name);
    if (existing) {
      if (!replace) return 'exists';
      existing.setContent(content);
    } else {
      folder.createFile(name, content, 'application/json');
    }
    return 'created';
  } finally {
    lock.releaseLock();
  }
}

function handle(request) {
  var key = PropertiesService.getScriptProperties().getProperty('KEY');
  if (!key || request.key !== key) throw new Error('La clave de conexión no es válida.');
  var path = (request.path || []).map(String);
  if (request.command === 'list') return { entries: listEntries(walk(path, false)) };
  if (request.command === 'read') {
    var folder = walk(path, false);
    var file = folder && newestByName(folder, String(request.name));
    if (!file) throw new Error('No existe ' + request.name + '.');
    return { content: file.getBlob().getDataAsString('UTF-8') };
  }
  if (request.command === 'write') {
    return { result: writeFile(path, String(request.name), String(request.content || ''), request.replace === true) };
  }
  throw new Error('Orden no válida.');
}

function doPost(e) {
  var response;
  try {
    response = handle(JSON.parse(e.postData.contents));
    response.ok = true;
  } catch (error) {
    response = { ok: false, error: String((error && error.message) || error) };
  }
  return ContentService.createTextOutput(JSON.stringify(response)).setMimeType(ContentService.MimeType.JSON);
}
