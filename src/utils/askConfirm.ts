import './askConfirm.css';

/** Pregunta con el estilo de la app, en vez del cuadro del navegador. Cerrar o «Atrás» cuenta como cancelar. */
export function askConfirm(message: string, accept = 'Continuar'): Promise<boolean> {
  const dialog = document.createElement('dialog');
  dialog.className = 'ask-confirm';
  const text = document.createElement('p');
  text.textContent = message;
  const form = document.createElement('form');
  form.method = 'dialog';
  for (const [value, label] of [['no', 'Cancelar'], ['si', accept]]) {
    const button = document.createElement('button');
    button.value = value;
    button.textContent = label;
    form.append(button);
  }
  dialog.append(text, form);
  document.body.append(dialog);
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'si');
    }, { once: true });
  });
}
