import { jsPDF } from 'jspdf';
import { formatMoney } from './format';
import {
  dayStateLabel, describeChange, weekdayName, weekLabel, type WeeklyClose,
} from './weeklyClose';

// jsPDF pesa ~400 kB: este módulo solo se carga al generar el PDF (import dinámico).
const INK = [55, 55, 55] as const;
const LINE = [160, 160, 160] as const;

interface Column { title: string; width: number; align: 'left' | 'right' }

/** Cierre semanal en una hoja A4 horizontal: tabla por día, total, comparación y avisos. */
export function createWeeklyClosePdf(
  close: WeeklyClose, scopeName: string, business?: string | null, generatedAt: Date = new Date(),
): jsPDF {
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
  const money = (value: number) => formatMoney(value);
  const { current, comparison } = close;
  let y = 16;
  const margin = 12;

  pdf.setTextColor(...INK);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(15);
  pdf.text(`Cierre semanal${business?.trim() ? ` - ${business.trim()}` : ''}`, margin, y);
  y += 6;
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(10);
  pdf.text(`Semana del ${weekLabel(current.start)}  |  ${scopeName}`, margin, y);
  y += 4.5;
  pdf.setFontSize(8);
  const stamp = generatedAt.toLocaleString('es-CO', { timeZone: 'America/Bogota' });
  pdf.text(`Generado ${stamp}. Solo ventas completadas.`, margin, y);
  y += 6;

  if (close.notices.length > 0) {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9);
    pdf.text('CIFRA PARCIAL - revisar antes de darla por final:', margin, y);
    y += 4.5;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    for (const notice of close.notices) {
      for (const line of pdf.splitTextToSize(`- ${notice}`, 273) as string[]) {
        pdf.text(line, margin + 2, y);
        y += 4;
      }
    }
    y += 2;
  }

  const columns: Column[] = [
    { title: 'Día', width: 36, align: 'left' },
    { title: 'Ventas', width: 14, align: 'right' },
    { title: 'Total ventas', width: 28, align: 'right' },
    { title: 'Cobrado', width: 28, align: 'right' },
    { title: 'Fiado', width: 26, align: 'right' },
    { title: 'Visitas', width: 14, align: 'right' },
    { title: 'Tiendas visit.', width: 20, align: 'right' },
    { title: 'Con compra', width: 18, align: 'right' },
    { title: 'Ausencias', width: 17, align: 'right' },
    { title: 'Pendientes', width: 18, align: 'right' },
    { title: 'Sin importar', width: 18, align: 'right' },
    { title: 'Estado', width: 24, align: 'left' },
  ];
  const drawRow = (cells: string[], bold = false, shaded = false) => {
    const height = 6.6;
    if (shaded) {
      pdf.setFillColor(238, 238, 238);
      pdf.rect(margin, y - 4.6, columns.reduce((sum, column) => sum + column.width, 0), height, 'F');
    }
    pdf.setFont('helvetica', bold ? 'bold' : 'normal');
    pdf.setFontSize(8.5);
    let x = margin;
    columns.forEach((column, index) => {
      const text = pdf.splitTextToSize(cells[index] ?? '', column.width - 2)[0] as string | undefined ?? '';
      pdf.text(text, column.align === 'right' ? x + column.width - 1 : x + 1, y, { align: column.align });
      x += column.width;
    });
    pdf.setDrawColor(...LINE);
    pdf.line(margin, y + 1.8, x, y + 1.8);
    y += height;
  };

  drawRow(columns.map(column => column.title), true, true);
  for (const day of current.days) {
    drawRow([
      `${weekdayName(day.date)} ${day.date.slice(8, 10)}/${day.date.slice(5, 7)}`,
      String(day.salesCount), money(day.total), money(day.total - day.credit), money(day.credit), String(day.visits),
      String(day.storesVisited), String(day.storesBought),
      String(day.absences), String(day.pending), String(day.missing.length), dayStateLabel(day),
    ]);
  }
  const t = current.totals;
  drawRow(['Total semana', String(t.salesCount), money(t.total), money(t.total - t.credit), money(t.credit), String(t.visits),
    String(t.storesVisited), String(t.storesBought),
    String(t.absences), String(t.pending), String(t.missing), close.notices.length > 0 ? 'Parcial' : 'Final'], true, true);
  const p = comparison.previous.totals;
  drawRow(['Semana anterior', String(p.salesCount), money(p.total), money(p.total - p.credit), money(p.credit), String(p.visits),
    String(p.storesVisited), String(p.storesBought),
    String(p.absences), String(p.pending), String(p.missing), '']);
  y += 3;
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(9.5);
  pdf.text(`Frente a la semana anterior (${weekLabel(comparison.previous.start)}): ${money(comparison.difference)} (${describeChange(comparison)})`, margin, y);
  y += 6;

  if (t.abonos > 0) {
    pdf.text(`Abonos de fiado en efectivo: ${money(t.abonos)}. Debes recibir ${money(t.total - t.credit + t.abonos)} (cobrado más abonos).`, margin, y);
    y += 6;
  }

  if (current.workers.length > 1) {
    pdf.setFontSize(9);
    pdf.text('Por vendedor', margin, y);
    y += 4.5;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    for (const item of current.workers) {
      pdf.text(`${item.worker.name}: ${money(item.total)} (cobrado ${money(item.total - item.credit)}, fiado ${money(item.credit)}${item.abonos > 0 ? `, abonos en efectivo ${money(item.abonos)}` : ''}) - ${item.salesCount} ventas, ${item.visits} visitas, ${item.workdays} jornadas`, margin + 2, y);
      y += 4.2;
    }
    y += 2;
  }
  if (current.storesWithoutVisit.length > 0) {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9);
    pdf.text(`Tiendas asignadas sin visita esta semana (${current.storesWithoutVisit.length})`, margin, y);
    y += 4.5;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    for (const line of (pdf.splitTextToSize(current.storesWithoutVisit.join(', '), 273) as string[]).slice(0, 6)) {
      pdf.text(line, margin + 2, y);
      y += 4;
    }
  }
  return pdf;
}
