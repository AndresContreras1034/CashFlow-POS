import type { WorkerProfile } from '../types/workforce';

export const MOCK_WORKER_MONTHS = [
  { id: '2026-01', label: 'Enero 2026', shortLabel: 'Ene', salesFactor: 0.69, targetFactor: 0.73 },
  { id: '2026-02', label: 'Febrero 2026', shortLabel: 'Feb', salesFactor: 0.63, targetFactor: 0.68 },
  { id: '2026-03', label: 'Marzo 2026', shortLabel: 'Mar', salesFactor: 0.77, targetFactor: 0.79 },
  { id: '2026-04', label: 'Abril 2026', shortLabel: 'Abr', salesFactor: 0.72, targetFactor: 0.75 },
  { id: '2026-05', label: 'Mayo 2026', shortLabel: 'May', salesFactor: 0.83, targetFactor: 0.86 },
  { id: '2026-06', label: 'Junio 2026', shortLabel: 'Jun', salesFactor: 0.79, targetFactor: 0.82 },
  { id: '2026-07', label: 'Julio 2026', shortLabel: 'Jul', salesFactor: 0.87, targetFactor: 0.89 },
  { id: '2026-08', label: 'Agosto 2026', shortLabel: 'Ago', salesFactor: 0.91, targetFactor: 0.9 },
  { id: '2026-09', label: 'Septiembre 2026', shortLabel: 'Sep', salesFactor: 0.84, targetFactor: 0.88 },
  { id: '2026-10', label: 'Octubre 2026', shortLabel: 'Oct', salesFactor: 0.89, targetFactor: 0.92 },
  { id: '2026-11', label: 'Noviembre 2026', shortLabel: 'Nov', salesFactor: 0.94, targetFactor: 0.96 },
  { id: '2026-12', label: 'Diciembre 2026 · al día 6', shortLabel: 'Dic*', salesFactor: 0.18, targetFactor: 0.2 },
] as const;

export const MOCK_WORKER_PROFILES: WorkerProfile[] = [
  { id: 'w1', name: 'Andrés Rojas', role: 'Vendedor de ruta' },
  { id: 'w2', name: 'Laura Méndez', role: 'Vendedora de ruta' },
];

export const MOBILE_WORKER_ID = 'w1';

export function getMobileWorkerProfile(): WorkerProfile {
  const worker = MOCK_WORKER_PROFILES.find(profile => profile.id === MOBILE_WORKER_ID);
  if (!worker) throw new Error('No está configurado el perfil de trabajador móvil.');
  return worker;
}

const BASE_WORKERS = [
  { id: 'laura-mendez', name: 'Laura Méndez', role: 'Asesora de ventas', initials: 'LM', sales: 184, revenue: 12480000, target: 92, rating: 4.9, status: 'En turno' },
  { id: 'andres-rojas', name: 'Andrés Rojas', role: 'Caja y atención', initials: 'AR', sales: 156, revenue: 10260000, target: 81, rating: 4.8, status: 'En turno' },
  { id: 'camila-torres', name: 'Camila Torres', role: 'Asesora de ventas', initials: 'CT', sales: 143, revenue: 9840000, target: 76, rating: 4.9, status: 'Descanso' },
  { id: 'juan-david-gil', name: 'Juan David Gil', role: 'Bodega y despacho', initials: 'JG', sales: 97, revenue: 6120000, target: 68, rating: 4.6, status: 'En turno' },
  { id: 'sofia-vargas', name: 'Sofía Vargas', role: 'Asesora de ventas', initials: 'SV', sales: 121, revenue: 8310000, target: 73, rating: 4.7, status: 'Fuera de turno' },
] as const;

export type MockWorker = ReturnType<typeof getMockWorkersForMonth>[number];

export function getMockWorkersForMonth(monthId: string) {
  const month = MOCK_WORKER_MONTHS.find(item => item.id === monthId)
    ?? MOCK_WORKER_MONTHS[MOCK_WORKER_MONTHS.length - 1];
  return BASE_WORKERS.map(worker => ({
    ...worker,
    sales: Math.round(worker.sales * month.salesFactor),
    revenue: Math.round(worker.revenue * month.salesFactor),
    target: Math.max(0, Math.min(100, Math.round(worker.target * month.targetFactor))),
    rating: worker.rating,
  }));
}

export const MOCK_WORKER_ACTIVITY = [
  { time: '09:18', description: 'Venta de bebidas y pasabocas', amount: 186000 },
  { time: '11:42', description: 'Venta con cliente frecuente', amount: 324000 },
  { time: '14:06', description: 'Atención y cierre de venta', amount: 278000 },
];
