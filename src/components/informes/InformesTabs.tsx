import { Link } from 'react-router-dom';

export const INFORMES_SECTIONS = [
  { key: 'resumen', label: 'Resumen' },
  { key: 'agenda', label: 'Agenda' },
  { key: 'hoy', label: 'Hoy' },
  { key: 'semana', label: 'Mi semana' },
  { key: 'devoluciones', label: 'Devoluciones' },
  { key: 'visita', label: 'Visitas' },
] as const;
export type InformesSection = (typeof INFORMES_SECTIONS)[number]['key'];

/** Un entregador no vende ni visita: solo ve su agenda (entregas) y las devoluciones. */
const DELIVERER_SECTIONS: readonly InformesSection[] = ['agenda', 'devoluciones'];

export const sectionsForRole = (role?: 'seller' | 'deliverer') =>
  INFORMES_SECTIONS.filter(section => role !== 'deliverer' || DELIVERER_SECTIONS.includes(section.key));

export const parseInformesSection = (value: string | null, role?: 'seller' | 'deliverer'): InformesSection => {
  const found = sectionsForRole(role).find(section => section.key === value)?.key;
  if (found) return found;
  return role === 'deliverer' ? 'agenda' : 'resumen';
};

/** Secciones de «Informes»: pestañas subrayadas (no son la barra inferior). */
export function InformesTabs({ active, role }: { active: InformesSection; role?: 'seller' | 'deliverer' }) {
  return (
    <nav className="informes-tabs" aria-label="Secciones de informes">
      {sectionsForRole(role).map(section => (
        <Link
          key={section.key}
          to={`/worker-report?s=${section.key}`}
          replace
          className={`informes-tab${section.key === active ? ' is-active' : ''}`}
          aria-current={section.key === active ? 'page' : undefined}
        >
          {section.label}
        </Link>
      ))}
    </nav>
  );
}
