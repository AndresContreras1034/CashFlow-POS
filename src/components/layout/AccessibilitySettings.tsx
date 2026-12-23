import { useSyncExternalStore } from 'react';
import {
  BATTERY_SAVER_EXPLAIN, FONT_SCALES, SUN_MODE_EXPLAIN,
  getBatterySaver, getFontScale, getSunMode,
  setBatterySaver, setFontScale, setSunMode, subscribeAccessibility,
} from '../../utils/accessibility';

type Option<T> = { value: T; label: string };

function Choice<T extends string | boolean>({ title, options, current, onPick, hint }: {
  title: string; options: Option<T>[]; current: T; onPick: (value: T) => void; hint?: string;
}) {
  return (
    <section className="worker-portal-card nav-mode-setting" aria-label={title}>
      <div className="worker-portal-section-heading"><h2>{title}</h2></div>
      <div className="nav-mode-setting__options" role="radiogroup" aria-label={title}>
        {options.map(option => (
          <button
            key={option.label}
            type="button"
            role="radio"
            aria-checked={current === option.value}
            className={`nav-mode-setting__option${current === option.value ? ' is-active' : ''}`}
            onClick={() => onPick(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      {hint && <p className="worker-portal-hint">{hint}</p>}
    </section>
  );
}

/** Ajustes locales de este celular: tamaño de letra, modo sol y ahorro de batería. Se aplican al instante. */
export function AccessibilitySettings() {
  const scale = useSyncExternalStore(subscribeAccessibility, getFontScale, getFontScale);
  const sun = useSyncExternalStore(subscribeAccessibility, getSunMode, getSunMode);
  const saver = useSyncExternalStore(subscribeAccessibility, getBatterySaver, getBatterySaver);
  const onOff = [{ value: true, label: 'Activado' }, { value: false, label: 'Apagado' }];
  return (
    <>
      <Choice
        title="Tamaño de letra"
        options={FONT_SCALES.map(s => ({ value: s.id, label: s.name }))}
        current={scale}
        onPick={setFontScale}
        hint="Se guarda en este celular y cambia todas las pantallas."
      />
      <Choice title="Modo sol (alto contraste)" options={onOff} current={sun} onPick={setSunMode} hint={SUN_MODE_EXPLAIN} />
      <Choice title="Ahorro de batería" options={onOff} current={saver} onPick={setBatterySaver} hint={BATTERY_SAVER_EXPLAIN} />
    </>
  );
}
