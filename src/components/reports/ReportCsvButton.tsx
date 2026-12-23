import { save } from '@tauri-apps/plugin-dialog';
import { saveReportCsv } from '../../services/reports.service';
import { toCsv } from '../../utils/csv';
import type { ReportCsv } from '../../utils/reportExport';
import { ActionButton } from '../ui/ActionButton';
import './ReportCsvButton.css';

interface ReportCsvButtonProps {
  disabled: boolean;
  buildReport: () => ReportCsv | null;
}

export function ReportCsvButton({ disabled, buildReport }: ReportCsvButtonProps) {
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
    <div className="reports-export">
      <ActionButton
        className="btn btn-ghost"
        disabled={disabled}
        action={exportCsv}
        pendingLabel="Exportando…"
        errorPrefix="No se pudo guardar el CSV"
      >
        Exportar CSV
      </ActionButton>
    </div>
  );
}
