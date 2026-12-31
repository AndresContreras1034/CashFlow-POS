import React from 'react';
import { MONEY_DEFAULTS } from '../../utils/format';
import { groupAmount, pastedAmount, ungroupAmount } from '../../utils/moneyText';

type Props = Omit<React.ComponentPropsWithRef<'input'>, 'value' | 'onChange' | 'type'> & {
  /** Sin puntos de miles y con punto decimal, como lo entiende `parseMoneyInput`: "1700000" o "1700000.5". */
  value: string;
  onValueChange: (raw: string) => void;
  decimals?: number;
};

/** Campo de dinero que muestra 1.700.000 mientras se escribe, para no confundir los ceros. */
export const MoneyInput: React.FC<Props> = ({ value, onValueChange, decimals = MONEY_DEFAULTS.decimals, ...rest }) => (
  <input
    {...rest}
    type="text"
    inputMode={decimals > 0 ? 'decimal' : 'numeric'}
    value={groupAmount(value)}
    onPaste={event => {
      const pasted = pastedAmount(event.clipboardData.getData('text'), decimals);
      if (pasted === null) return;
      event.preventDefault();
      onValueChange(pasted);
    }}
    onChange={event => {
      const input = event.target;
      const raw = ungroupAmount(input.value, decimals);
      const shown = groupAmount(raw);
      // El cursor se queda después de las mismas cifras, aunque los puntos se muevan.
      // Con decimales, un punto recién escrito al final cuenta como la coma que va a quedar.
      const typed = decimals > 0 ? input.value.replace(/\.$/, ',') : input.value;
      const before = typed.slice(0, input.selectionStart ?? typed.length).replace(/[^\d,]/g, '').length;
      input.value = shown;
      let caret = 0;
      for (let seen = 0; caret < shown.length && seen < before; caret += 1) {
        if (shown[caret] !== '.') seen += 1;
      }
      input.setSelectionRange(caret, caret);
      onValueChange(raw);
    }}
  />
);
