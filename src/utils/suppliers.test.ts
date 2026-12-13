import { describe, expect, it } from 'vitest';
import {
  buildRestockMessage,
  formatSupplierConditions,
  mailtoUrl,
  normalizeWhatsappNumber,
  priorityBadgeClass,
  priorityLabel,
  pluralize,
  RESTOCK_URGENCY_LABELS,
  supplierInitials,
  telUrl,
  whatsappUrl,
} from './suppliers';

describe('suppliers helpers', () => {
  it('normaliza números de WhatsApp', () => {
    expect(normalizeWhatsappNumber('+57 (301) 224-9460')).toBe('573012249460');
  });

  it('genera urls para teléfono, WhatsApp y correo', () => {
    expect(telUrl('+57 301 224 9460')).toBe('tel:+57 301 224 9460');
    expect(whatsappUrl('+57 301 224 9460')).toBe('https://wa.me/573012249460');
    expect(mailtoUrl('ventas@norte.com')).toBe('mailto:ventas@norte.com');
  });

  it('construye mensajes de reposición', () => {
    expect(buildRestockMessage({
      productName: 'Aceite',
      variantName: '500 ml',
      supplierName: 'Distribuidora Norte',
      urgency: 'critical',
      suggestedQty: 12,
    })).toBe('Solicitar Aceite (500 ml) a Distribuidora Norte: Crítico · 12 unidades.');
  });

  it('expone etiquetas y prioridad', () => {
    expect(RESTOCK_URGENCY_LABELS.critical).toBe('Crítico');
    expect(priorityLabel('preferred')).toBe('Preferido');
  });

  it('determina la clase css del badge de prioridad', () => {
    expect(priorityBadgeClass('normal')).toBe('suppliers-badge');
    expect(priorityBadgeClass('preferred')).toBe('suppliers-badge suppliers-badge-preferred');
    expect(priorityBadgeClass('urgent')).toBe('suppliers-badge suppliers-badge-urgent');
  });

  it('formatea las condiciones de entrega y pago', () => {
    expect(formatSupplierConditions(3, 30)).toBe('Entrega 3 d · Pago 30 d');
    expect(formatSupplierConditions(3, null)).toBe('Entrega 3 d');
    expect(formatSupplierConditions(null, 0)).toBe('Pago 0 d');
    expect(formatSupplierConditions(null, null)).toBe('—');
  });
});

describe('supplierInitials', () => {
  it('toma dos iniciales e ignora conectores y razón social', () => {
    expect(supplierInitials('Distribuidora Dulces del Valle S.A.S.')).toBe('DD');
    expect(supplierInitials('Panadería Don Pacho')).toBe('PD');
    expect(supplierInitials('  colombina  ')).toBe('C');
    expect(supplierInitials('Ñapa de la Casa')).toBe('ÑC');
    expect(supplierInitials('"El" 3 Hermanos')).toBe('E3');
    expect(supplierInitials('   ')).toBe('?');
  });
});

describe('pluralize', () => {
  it('usa singular solo con 1', () => {
    expect(pluralize(1, 'producto', 'productos')).toBe('1 producto');
    expect(pluralize(0, 'producto', 'productos')).toBe('0 productos');
    expect(pluralize(1200, 'producto', 'productos')).toBe('1.200 productos');
  });
});
