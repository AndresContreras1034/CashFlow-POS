/**
 * Receptor de los informes de monitoreo de CashFlow POS (Google Apps Script).
 * Instalación: docs/MONITOREO.md.
 *
 * - Cada informe se anota en la hoja "Informes" (una fila por envío).
 * - La hoja "Tiendas" muestra el último informe de cada instalación.
 * - Te escribe a tu correo cuando una tienda tiene un problema, como máximo
 *   una vez al día por tienda, y cuando una tienda deja de reportarse.
 *
 * Los informes no traen ventas, clientes, usuarios ni textos de error.
 */

// Umbrales de aviso.
const HORAS_SIN_BACKUP = 48;      // sin un backup correcto en este tiempo
const ERRORES_24H = 20;           // errores registrados en el último día
const DIAS_SIN_REPORTE = 3;       // la tienda no envía informes

const TIPO = 'cashflow-pos-monitoreo';
const COLUMNAS_INFORMES = [
  'Recibido', 'Instalación', 'Negocio', 'Versión', 'Base incluida',
  'Horas sin backup', 'Backup automático', 'Cifrado', 'Errores 24h', 'Problemas', 'Informe',
];
const COLUMNAS_TIENDAS = [
  'Instalación', 'Negocio', 'Último informe', 'Versión', 'Horas sin backup', 'Errores 24h', 'Problemas',
];

/** Lo llama la app (POST con el informe en JSON). */
function doPost(e) {
  let informe;
  try {
    informe = JSON.parse(e.postData.contents);
  } catch (error) {
    return respuesta({ ok: false, error: 'JSON inválido' });
  }
  if (!informe || informe.tipo !== TIPO || !informe.instalacion) {
    return respuesta({ ok: false, error: 'No es un informe de CashFlow POS' });
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const problemas = revisar(informe);
    const ahora = new Date();
    hoja('Informes', COLUMNAS_INFORMES).appendRow([
      ahora,
      informe.instalacion,
      informe.negocio,
      informe.version_app,
      informe.base && informe.base.incluida ? 'Sí' : 'No',
      informe.backups ? informe.backups.horas_sin_backup : '',
      informe.backups && informe.backups.automatico ? 'Sí' : 'No',
      informe.backups && informe.backups.cifrado ? 'Sí' : 'No',
      totalErrores(informe),
      problemas.join(' · '),
      JSON.stringify(informe),
    ]);
    actualizarTienda(informe, ahora, problemas);
    if (problemas.length > 0) avisar(informe, problemas);
  } finally {
    lock.releaseLock();
  }
  return respuesta({ ok: true });
}

function revisar(informe) {
  const problemas = [];
  const b = informe.backups || {};
  if (b.horas_sin_backup === null || b.horas_sin_backup === undefined) {
    problemas.push('Nunca ha hecho un backup correcto');
  } else if (b.horas_sin_backup > HORAS_SIN_BACKUP) {
    problemas.push(`${b.horas_sin_backup} horas sin backup`);
  }
  if (b.automatico === false) problemas.push('Backup automático apagado');
  if (b.cifrado === false) problemas.push('Backup sin cifrar');
  const errores = totalErrores(informe);
  if (errores >= ERRORES_24H) {
    const detalle = Object.entries(informe.errores_24h || {})
      .map(([modulo, cantidad]) => `${modulo}: ${cantidad}`).join(', ');
    problemas.push(`${errores} errores en 24 h (${detalle})`);
  }
  return problemas;
}

function totalErrores(informe) {
  return Object.values(informe.errores_24h || {}).reduce((total, n) => total + Number(n || 0), 0);
}

/** Una fila por tienda con su último estado. */
function actualizarTienda(informe, ahora, problemas) {
  const tiendas = hoja('Tiendas', COLUMNAS_TIENDAS);
  const fila = [
    informe.instalacion, informe.negocio, ahora, informe.version_app,
    informe.backups ? informe.backups.horas_sin_backup : '', totalErrores(informe), problemas.join(' · '),
  ];
  const ids = tiendas.getRange(2, 1, Math.max(tiendas.getLastRow() - 1, 1), 1).getValues();
  const indice = ids.findIndex(([id]) => id === informe.instalacion);
  if (indice >= 0) {
    tiendas.getRange(indice + 2, 1, 1, fila.length).setValues([fila]);
  } else {
    tiendas.appendRow(fila);
  }
}

/** Como máximo un correo al día por tienda y motivo. */
function avisar(informe, problemas) {
  const propiedades = PropertiesService.getScriptProperties();
  const clave = `aviso:${informe.instalacion}`;
  const hoy = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  if (propiedades.getProperty(clave) === hoy) return;
  propiedades.setProperty(clave, hoy);
  MailApp.sendEmail({
    to: Session.getEffectiveUser().getEmail(),
    subject: `CashFlow POS: problema en ${informe.negocio || informe.instalacion}`,
    body: [
      `Negocio: ${informe.negocio}`,
      `Instalación: ${informe.instalacion}`,
      `Versión: ${informe.version_app}`,
      '',
      'Problemas:',
      ...problemas.map(problema => `  - ${problema}`),
      '',
      `Hoja de monitoreo: ${SpreadsheetApp.getActiveSpreadsheet().getUrl()}`,
    ].join('\n'),
  });
}

/** Revisión diaria (activador): tiendas que dejaron de reportarse. */
function revisarSilencios() {
  const tiendas = hoja('Tiendas', COLUMNAS_TIENDAS);
  if (tiendas.getLastRow() < 2) return;
  const limite = Date.now() - DIAS_SIN_REPORTE * 24 * 60 * 60 * 1000;
  const calladas = tiendas.getRange(2, 1, tiendas.getLastRow() - 1, 3).getValues()
    .filter(([, , ultimo]) => ultimo instanceof Date && ultimo.getTime() < limite)
    .map(([id, negocio, ultimo]) => `  - ${negocio || id}: último informe ${ultimo.toLocaleString('es-CO')}`);
  if (calladas.length === 0) return;
  MailApp.sendEmail({
    to: Session.getEffectiveUser().getEmail(),
    subject: `CashFlow POS: ${calladas.length} tienda(s) sin reportarse`,
    body: [
      `Estas tiendas no envían informes desde hace más de ${DIAS_SIN_REPORTE} días`,
      '(PC apagado, sin internet, monitoreo desactivado o algo peor):',
      '',
      ...calladas,
    ].join('\n'),
  });
}

/** Ejecútala una vez a mano: crea las hojas y el activador diario. */
function instalar() {
  hoja('Informes', COLUMNAS_INFORMES);
  hoja('Tiendas', COLUMNAS_TIENDAS);
  ScriptApp.getProjectTriggers()
    .filter(activador => activador.getHandlerFunction() === 'revisarSilencios')
    .forEach(activador => ScriptApp.deleteTrigger(activador));
  ScriptApp.newTrigger('revisarSilencios').timeBased().everyDays(1).atHour(8).create();
}

function hoja(nombre, columnas) {
  const libro = SpreadsheetApp.getActiveSpreadsheet();
  let resultado = libro.getSheetByName(nombre);
  if (!resultado) {
    resultado = libro.insertSheet(nombre);
    resultado.appendRow(columnas);
    resultado.setFrozenRows(1);
  }
  return resultado;
}

function respuesta(objeto) {
  return ContentService.createTextOutput(JSON.stringify(objeto))
    .setMimeType(ContentService.MimeType.JSON);
}
