import { jsPDF } from 'jspdf';
import type { ReturnTotals, SaleReturn } from '../types/returns';
import { formatMoney } from './format';
import { REASON_LABELS, STATUS_LABELS } from './returns';

// jsPDF pesa ~400 kB: este módulo solo se carga al generar el PDF (import dinámico).
const INK = [55, 55, 55] as const;
const LINE = [160, 160, 160] as const;

interface Column { title: string; width: number; align: 'left' | 'right' }

/** Lista de devoluciones en A4 horizontal, con los totales de las confirmadas. */
export function createReturnsPdf(
  rows: SaleReturn[],
  totals: ReturnTotals,
  rangeLabel: string,
  business?: string | null,
  generatedAt: Date = new Date(),
): jsPDF {
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
  const margin = 12;
  const pageHeight = pdf.internal.pageSize.getHeight();
  let y = 16;

  pdf.setTextColor(...INK);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(15);
  pdf.text(`Devoluciones${business?.trim() ? ` - ${business.trim()}` : ''}`, margin, y);
  y += 6;
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(10);
  pdf.text(`${rangeLabel}`, margin, y);
  y += 4.5;
  pdf.setFontSize(8);
  pdf.text(
    `Generado ${generatedAt.toLocaleString('es-CO')}. Los totales cuentan solo devoluciones confirmadas.`,
    margin,
    y,
  );
  y += 7;

  const columns: Column[] = [
    { title: 'N.º', width: 14, align: 'left' },
    { title: 'Fecha', width: 22, align: 'left' },
    { title: 'Venta', width: 16, align: 'left' },
    { title: 'Cliente', width: 50, align: 'left' },
    { title: 'Entregador', width: 40, align: 'left' },
    { title: 'Motivo', width: 38, align: 'left' },
    { title: 'Estado', width: 22, align: 'left' },
    { title: 'Unid.', width: 14, align: 'right' },
    { title: 'Valor', width: 30, align: 'right' },
    { title: 'IVA incl.', width: 28, align: 'right' },
  ];
  const width = columns.reduce((sum, column) => sum + column.width, 0);

  const drawRow = (cells: string[], bold = false, shaded = false) => {
    const height = 6.4;
    if (y + height > pageHeight - 12) {
      pdf.addPage();
      y = 16;
    }
    if (shaded) {
      pdf.setFillColor(238, 238, 238);
      pdf.rect(margin, y - 4.5, width, height, 'F');
    }
    pdf.setFont('helvetica', bold ? 'bold' : 'normal');
    pdf.setFontSize(8.5);
    let x = margin;
    columns.forEach((column, index) => {
      const text = (pdf.splitTextToSize(cells[index] ?? '', column.width - 2)[0] as string | undefined) ?? '';
      pdf.text(text, column.align === 'right' ? x + column.width - 1 : x + 1, y, { align: column.align });
      x += column.width;
    });
    pdf.setDrawColor(...LINE);
    pdf.line(margin, y + 1.8, x, y + 1.8);
    y += height;
  };

  drawRow(columns.map(column => column.title), true, true);
  for (const row of rows) {
    drawRow([
      String(row.id),
      row.return_date,
      `#${row.sale_id}`,
      row.customer_name ?? 'Consumidor final',
      row.deliverer_name ?? '-',
      REASON_LABELS[row.reason_code],
      STATUS_LABELS[row.status],
      String(row.total_units),
      formatMoney(row.total_value),
      formatMoney(row.total_tax),
    ]);
  }
  drawRow(
    ['', '', '', `${totals.count} devoluciones confirmadas`, '', '', '', String(totals.units),
      formatMoney(totals.value), formatMoney(totals.tax)],
    true,
    true,
  );
  return pdf;
}
