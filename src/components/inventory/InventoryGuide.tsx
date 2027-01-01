import React from 'react';

const EXAMPLES = [
  { category: 'Dulces', product: 'Chocolate M&M', variants: 'Maní · Leche · Bolsa 45 g' },
  { category: 'Medicamentos', product: 'Acetaminofén', variants: '500 mg caja x 100 · Jarabe 90 ml' },
  { category: 'Aseo', product: 'Jabón de barra', variants: 'Avena 120 g · Antibacterial 120 g' },
];

/** Ayuda corta: cómo se ordena el inventario. Solo texto. */
export const InventoryGuide: React.FC = () => (
  <details className="inv-guide">
    <summary>¿Cómo agregar inventario?</summary>
    <ol>
      <li><strong>Categoría:</strong> el estante grande (Dulces, Medicamentos, Aseo). Créala primero con el botón «Categorías».</li>
      <li><strong>Producto:</strong> el nombre con el que lo pide el cliente. Botón «+ Nuevo producto».</li>
      <li>
        <strong>Variedad:</strong> entra al producto y pulsa «+ Nueva variante»: sabor, tamaño o presentación, cada una
        con su precio, costo y existencias. Si viene en caja, escribe cuántas unidades trae.
      </li>
      <li><strong>Proveedor:</strong> asígnalo desde el producto para saber a quién pedirle.</li>
    </ol>
    <table>
      <thead><tr><th>Categoría</th><th>Producto</th><th>Variedades</th></tr></thead>
      <tbody>
        {EXAMPLES.map(row => (
          <tr key={row.category}><td>{row.category}</td><td>{row.product}</td><td>{row.variants}</td></tr>
        ))}
      </tbody>
    </table>
    <p>
      Ordénalo como lo pide tu cliente: si pide «M&M de maní», el producto es M&M y la variedad es maní. Si tienes muchos
      productos, es más rápido «Importar desde Excel».
    </p>
  </details>
);
