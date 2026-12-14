import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useMobileLayout } from '../utils/mobileMode';
import { modulesFor } from './content';
import { Icon } from './icons';
import { canSpeak } from './narration';
import { recordWelcomeChoice, shouldShowWelcome } from './progress';

const totalMinutes = (audience: 'pc' | 'movil') =>
  Math.round(modulesFor(audience).reduce((sum, module) => sum + module.minutes, 0) / 5) * 5;
import './training.css';

/** Se muestra una sola vez, la primera vez que se abre la app. */
export function TrainingWelcome() {
  const [open, setOpen] = useState(shouldShowWelcome);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const phone = useMobileLayout();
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
        <span className="training-welcome__icon"><Icon name="cap" size={40} /></span>
        <h2 id="training-welcome-title">Bienvenido a CashFlow POS</h2>
        <p>
          ¿Quieres hacer la <strong>capacitación</strong>? Son lecciones cortas{canSpeak() ? ' con voz' : ''}, práctica
          sobre la pantalla real, una evaluación y un glosario. Dura unos {totalMinutes(phone ? 'movil' : 'pc')} minutos y puedes pausarla cuando quieras.
        </p>
        <ul>
          <li>Verás cómo vender, controlar el inventario y cerrar el día sin errores.</li>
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
          Podrás abrirla cuando quieras desde {phone ? 'la pestaña Inicio' : 'Ajustes → Tutoriales'}.
        </small>
      </div>
    </div>
  );
}

export default TrainingWelcome;
