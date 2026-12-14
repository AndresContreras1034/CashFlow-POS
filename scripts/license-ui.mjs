// Interfaz local para emitir licencias: npm run licencias
// Solo escucha en este equipo. La clave privada nunca sale de aquí.
import { execFile } from 'node:child_process';
import { createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const scripts = path.dirname(fileURLToPath(import.meta.url));
const issuer = path.join(scripts, 'license-issuer.mjs');
const publicKeyInApp = path.join(scripts, '..', 'src-tauri', 'src', 'modules', 'licensing', 'public_key.pem');
const privateKeyPath = process.env.LICENSE_PRIVATE_KEY ?? path.join(
  process.env.APPDATA ? path.join(process.env.APPDATA, 'CashFlowPOS') : path.join(homedir(), '.cashflow-pos'),
  'license-issuer',
  'license-private.pem',
);
const outputDirectory = process.env.LICENSE_OUTPUT_DIR ?? path.join(homedir(), 'Downloads', 'licencias');
const port = Number(process.env.LICENSE_PORT ?? 4780);
const url = `http://127.0.0.1:${port}`;
// Impide que otra página abierta en el navegador pida licencias por su cuenta.
const token = randomBytes(24).toString('hex');

/** Comprueba que la clave privada corresponda a la clave pública que trae la app. */
async function keyStatus() {
  let privatePem;
  try {
    privatePem = await readFile(privateKeyPath, 'utf8');
  } catch {
    return { ok: false, message: `No encontré la clave privada en ${privateKeyPath}` };
  }
  try {
    const derived = createPublicKey(createPrivateKey(privatePem)).export({ type: 'spki', format: 'der' });
    const inApp = createPublicKey(await readFile(publicKeyInApp, 'utf8')).export({ type: 'spki', format: 'der' });
    return derived.equals(inApp)
      ? { ok: true, message: 'Tu clave coincide con la de la aplicación.' }
      : { ok: false, message: 'Tu clave privada NO coincide con la clave pública de la aplicación: las licencias serían rechazadas.' };
  } catch (error) {
    return { ok: false, message: `No se pudo leer la clave: ${error.message}` };
  }
}

async function issue({ kind, installationId, licensee, expires }) {
  // Una licencia firmada con otra clave no la acepta la app: mejor no crearla.
  const key = await keyStatus();
  if (!key.ok) throw new Error(key.message);
  const id = String(installationId ?? '').trim();
  const name = String(licensee ?? '').trim();
  if (!id) throw new Error('Escribe el ID de instalación.');
  if (!name) throw new Error('Escribe el nombre del cliente.');
  if (!['purchase', 'rental'].includes(kind)) throw new Error('Elige el tipo de licencia.');
  if (kind === 'rental' && !expires) throw new Error('Elige hasta cuándo dura el alquiler.');

  await mkdir(outputDirectory, { recursive: true });
  const slug = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'cliente';
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const fileName = `licencia-${slug}-${stamp}.json`;
  const output = path.join(outputDirectory, fileName);
  const args = [issuer, 'issue', kind, id, name, privateKeyPath, output];
  if (kind === 'rental') args.push(String(expires));
  try {
    await promisify(execFile)(process.execPath, args);
  } catch (error) {
    throw new Error(error.stderr?.trim() || error.message);
  }
  return { fileName, path: output, content: await readFile(output, 'utf8') };
}

const page = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Licencias · CashFlow POS</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px 16px; background: #f4f4f2; color: #1f2937; font: 15px/1.5 system-ui, sans-serif; }
  main { max-width: 480px; margin: 0 auto; padding: 28px; border-radius: 14px; background: #fff; box-shadow: 0 8px 30px rgb(0 0 0 / 8%); }
  h1 { margin: 0 0 16px; font-size: 22px; }
  label { display: block; margin: 16px 0 6px; font-weight: 600; font-size: 13px; }
  input { width: 100%; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 8px; font: inherit; }
  button { border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; color: inherit; padding: 9px 12px; font: inherit; font-weight: 600; cursor: pointer; }
  .row { display: flex; gap: 8px; }
  .row button { flex: 1; }
  button[aria-pressed=true] { background: #334155; border-color: #334155; color: #fff; }
  .primary { width: 100%; margin-top: 22px; padding: 12px; background: #334155; border-color: #334155; color: #fff; }
  .primary:disabled { opacity: .5; cursor: default; }
  .note { padding: 10px 12px; border-radius: 8px; font-size: 13px; overflow-wrap: anywhere; }
  .ok { background: #dcfce7; color: #166534; }
  .bad { background: #fee2e2; color: #991b1b; }
  #rental { margin-top: 8px; }
  #rental .row { margin-top: 8px; }
  #result { margin-top: 16px; }
  [hidden] { display: none; }
</style>
</head>
<body>
<main>
  <h1>Crear licencia</h1>
  <div id="key" class="note" hidden></div>
  <form id="form">
    <label for="licensee">Nombre del cliente</label>
    <input id="licensee" required placeholder="Mundo de Sabores">
    <label for="installationId">ID de instalación</label>
    <input id="installationId" required placeholder="Cópialo de la pantalla de activación" autocomplete="off">
    <label>Tipo</label>
    <div class="row">
      <button type="button" data-kind="purchase" aria-pressed="true">Compra (para siempre)</button>
      <button type="button" data-kind="rental" aria-pressed="false">Alquiler</button>
    </div>
    <div id="rental" hidden>
      <label for="expires">Válida hasta</label>
      <input id="expires" type="date">
      <div class="row">
        <button type="button" data-months="1">1 mes</button>
        <button type="button" data-months="6">6 meses</button>
        <button type="button" data-months="12">1 año</button>
      </div>
    </div>
    <button class="primary">Crear licencia</button>
  </form>
  <div id="result" role="status"></div>
</main>
<script>
  const TOKEN = '${token}';
  const $ = id => document.getElementById(id);
  let kind = 'purchase';
  document.querySelectorAll('[data-kind]').forEach(button => button.onclick = () => {
    kind = button.dataset.kind;
    document.querySelectorAll('[data-kind]').forEach(b => b.setAttribute('aria-pressed', b === button));
    $('rental').hidden = kind !== 'rental';
  });
  document.querySelectorAll('[data-months]').forEach(button => button.onclick = () => {
    const date = new Date();
    date.setMonth(date.getMonth() + Number(button.dataset.months));
    $('expires').value = date.toLocaleDateString('en-CA');
  });
  fetch('/status').then(r => r.json()).then(status => {
    $('key').hidden = false;
    $('key').className = 'note ' + (status.ok ? 'ok' : 'bad');
    $('key').textContent = status.message;
  });
  $('form').onsubmit = async event => {
    event.preventDefault();
    const submit = event.target.querySelector('.primary');
    submit.disabled = true;
    const box = document.createElement('div');
    try {
      const response = await fetch('/issue', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-token': TOKEN },
        body: JSON.stringify({ kind, licensee: $('licensee').value, installationId: $('installationId').value, expires: $('expires').value }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      box.className = 'note ok';
      box.append('Licencia creada y guardada en:', document.createElement('br'), data.path, document.createElement('br'));
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([data.content], { type: 'application/json' }));
      link.download = data.fileName;
      link.textContent = 'Descargar copia';
      box.append(link);
    } catch (error) {
      box.className = 'note bad';
      box.textContent = error.message;
    }
    $('result').replaceChildren(box);
    submit.disabled = false;
  };
</script>
</body>
</html>`;

const server = createServer(async (request, response) => {
  const send = (status, body, type = 'application/json') => {
    response.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
    response.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  try {
    if (request.headers.host !== `127.0.0.1:${port}`) return send(403, { error: 'No permitido.' });
    if (request.method === 'GET' && request.url === '/') return send(200, page, 'text/html');
    if (request.method === 'GET' && request.url === '/status') return send(200, await keyStatus());
    if (request.method === 'POST' && request.url === '/issue') {
      if (request.headers['x-token'] !== token) return send(403, { error: 'Recarga la página e inténtalo de nuevo.' });
      let body = '';
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 10_000) return send(413, { error: 'Solicitud demasiado grande.' });
      }
      return send(200, await issue(JSON.parse(body)));
    }
    return send(404, { error: 'No encontrado.' });
  } catch (error) {
    return send(400, { error: error.message });
  }
});

server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `El licenciador ya está abierto en ${url}` : error.message);
  process.exitCode = 1;
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Licenciador listo en ${url}`);
  console.log('Para cerrarlo: Ctrl+C');
  if (!process.env.LICENSE_NO_OPEN && process.platform === 'win32') {
    execFile('cmd', ['/c', 'start', '', url]);
  }
});
