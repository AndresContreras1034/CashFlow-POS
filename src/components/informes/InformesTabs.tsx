import { Link } from 'react-router-dom';

export const INFORMES_SECTIONS = [
  { key: 'hoy', label: 'Hoy' },
  { key: 'semana', label: 'Mi semana' },
  { key: 'devoluciones', label: 'Devoluciones' },
  { key: 'visita', label: 'Visitas' },
] as const;
export type InformesSection = (typeof INFORMES_SECTIONS)[number]['key'];

export const parseInformesSection = (value: string | null): InformesSection =>
  INFORMES_SECTIONS.find(section => section.key === value)?.key ?? 'hoy';

/** Secciones de «Informes»: pestañas subrayadas (no son la barra inferior). */
export function InformesTabs({ active }: { active: InformesSection }) {
  return (
    <nav className="informes-tabs" aria-label="Secciones de informes">
      {INFORMES_SECTIONS.map(section => (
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
