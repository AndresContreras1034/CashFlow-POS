import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { TRAINING_MODULES } from './content';
import { Icon } from './icons';
import { recordWelcomeChoice, shouldShowWelcome } from './progress';

const totalMinutes = Math.round(TRAINING_MODULES.reduce((sum, module) => sum + module.minutes, 0) / 5) * 5;
import './training.css';

/** Se muestra una sola vez, la primera vez que se abre la app. */
export function TrainingWelcome() {
  const [open, setOpen] = useState(shouldShowWelcome);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const startRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) startRef.current?.focus();
  }, [open]);

  const later = () => {
    recordWelcomeChoice('later');
    setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        recordWelcomeChoice('later');
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open || pathname === '/training') return null;

  const start = () => {
    recordWelcomeChoice('started');
    setOpen(false);
    navigate('/training');
  };

  // Portal bajo <body>: fuera del contenedor con container-type del celular.
  const dialog = (
    <div className="training-welcome" role="dialog" aria-modal="true" aria-labelledby="training-welcome-title">
      <div className="training-welcome__panel">
        <span className="training-welcome__icon"><Icon name="cap" size={40} /></span>
        <h2 id="training-welcome-title">Bienvenido a CashFlow POS</h2>
        <p>
          ¿Quieres hacer la <strong>capacitación</strong>? Son lecciones cortas, práctica
          sobre la pantalla real, una evaluación y un glosario. Dura unos {totalMinutes} minutos y puedes pausarla cuando quieras.
        </p>
        <ul>
          <li>Verás cómo vender en la ruta, registrar tus visitas, trabajar sin internet y respaldar tu celular.</li>
          <li>Tu avance se guarda: sigues donde lo dejaste.</li>
        </ul>
        <div className="training-welcome__actions">
          <button ref={startRef} type="button" className="training-primary" onClick={start}>
            Empezar capacitación
          </button>
          <button type="button" className="training-secondary" onClick={later}>
            Más tarde
          </button>
        </div>
        <small>
          Podrás abrirla cuando quieras desde la pestaña Inicio.
        </small>
      </div>
    </div>
  );
  // Sin `document` (render en servidor/pruebas de texto) no hay <body> al que llevarlo.
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
}

export default TrainingWelcome;
