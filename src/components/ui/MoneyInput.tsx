import React from 'react';
import { MONEY_DEFAULTS } from '../../utils/format';
import { groupAmount, ungroupAmount } from '../../utils/moneyText';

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
    onChange={event => {
      const input = event.target;
      const raw = ungroupAmount(input.value, decimals);
      const shown = groupAmount(raw);
      // El cursor se queda después de las mismas cifras, aunque los puntos se muevan.
      const before = input.value.slice(0, input.selectionStart ?? input.value.length).replace(/[^\d,]/g, '').length;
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
