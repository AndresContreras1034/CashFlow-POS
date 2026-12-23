import { useSyncExternalStore } from 'react';
import { getFeedbackSound, playFeedback, setFeedbackSound, subscribeFeedbackSound } from '../../utils/actionFeedback';

/** Ajuste local: «Sonidos y vibración: Activados / Silencio». Al activar suena una muestra (es un toque del usuario). */
export function FeedbackSoundSetting() {
  const enabled = useSyncExternalStore(subscribeFeedbackSound, getFeedbackSound, getFeedbackSound);
  const options = [{ value: true, label: 'Activados' }, { value: false, label: 'Silencio' }];
  return (
    <section className="worker-portal-card nav-mode-setting" aria-label="Sonidos y vibración">
      <div className="worker-portal-section-heading"><h2>Sonidos y vibración</h2></div>
      <div className="nav-mode-setting__options" role="radiogroup" aria-label="Sonidos y vibración">
        {options.map(option => (
          <button
            key={option.label}
            type="button"
            role="radio"
            aria-checked={enabled === option.value}
            className={`nav-mode-setting__option${enabled === option.value ? ' is-active' : ''}`}
            onClick={() => {
              setFeedbackSound(option.value);
              if (option.value) playFeedback('success');
            }}
          >
            {option.label}
          </button>
        ))}
      </div>
    </section>
  );
}
