import { useEffect, useState, type InputHTMLAttributes } from 'react';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  value: number;
  onValue: (value: number) => void;
};

/**
 * Cantidad entera. Deja el campo vacío mientras se escribe: si al borrar volviera a «1», teclear 5 daría 15.
 * Al salir del campo sin un número válido se ve otra vez la cantidad de la línea.
 */
export function IntQuantityInput({ value, onValue, onBlur, onFocus, ...rest }: Props) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      {...rest}
      type="number"
      min={1}
      inputMode="numeric"
      value={text}
      // Lo escrito reemplaza la cantidad: sin esto, teclear 5 sobre «1» daba 15 o 51.
      onFocus={event => { event.target.select(); onFocus?.(event); }}
      onChange={event => {
        setText(event.target.value);
        // «1.000» es mil (punto de miles), no uno.
        const raw = event.target.value;
        const next = Math.floor(Number(/^[1-9]\d{0,2}(\.\d{3})+$/.test(raw) ? raw.replace(/\./g, '') : raw));
        if (next >= 1) onValue(next);
      }}
      onBlur={event => { setText(String(value)); onBlur?.(event); }}
    />
  );
}
