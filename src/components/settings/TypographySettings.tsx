import { useState } from 'react';
import {
  DEFAULT_FONT_FAMILY,
  DEFAULT_FONT_SCALE,
  FONT_FAMILIES,
  FONT_SCALES,
  applyFontFamily,
  applyFontScale,
  loadSavedFontFamily,
  loadSavedFontScale,
  resetTypography,
  type FontFamilyId,
  type FontScale,
} from '../../utils/typography';
import './TypographySettings.css';

export function TypographySettings() {
  const [scale, setScale] = useState<FontScale>(() => loadSavedFontScale());
  const [family, setFamily] = useState<FontFamilyId>(() => loadSavedFontFamily());

  const chooseScale = (next: FontScale) => {
    setScale(next);
    applyFontScale(next);
  };
  const chooseFamily = (next: FontFamilyId) => {
    setFamily(next);
    applyFontFamily(next);
  };
  const reset = () => {
    resetTypography();
    setScale(DEFAULT_FONT_SCALE);
    setFamily(DEFAULT_FONT_FAMILY);
  };
  const isDefault = scale === DEFAULT_FONT_SCALE && family === DEFAULT_FONT_FAMILY;

  return (
    <div className="typo-settings">
      <h3 className="typo-title">Tipografía y tamaño de letra</h3>
      <p className="settings-hint">
        Se guarda en este equipo, se aplica al instante y funciona con cualquier tema.
      </p>

      <div className="typo-group" role="radiogroup" aria-label="Tamaño de letra">
        <span className="typo-label">Tamaño de letra</span>
        <div className="typo-segmented">
          {FONT_SCALES.map(item => (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={scale === item.id}
              className={`typo-seg ${scale === item.id ? 'typo-seg--active' : ''}`}
              onClick={() => chooseScale(item.id)}
            >
              {item.name} <small>{Math.round(item.value * 100)} %</small>
            </button>
          ))}
        </div>
      </div>

      <div className="typo-group" role="radiogroup" aria-label="Tipografía">
        <span className="typo-label">Tipografía</span>
        <div className="typo-families">
          {FONT_FAMILIES.map(item => (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={family === item.id}
              className={`typo-family ${family === item.id ? 'typo-family--active' : ''}`}
              style={{ fontFamily: item.sans }}
              onClick={() => chooseFamily(item.id)}
            >
              <strong>{item.name}</strong>
              <span>Aa Bb 0123456789</span>
            </button>
          ))}
        </div>
      </div>

      <div className="typo-preview" aria-label="Vista previa">
        <strong>Vista previa</strong>
        <p>Camiseta básica talla M — 3 unidades</p>
        <p className="tabular">Total: $ 1.234.567,00</p>
      </div>

      <button type="button" className="typo-reset" onClick={reset} disabled={isDefault}>
        Restablecer (Normal + Sistema)
      </button>
    </div>
  );
}
