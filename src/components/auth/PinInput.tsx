import React from 'react';

interface PinInputProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
  disabled?: boolean;
}

/** Campo de PIN: solo dígitos, oculto, de 4 a 8 caracteres. */
export const PinInput: React.FC<PinInputProps> = ({ id, label, value, onChange, autoFocus, disabled }) => (
  <div className="form-field">
    <label className="form-label" htmlFor={id}>{label}</label>
    <input
      id={id}
      className="form-input auth-pin-input"
      type="password"
      inputMode="numeric"
      autoComplete="off"
      pattern="[0-9]*"
      maxLength={8}
      value={value}
      autoFocus={autoFocus}
      disabled={disabled}
      onChange={event => onChange(event.target.value.replace(/\D/g, '').slice(0, 8))}
    />
  </div>
);
