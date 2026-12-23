import type { ReactNode } from 'react';

/** Datos de bajo valor (GPS, distancias, precisión) plegados tras «Ver detalle técnico» (ADM-20). */
export function TechDetail({ children }: { children: ReactNode }) {
  return (
    <details className="tech-detail">
      <summary>Ver detalle técnico</summary>
      <div className="tech-detail__body">{children}</div>
    </details>
  );
}
