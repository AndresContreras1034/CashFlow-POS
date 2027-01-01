import { jsPDF } from 'jspdf';
import logoData from '../assets/mundo-de-sabores-logo.jpg?inline';
import type { WorkdayExport, WorkdaySale } from '../types/workforce';
import { formatMoney } from './format';
import { formatQty } from './quantity';

export type InvoiceOrientation = 'portrait' | 'landscape';

/** Encabezado de la factura. Sin teléfono no se imprime esa línea. */
export interface InvoiceBusiness {
  business_name?: string | null;
  phone?: string | null;
}

export interface WorkdayInvoice {
  workday: WorkdayExport;
  sale: WorkdaySale;
}

/** Teléfonos de pedidos de la distribuidora: van arriba en todas las facturas. */
const ORDER_PHONES = '3222600191 - 3118550045';

const COLORS = {
  ink: [55, 55, 55] as const,
  border: [145, 145, 145] as const,
};

function customerDetails(workday: WorkdayExport, sale: WorkdaySale) {
  const key = sale.customer_key;
  const registered = workday.customers_registered.find(customer => customer.key === key);
  const visit = workday.visits.find(item => item.id === sale.visit_id);
  const planned = workday.route?.stops.find(stop => stop.customer_key === key);
  return {
    name: registered?.name ?? visit?.customer_name ?? planned?.customer_name ?? (key ? 'Cliente' : 'Consumidor final'),
    phone: registered?.phone?.trim() || '—',
    address: registered?.address?.trim() || '—',
    observation: sale.observations?.trim() || '',
  };
}

function createPdf(orientation: InvoiceOrientation): jsPDF {
  return new jsPDF({ orientation, unit: 'mm', format: 'a4', compress: true });
}

function formattedDate(value: string | null | undefined): string {
  if (!value) return '—';
  const [year, month, day] = value.slice(0, 10).split('-');
  return year && month && day ? `${Number(day)}/${Number(month)}/${year}` : value;
}

function drawInlineField(
  pdf: jsPDF,
  label: string,
  value: string,
  x: number,
  y: number,
  width: number,
) {
  const labelText = `${label}:`;
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.5);
  pdf.setTextColor(...COLORS.ink);
  pdf.text(labelText, x, y);
  const valueX = x + pdf.getTextWidth(labelText) + 1;
  const valueWidth = Math.max(4, width - (valueX - x) - 1);
  let fontSize = 7.5;
  pdf.setFont('helvetica', 'normal');
  while (fontSize > 6 && pdf.getTextWidth(value || '—') > valueWidth) {
    fontSize -= 0.25;
    pdf.setFontSize(fontSize);
  }
  const lines = pdf.splitTextToSize(value || '—', valueWidth) as string[];
  pdf.text(lines[0] ?? '—', valueX, y);
}

function drawInvoice(
  pdf: jsPDF,
  invoice: WorkdayInvoice,
  orientation: InvoiceOrientation,
  startPage: boolean,
  business: { name: string },
) {
  if (!startPage) pdf.addPage('a4', orientation);
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 12;
  const right = pdf.internal.pageSize.getWidth() - margin;
  const contentWidth = right - margin;
  const { sale, workday } = invoice;
  const customer = customerDetails(workday, sale);
  let y = margin;

  // Descripción, cantidad, valor y total.
  const columns = [contentWidth * 0.52, contentWidth * 0.1, contentWidth * 0.19, contentWidth * 0.19];
  const columnX = [margin];
  for (const width of columns) columnX.push(columnX[columnX.length - 1] + width);

  const line = () => {
    pdf.setDrawColor(...COLORS.border);
    pdf.setLineWidth(0.25);
    pdf.line(margin, y, right, y);
  };
  const tableHeader = () => {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8);
    pdf.text('Descripción', columnX[0], y + 4);
    pdf.text('Cant.', columnX[1] + columns[1] / 2, y + 4, { align: 'center' });
    pdf.text('Valor', columnX[3] - 2, y + 4, { align: 'right' });
    pdf.text('Total', right, y + 4, { align: 'right' });
    y += 6;
    line();
    pdf.setFont('helvetica', 'normal');
  };

  // El número de factura, muy pequeño, arriba del todo.
  pdf.setTextColor(...COLORS.ink);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(6);
  pdf.text(sale.invoice, right, margin - 4, { align: 'right' });

  pdf.addImage(logoData, 'JPEG', margin, y, 24, 16.4);
  const businessX = margin + 28;
  const businessWidth = right - businessX;
  pdf.setFont('helvetica', 'bold');
  let nameSize = 14;
  pdf.setFontSize(nameSize);
  while (nameSize > 9 && pdf.getTextWidth(business.name) > businessWidth) pdf.setFontSize(--nameSize);
  if (business.name) pdf.text((pdf.splitTextToSize(business.name, businessWidth) as string[])[0], businessX, y + 7);
  pdf.setFontSize(10);
  pdf.text(ORDER_PHONES, businessX, y + 13);
  y += 20;
  line();
  const half = contentWidth * 0.5;
  drawInlineField(pdf, 'FECHA DEL PEDIDO', formattedDate(sale.created_at), margin, y + 6, half);
  drawInlineField(pdf, 'VENDEDOR', workday.worker.name || '—', margin + half, y + 6, half);
  drawInlineField(pdf, 'CLIENTE', customer.name, margin, y + 12, half);
  drawInlineField(pdf, 'CELULAR', customer.phone, margin + half, y + 12, half);
  drawInlineField(pdf, 'DIRECCIÓN', customer.address, margin, y + 18, contentWidth);
  y += 22;
  line();
  tableHeader();

  let rowsOnPage = 0;
  pdf.setFontSize(8);
  for (const item of sale.items) {
    const description = pdf.splitTextToSize(item.name, columns[0] - 3) as string[];
    const rowHeight = Math.max(7, description.length * 3.8 + 3);
    if (rowsOnPage > 0 && y + rowHeight > pageHeight - margin - 12) {
      pdf.addPage('a4', orientation);
      y = margin;
      pdf.setFont('helvetica', 'bold');
      pdf.text(`FACTURA ${sale.invoice} (continuación)`, margin, y + 4);
      y += 8;
      tableHeader();
      rowsOnPage = 0;
    }
    const textY = y + 4.8;
    pdf.text(description, columnX[0], textY);
    pdf.text(item.quantity_milli !== undefined ? formatQty(item.quantity_milli) : String(item.quantity), columnX[1] + columns[1] / 2, textY, { align: 'center' });
    pdf.text(formatMoney(item.unit_price), columnX[3] - 2, textY, { align: 'right' });
    pdf.text(formatMoney(item.subtotal + item.tax), right, textY, { align: 'right' });
    y += rowHeight;
    rowsOnPage += 1;
  }

  line();
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(11);
  pdf.text('TOTAL', columnX[2], y + 7);
  pdf.text(formatMoney(sale.total), right, y + 7, { align: 'right' });
  y += 11;
  // Venta fiada o a medias: el tendero ve cuánto pagó y cuánto quedó por pagar.
  const paid = sale.payments.reduce((sum, payment) => sum + payment.amount, 0);
  if (paid < sale.total) {
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.text(`Pagado al vender: ${formatMoney(paid)}  ·  Por pagar: ${formatMoney(sale.total - paid)}`, right, y + 3, { align: 'right' });
    y += 6;
  }

  // Recuadro pequeño de observaciones, siempre al final de la hoja (vacío sirve para anotar a mano).
  const boxHeight = 18;
  const boxTop = pageHeight - margin - boxHeight;
  if (y > boxTop - 2) pdf.addPage('a4', orientation);
  pdf.setDrawColor(...COLORS.border);
  pdf.setLineWidth(0.25);
  pdf.rect(margin, boxTop, contentWidth, boxHeight);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7);
  pdf.text('Observaciones:', margin + 2, boxTop + 4);
  if (customer.observation) {
    pdf.setFont('helvetica', 'normal');
    const lines = (pdf.splitTextToSize(customer.observation, contentWidth - 4) as string[]).slice(0, 3);
    pdf.text(lines, margin + 2, boxTop + 8);
  }
}

export function createWorkdayInvoicesPdf(
  invoices: WorkdayInvoice[],
  orientation: InvoiceOrientation,
  business: InvoiceBusiness = {},
): jsPDF {
  const pdf = createPdf(orientation);
  const header = { name: business.business_name?.trim() || 'Mundo de Sabores' };
  invoices.forEach((invoice, index) => drawInvoice(pdf, invoice, orientation, index === 0, header));
  return pdf;
}

export function collectWorkdayInvoices(workdays: WorkdayExport[]): WorkdayInvoice[] {
  return workdays.flatMap(workday =>
    workday.sales
      .filter(sale => sale.status === 'completed')
      .map(sale => ({ workday, sale })),
  ).sort((a, b) => a.sale.created_at.localeCompare(b.sale.created_at));
}

export function filterWorkdayInvoicesByDate(invoices: WorkdayInvoice[], date: string | null): WorkdayInvoice[] {
  if (!date) return invoices;
  return invoices.filter(invoice => invoice.workday.shift.opened_at.slice(0, 10) === date);
}

export function invoiceFileName(value: string): string {
  return value.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/\s+/g, '-').slice(0, 80) || 'facturas';
}
