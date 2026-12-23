import { useSyncExternalStore } from 'react';
import { getNavMode, setNavMode, subscribeNavMode, type NavMode } from '../../utils/navPreference';

const options: { value: NavMode; label: string }[] = [
  { value: 'bottom', label: 'Inferior' },
  { value: 'side', label: 'Lateral' },
];

/** Ajuste local: «Barra de navegación: inferior / lateral». */
export function NavModeSetting() {
  const mode = useSyncExternalStore(subscribeNavMode, getNavMode, getNavMode);
  return (
    <section className="worker-portal-card nav-mode-setting" aria-label="Barra de navegación">
      <div className="worker-portal-section-heading"><h2>Barra de navegación</h2></div>
      <div className="nav-mode-setting__options" role="radiogroup" aria-label="Barra de navegación">
        {options.map(option => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={mode === option.value}
            className={`nav-mode-setting__option${mode === option.value ? ' is-active' : ''}`}
            onClick={() => setNavMode(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </section>
  );
}
