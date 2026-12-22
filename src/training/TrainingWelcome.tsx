import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { modulesFor } from './content';
import { recordWelcomeChoice, shouldShowWelcome } from './progress';

const totalMinutes = () =>
  Math.round(modulesFor('pc').reduce((sum, module) => sum + module.minutes, 0) / 5) * 5;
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

  return (
    <div className="training-welcome" role="dialog" aria-modal="true" aria-labelledby="training-welcome-title">
      <div className="training-welcome__panel">
        <span className="training-welcome__icon" aria-hidden="true">🎓</span>
        <h2 id="training-welcome-title">Bienvenido a CashFlow POS</h2>
        <p>
          ¿Quieres hacer la <strong>capacitación</strong>? Son lecciones cortas con voz, práctica
          sobre la pantalla real, una evaluación y un glosario. Dura unos {totalMinutes()} minutos y puedes pausarla cuando quieras.
        </p>
        <ul>
          <li>Verás cómo controlar el inventario, supervisar a tus vendedores y recibir sus jornadas sin errores.</li>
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
          Podrás abrirla cuando quieras desde Ajustes → Tutoriales o la opción Capacitación del menú.
        </small>
      </div>
    </div>
  );
}

export default TrainingWelcome;
