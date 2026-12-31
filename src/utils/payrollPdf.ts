import { jsPDF } from 'jspdf';
import { formatMoney } from './format';
import { adjustmentText, bpsToPercentText, lineState, payrollPeriodLabel, PERIOD_LABELS, type PayrollPreview } from './payroll';

// jsPDF pesa ~400 kB: este módulo solo se carga al generar el PDF (import dinámico).
const INK = [55, 55, 55] as const;
const LINE = [160, 160, 160] as const;

interface Column { title: string; width: number; align: 'left' | 'right' }

/** Pago al personal del período en A4 horizontal: tabla por persona, total, fórmulas y avisos. */
export function createPayrollPdf(
  preview: PayrollPreview, notices: string[], business?: string | null, generatedAt: Date = new Date(),
): jsPDF {
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
  const money = (value: number) => formatMoney(value, undefined, preview.currency_decimals);
  const margin = 12;
  let y = 16;
  const ensureRoom = (needed: number) => {
    if (y + needed > 198) { pdf.addPage(); y = 16; }
  };

  pdf.setTextColor(...INK);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(15);
  pdf.text(`Pago al personal${business?.trim() ? ` - ${business.trim()}` : ''}`, margin, y);
  y += 6;
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(10);
  pdf.text(`Período ${PERIOD_LABELS[preview.period_kind].toLowerCase()}: ${payrollPeriodLabel(preview.period_start, preview.period_end)}`, margin, y);
  y += 4.5;
  pdf.setFontSize(8);
  pdf.text(`Generado ${generatedAt.toLocaleString('es-CO', { timeZone: 'America/Bogota' })}. Solo ventas entregadas y no anuladas.`, margin, y);
  y += 6;

  if (notices.length > 0) {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9);
    pdf.text('CIFRA PARCIAL - revisar antes de darla por final:', margin, y);
    y += 4.5;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    for (const notice of notices) {
      for (const text of pdf.splitTextToSize(`- ${notice}`, 273) as string[]) {
        ensureRoom(5);
        pdf.text(text, margin + 2, y);
        y += 4;
      }
    }
    y += 2;
  }

  const columns: Column[] = [
    { title: 'Persona', width: 36, align: 'left' },
    { title: 'Sueldo', width: 25, align: 'right' },
    { title: 'Ventas', width: 13, align: 'right' },
    { title: 'Total ventas', width: 26, align: 'right' },
    { title: 'Devol.', width: 20, align: 'right' },
    { title: 'Ajuste edic.', width: 20, align: 'right' },
    { title: '%', width: 12, align: 'right' },
    { title: 'Comisión', width: 22, align: 'right' },
    { title: 'Total a pagar', width: 27, align: 'right' },
    { title: 'Reserva', width: 22, align: 'right' },
    { title: 'A pagar ahora', width: 27, align: 'right' },
    { title: 'Estado', width: 23, align: 'left' },
  ];
  const drawRow = (cells: string[], bold = false, shaded = false) => {
    ensureRoom(8);
    const height = 6.6;
    if (shaded) {
      pdf.setFillColor(238, 238, 238);
      pdf.rect(margin, y - 4.6, columns.reduce((sum, column) => sum + column.width, 0), height, 'F');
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
  for (const line of preview.lines) {
    drawRow([
      line.name, money(line.base_amount), String(line.sales_count), money(line.sales_total), money(line.returns_total), money(line.edit_adjustments_total),
      line.receives_commission ? bpsToPercentText(line.commission_bps) : '-', money(line.commission_amount),
      money(line.total_pay), money(line.advance_reserve), money(line.net_to_pay_now), lineState(line),
    ]);
  }
  const sum = (pick: (line: PayrollPreview['lines'][number]) => number) => preview.lines.reduce((total, line) => total + pick(line), 0);
  drawRow([
    'Total', money(sum(line => line.base_amount)), String(sum(line => line.sales_count)), money(sum(line => line.sales_total)),
    money(sum(line => line.returns_total)), money(sum(line => line.edit_adjustments_total)), '', money(sum(line => line.commission_amount)), money(sum(line => line.total_pay)),
    money(sum(line => line.advance_reserve)), money(sum(line => line.net_to_pay_now)),
    notices.length > 0 ? 'Parcial' : 'Final',
  ], true, true);
  y += 4;

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(9);
  ensureRoom(8);
  pdf.text('Fórmula aplicada a cada persona', margin, y);
  y += 4.5;
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.5);
  for (const line of preview.lines) {
    for (const text of pdf.splitTextToSize(`${line.name}: ${line.formula}`, 273) as string[]) {
      ensureRoom(5);
      pdf.text(text, margin + 2, y);
      y += 4;
    }
  }
  const adjustments = preview.lines.flatMap(line => line.edit_adjustments.map(item => `${line.name}: ${adjustmentText(item, money)}`));
  if (adjustments.length > 0) {
    y += 2;
    ensureRoom(10);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9);
    pdf.text('Ajustes de períodos ya liquidados (ventas editadas y devoluciones anuladas)', margin, y);
    y += 4.5;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    for (const entry of adjustments) {
      for (const text of pdf.splitTextToSize(entry, 273) as string[]) {
        ensureRoom(5);
        pdf.text(text, margin + 2, y);
        y += 4;
      }
    }
  }
  return pdf;
}
