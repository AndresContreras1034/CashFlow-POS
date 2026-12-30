// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { setupDom } from '../../test/dom';
import { IntQuantityInput } from './IntQuantityInput';

setupDom();

function Line() {
  const [quantity, setQuantity] = useState(1);
  return <><IntQuantityInput aria-label="Cantidad" value={quantity} onValue={setQuantity} /><output>{quantity}</output></>;
}

describe('cantidad entera', () => {
  it('borrar y escribir 5 da 5, no 15; vacío al salir vuelve a la cantidad', () => {
    render(<Line />);
    const input = screen.getByLabelText<HTMLInputElement>('Cantidad');
    fireEvent.change(input, { target: { value: '' } });
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: '5' } });
    expect(screen.getByRole('status').textContent).toBe('5');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(input.value).toBe('5');
  });
});
