import { useState } from 'react';
import { loadSoundsEnabled, playSound, saveSoundsEnabled } from '../../utils/sound';
import './TypographySettings.css';

/** Ajuste «Sonidos: Activados / Silencio» (se guarda en este equipo, como el tamaño de letra). */
export function SoundSettings() {
  const [enabled, setEnabled] = useState<boolean>(() => loadSoundsEnabled());
  const choose = (next: boolean) => {
    setEnabled(next);
    saveSoundsEnabled(next);
    // Al activar, un tono corto de muestra (acción directa del usuario).
    if (next) playSound('success');
  };
  return (
    <div className="typo-settings">
      <h3 className="typo-title">Sonidos</h3>
      <p className="settings-hint">
        Un tono corto al terminar una acción: suave si salió bien, distinto si falló. Se guarda en este equipo.
      </p>
      <div className="typo-group" role="radiogroup" aria-label="Sonidos">
        <span className="typo-label">Sonidos</span>
        <div className="typo-segmented">
          <button type="button" role="radio" aria-checked={enabled}
            className={`typo-seg ${enabled ? 'typo-seg--active' : ''}`} onClick={() => choose(true)}>
            Activados
          </button>
          <button type="button" role="radio" aria-checked={!enabled}
            className={`typo-seg ${!enabled ? 'typo-seg--active' : ''}`} onClick={() => choose(false)}>
            Silencio
          </button>
        </div>
      </div>
    </div>
  );
}
