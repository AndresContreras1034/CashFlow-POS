import { jsPDF } from 'jspdf';
// Copia reducida del logo (450 px, JPEG): se imprime a 37 mm, y el original
// de 442 kB inflaba la app y cada PDF.
import logoData from '../assets/mundo-de-sabores-logo-factura.jpg?inline';
import type { WorkdayExport, WorkdaySale } from '../types/workforce';
import type { InvoiceOrientation, WorkdayInvoice } from './workdayInvoices';
import { formatMoney } from './format';

// jsPDF pesa ~400 kB: este módulo solo se carga al generar un PDF
// (import dinámico). Lo que no dibuja vive en ./workdayInvoices.
export type { InvoiceOrientation, WorkdayInvoice } from './workdayInvoices';
export {
  collectWorkdayInvoices, filterWorkdayInvoicesByDate,
} from './workdayInvoices';

const COLORS = {
  ink: [55, 55, 55] as const,
  border: [145, 145, 145] as const,
};

function customerDetails(workday: WorkdayExport, sale: WorkdaySale) {
  const key = sale.customer_key;
  const registered = workday.customers_registered.find(customer => customer.key === key);
  const visit = workday.visits.find(item => item.id === sale.visit_id);
  const planned = workday.route?.stops.find(stop => stop.customer_key === key);
  const documentKey = key?.match(/^(NIT|CC):(.+)$/);
  const address = registered?.address?.trim() || '';
  const addressParts = address.split(',').map(part => part.trim()).filter(Boolean);
  const inferredCity = addressParts.length >= 3 ? addressParts[addressParts.length - 2] : '';

  return {
    name: registered?.name ?? visit?.customer_name ?? planned?.customer_name ?? (key ? 'Cliente' : 'Consumidor final'),
    documentType: registered?.document_type || documentKey?.[1] || 'CC',
    documentNumber: registered?.document_number || documentKey?.[2] || '—',
    phone: registered?.phone || '—',
    address: address || '—',
    city: registered?.city?.trim() || inferredCity || '—',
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

/** Lo de Ajustes → Negocio que sale en el encabezado. */
export interface InvoiceBusiness {
  business_name?: string | null;
  address?: string | null;
  phone?: string | null;
}

const oneLine = (value: string | null | undefined): string => value?.replace(/\s+/g, ' ').trim() ?? '';

function drawInvoice(
  pdf: jsPDF,
  invoice: WorkdayInvoice,
  orientation: InvoiceOrientation,
  startPage: boolean,
  business: { name: string; address: string; phone: string },
) {
  if (!startPage) pdf.addPage('a4', orientation);
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 12;
  const right = pageWidth - margin;
  const contentWidth = right - margin;
  const sale = invoice.sale;
  const workday = invoice.workday;
  const customer = customerDetails(workday, sale);
  let y = margin;

  const columns = [
    contentWidth * 0.13,
    contentWidth * 0.42,
    contentWidth * 0.09,
    contentWidth * 0.2,
  ];
  columns.push(contentWidth - columns.reduce((total, width) => total + width, 0));
  const columnX = [margin];
  for (const width of columns) columnX.push(columnX[columnX.length - 1] + width);

  const drawBrandHeader = () => {
    pdf.addImage(logoData, 'JPEG', margin, y, 37, 25.3);
    const businessX = margin + 43;
    // El número de factura y la fecha ocupan los últimos 40 mm.
    const businessWidth = right - businessX - 40;
    pdf.setFont('times', 'bolditalic');
    pdf.setTextColor(...COLORS.ink);
    let nameSize = 15;
    pdf.setFontSize(nameSize);
    while (nameSize > 9 && pdf.getTextWidth(business.name) > businessWidth) {
      nameSize -= 0.5;
      pdf.setFontSize(nameSize);
    }
    const nameLines = pdf.splitTextToSize(business.name, businessWidth) as string[];
    if (business.name) pdf.text(nameLines[0], businessX, y + 7);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    // Dos líneas como máximo: debajo va el teléfono y a la derecha la fecha.
    const addressLines = pdf.splitTextToSize(
      `DIRECCIÓN: ${business.address || '—'}`,
      businessWidth,
    ) as string[];
    pdf.text(addressLines.slice(0, 2), businessX, y + 14);
    if (business.phone) {
      const phoneLines = pdf.splitTextToSize(`TEL: ${business.phone}`, businessWidth) as string[];
      pdf.text(phoneLines[0], businessX, y + 20);
    }

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(11);
    pdf.text(sale.invoice, right, y + 6, { align: 'right' });
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7);
    pdf.text('FECHA DE ENTREGA:', right, y + 16, { align: 'right' });
    pdf.setFontSize(7.5);
    pdf.text(formattedDate(sale.delivery_date), right, y + 22, { align: 'right' });

    pdf.setDrawColor(...COLORS.border);
    pdf.setLineWidth(0.25);
    pdf.line(margin, y + 29, right, y + 29);
    y += 34;
  };

  const drawCustomerBlock = () => {
    const blockHeight = 42;
    const leftX = margin + 3;
    const leftWidth = contentWidth * 0.59;
    const rightX = margin + contentWidth * 0.62;
    const rightWidth = right - rightX - 3;
    const rowGap = 7.2;

    pdf.setDrawColor(...COLORS.border);
    pdf.rect(margin, y, contentWidth, blockHeight);
    drawInlineField(pdf, 'CLIENTE', customer.name, leftX, y + 6, leftWidth);
    drawInlineField(pdf, customer.documentType, customer.documentNumber, leftX, y + 6 + rowGap, leftWidth);
    drawInlineField(pdf, 'CELULAR', customer.phone, leftX, y + 6 + rowGap * 2, leftWidth);
    drawInlineField(pdf, 'DIRECCIÓN', customer.address, leftX, y + 6 + rowGap * 3, leftWidth);
    drawInlineField(pdf, 'CIUDAD', customer.city, leftX, y + 6 + rowGap * 4, leftWidth);

    drawInlineField(pdf, 'FECHA DEL PEDIDO', formattedDate(sale.created_at), rightX, y + 8, rightWidth);
    drawInlineField(pdf, 'VENDEDOR', workday.worker.name, rightX, y + 16, rightWidth);
    drawInlineField(pdf, 'CELULAR VENDEDOR', workday.worker.phone || '—', rightX, y + 24, rightWidth);
    drawInlineField(pdf, 'RUTA', workday.route?.name ?? '—', rightX, y + 32, rightWidth);
    y += blockHeight + 5;
  };

  const drawTableHeader = () => {
    const tableTop = y;
    const headings = ['Código', 'Descripción', 'Cant.', 'Valor unitario', 'Total'];
    const headerHeight = 8;
    pdf.setDrawColor(...COLORS.border);
    pdf.setLineWidth(0.25);
    pdf.rect(margin, tableTop, contentWidth, headerHeight);
    for (let index = 1; index < columnX.length - 1; index += 1) {
      pdf.line(columnX[index], tableTop, columnX[index], tableTop + headerHeight);
    }

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7.5);
    pdf.setTextColor(...COLORS.ink);
    headings.forEach((heading, index) => {
      const centerX = columnX[index] + columns[index] / 2;
      pdf.text(heading, centerX, tableTop + 5.2, { align: 'center' });
    });
    y += headerHeight;
  };

  const drawContinuation = (tableTop: number, headerHeight: number, rowsEnd: number) => {
    pdf.setDrawColor(...COLORS.border);
    pdf.rect(margin, tableTop, contentWidth, rowsEnd - tableTop);
    for (let index = 1; index < columnX.length - 1; index += 1) {
      pdf.line(columnX[index], tableTop, columnX[index], rowsEnd);
    }
    pdf.line(margin, tableTop + headerHeight, right, tableTop + headerHeight);
    pdf.addPage('a4', orientation);
    y = margin;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8);
    pdf.setTextColor(...COLORS.ink);
    pdf.text(`FACTURA ${sale.invoice} (continuación)`, margin, y + 4);
    y += 8;
    drawTableHeader();
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
  };

  drawBrandHeader();
  drawCustomerBlock();

  let tableTop = y;
  const headerHeight = 8;
  drawTableHeader();
  let rowsOnPage = 0;
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.5);

  for (const [itemIndex, item] of sale.items.entries()) {
    const descriptionLines = pdf.splitTextToSize(item.name, columns[1] - 4) as string[];
    const codeLines = pdf.splitTextToSize(item.barcode, columns[0] - 4) as string[];
    const rowHeight = Math.max(8, Math.max(descriptionLines.length, codeLines.length) * 4 + 3);
    // Solo la última fila reserva lugar para el total y las observaciones.
    const minimumSpaceAfterRows = itemIndex === sale.items.length - 1 ? 43 : 0;
    if (rowsOnPage > 0 && y + rowHeight + minimumSpaceAfterRows > pageHeight - margin) {
      drawContinuation(tableTop, headerHeight, y);
      tableTop = y - headerHeight;
      rowsOnPage = 0;
    }

    const textY = y + Math.min(rowHeight - 1.5, 5);
    pdf.setTextColor(...COLORS.ink);
    pdf.text(codeLines, columnX[0] + 2, textY);
    pdf.text(descriptionLines, columnX[1] + 2, textY);
    pdf.text(String(item.quantity), columnX[2] + columns[2] / 2, textY, { align: 'center' });
    pdf.text(formatMoney(item.unit_price), columnX[3] + columns[3] - 2, textY, { align: 'right' });
    pdf.text(formatMoney(item.subtotal + item.tax), columnX[4] + columns[4] - 2, textY, { align: 'right' });
    y += rowHeight;
    rowsOnPage += 1;
  }

  const totalTop = y;
  const totalHeight = 8;
  y += totalHeight;
  pdf.setDrawColor(...COLORS.border);
  pdf.setLineWidth(0.25);
  pdf.rect(margin, tableTop, contentWidth, y - tableTop);
  for (let index = 1; index < columnX.length - 1; index += 1) {
    pdf.line(columnX[index], tableTop, columnX[index], y);
  }
  pdf.line(margin, tableTop + headerHeight, right, tableTop + headerHeight);
  pdf.line(margin, totalTop, right, totalTop);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  pdf.setTextColor(...COLORS.ink);
  pdf.text('TOTAL', columnX[1] + 2, totalTop + 5.3);
  pdf.text(formatMoney(sale.total), columnX[5] - 2, totalTop + 5.3, { align: 'right' });

  y += 5;
  const observationHeight = Math.max(18, pageHeight - margin - y);
  pdf.rect(margin, y, contentWidth, observationHeight);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8);
  pdf.text('OBSERVACIONES:', margin + 3, y + 5);
  if (customer.observation) {
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    const observationLines = pdf.splitTextToSize(customer.observation, contentWidth - 6) as string[];
    pdf.text(observationLines, margin + 3, y + 11);
  }
}

export function createWorkdayInvoicesPdf(
  invoices: WorkdayInvoice[],
  orientation: InvoiceOrientation,
  /** Sin dirección sale «—»; sin teléfono no sale esa línea. */
  settings?: InvoiceBusiness | null,
): jsPDF {
  const pdf = createPdf(orientation);
  const business = {
    name: oneLine(settings?.business_name),
    address: oneLine(settings?.address),
    phone: oneLine(settings?.phone),
  };
  invoices.forEach((invoice, index) => drawInvoice(pdf, invoice, orientation, index === 0, business));
  return pdf;
}
