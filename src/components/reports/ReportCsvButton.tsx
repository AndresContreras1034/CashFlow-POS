import { useRef } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { saveReportCsv } from '../../services/reports.service';
import { toCsv } from '../../utils/csv';
import type { ReportCsv } from '../../utils/reportExport';
import { printReport, printTargetOf } from '../../utils/printReport';
import { ActionButton } from '../ui/ActionButton';
import './ReportCsvButton.css';

interface ReportCsvButtonProps {
  disabled: boolean;
  buildReport: () => ReportCsv | null;
}

export function ReportCsvButton({ disabled, buildReport }: ReportCsvButtonProps) {
  const container = useRef<HTMLDivElement>(null);
  // Imprimir o guardar como PDF: la sección del reporte donde está este botón.
  const printCurrent = async () => printReport(printTargetOf(container.current));

  const exportCsv = async () => {
    const report = buildReport();
    if (!report) return { message: 'No hay datos para exportar', silent: true };
    const filePath = await save({
      defaultPath: report.filename,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (!filePath) return { message: 'Guardado cancelado', silent: true };
    await saveReportCsv(filePath, toCsv(report.headers, report.rows));
    return 'CSV guardado';
  };

  return (
    <div className="reports-export" ref={container}>
      <ActionButton
        className="btn btn-ghost"
        disabled={disabled}
        action={exportCsv}
        pendingLabel="Exportando…"
        errorPrefix="No se pudo guardar el CSV"
      >
        Exportar CSV
      </ActionButton>
      <ActionButton
        className="btn btn-ghost"
        disabled={disabled}
        action={printCurrent}
        pendingLabel="Abriendo…"
        errorPrefix="No se pudo imprimir"
      >
        Imprimir / PDF
      </ActionButton>
    </div>
  );
}
