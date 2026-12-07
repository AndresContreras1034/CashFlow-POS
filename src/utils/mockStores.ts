import type { WorkerProfile } from '../types/workforce';

export interface MockStore {
  id: string;
  name: string;
  address: string;
  municipality: string;
  coordinates: [number, number];
  osmUrl?: string;
  approximate?: boolean;
}

export type StoreAssignments = Record<string, string | null>;

export const MOCK_STORES: MockStore[] = [
  {
    id: 'jumbo-la-mesa',
    name: 'Jumbo La Mesa',
    address: 'Calle 5 · Parque Comercial Tequendama',
    municipality: 'La Mesa',
    coordinates: [4.6341411, -74.4502568],
    osmUrl: 'https://www.openstreetmap.org/node/13720380522',
  },
  {
    id: 'ara-el-colegio',
    name: 'Ara',
    address: 'Calle 7',
    municipality: 'El Colegio',
    coordinates: [4.5825456, -74.4454582],
    osmUrl: 'https://www.openstreetmap.org/node/8725296717',
  },
  {
    id: 'supermercado-ara-el-colegio',
    name: 'Supermercado Ara',
    address: 'Calle 10',
    municipality: 'El Colegio',
    coordinates: [4.5843062, -74.4454043],
    osmUrl: 'https://www.openstreetmap.org/way/835129435',
  },
  {
    id: 'supermercado-anapoima',
    name: 'Supermercado Anapoima',
    address: 'Calle 3',
    municipality: 'Anapoima',
    coordinates: [4.5491912, -74.5353963],
    osmUrl: 'https://www.openstreetmap.org/way/678938568',
  },
  {
    id: 'ara-anapoima-carrera-3',
    name: 'Ara',
    address: 'Carrera 3',
    municipality: 'Anapoima',
    coordinates: [4.5505441, -74.5345831],
    osmUrl: 'https://www.openstreetmap.org/way/867327155',
  },
  {
    id: 'd1-anapoima',
    name: 'D1',
    address: 'Calle 8',
    municipality: 'Anapoima',
    coordinates: [4.5531472, -74.5344034],
    osmUrl: 'https://www.openstreetmap.org/way/935906282',
  },
  {
    id: 'ara-anapoima-calle-12',
    name: 'Ara',
    address: 'Calle 12',
    municipality: 'Anapoima',
    coordinates: [4.5567302, -74.5297024],
    osmUrl: 'https://www.openstreetmap.org/way/930312100',
  },
  {
    id: 'tienda-la-mesa-01',
    name: 'Tienda La Esquina',
    address: 'Calle 4',
    municipality: 'La Mesa',
    coordinates: [4.6351, -74.4514],
    approximate: true,
  },
  {
    id: 'minimercado-la-mesa-02',
    name: 'Minimercado El Parque',
    address: 'Carrera 3',
    municipality: 'La Mesa',
    coordinates: [4.6333, -74.4489],
    approximate: true,
  },
  {
    id: 'abarrotes-la-mesa-03',
    name: 'Abarrotes La 5',
    address: 'Calle 5',
    municipality: 'La Mesa',
    coordinates: [4.6324, -74.4522],
    approximate: true,
  },
  {
    id: 'tienda-la-mesa-04',
    name: 'Tienda San Miguel',
    address: 'Carrera 4',
    municipality: 'La Mesa',
    coordinates: [4.636, -74.4497],
    approximate: true,
  },
  {
    id: 'tienda-el-colegio-01',
    name: 'Tienda Mi Barrio',
    address: 'Carrera 7',
    municipality: 'El Colegio',
    coordinates: [4.5813, -74.4441],
    approximate: true,
  },
  {
    id: 'minimercado-el-colegio-02',
    name: 'Minimercado El Centro',
    address: 'Calle 8',
    municipality: 'El Colegio',
    coordinates: [4.5831, -74.4432],
    approximate: true,
  },
  {
    id: 'abarrotes-el-colegio-03',
    name: 'Abarrotes El Mirador',
    address: 'Carrera 6',
    municipality: 'El Colegio',
    coordinates: [4.585, -74.4449],
    approximate: true,
  },
  {
    id: 'tienda-anapoima-01',
    name: 'Tienda La Primavera',
    address: 'Calle 4',
    municipality: 'Anapoima',
    coordinates: [4.5479, -74.5363],
    approximate: true,
  },
  {
    id: 'tienda-tena-01',
    name: 'Tienda La Planada',
    address: 'Calle 3',
    municipality: 'Tena',
    coordinates: [4.6558, -74.3936],
    approximate: true,
  },
  {
    id: 'minimercado-tena-02',
    name: 'Minimercado El Descanso',
    address: 'Carrera 2',
    municipality: 'Tena',
    coordinates: [4.657, -74.392],
    approximate: true,
  },
  {
    id: 'abarrotes-tena-03',
    name: 'Abarrotes La Pradera',
    address: 'Calle 5',
    municipality: 'Tena',
    coordinates: [4.6549, -74.3918],
    approximate: true,
  },
  {
    id: 'tienda-tena-04',
    name: 'Tienda El Mirador',
    address: 'Carrera 4',
    municipality: 'Tena',
    coordinates: [4.6565, -74.3944],
    approximate: true,
  },
  {
    id: 'mercado-tena-05',
    name: 'Mercado La Cumbre',
    address: 'Calle 6',
    municipality: 'Tena',
    coordinates: [4.6551, -74.3947],
    approximate: true,
  },
  {
    id: 'minimercado-apulo-01',
    name: 'Minimercado El Puente',
    address: 'Calle 2',
    municipality: 'Apulo',
    coordinates: [4.5202, -74.5928],
    approximate: true,
  },
  {
    id: 'tienda-apulo-02',
    name: 'Tienda La Rivera',
    address: 'Carrera 3',
    municipality: 'Apulo',
    coordinates: [4.5216, -74.5913],
    approximate: true,
  },
  {
    id: 'abarrotes-apulo-03',
    name: 'Abarrotes El Centro',
    address: 'Calle 4',
    municipality: 'Apulo',
    coordinates: [4.522, -74.594],
    approximate: true,
  },
  {
    id: 'mercado-apulo-04',
    name: 'Mercado San Pedro',
    address: 'Carrera 5',
    municipality: 'Apulo',
    coordinates: [4.5193, -74.5946],
    approximate: true,
  },
  {
    id: 'tienda-apulo-05',
    name: 'Tienda El Progreso',
    address: 'Calle 6',
    municipality: 'Apulo',
    coordinates: [4.5228, -74.5921],
    approximate: true,
  },
  {
    id: 'tienda-viota-01',
    name: 'Tienda La Esperanza',
    address: 'Calle 3',
    municipality: 'Viotá',
    coordinates: [4.4385, -74.5244],
    approximate: true,
  },
  {
    id: 'minimercado-viota-02',
    name: 'Minimercado La 6',
    address: 'Carrera 4',
    municipality: 'Viotá',
    coordinates: [4.4369, -74.5227],
    approximate: true,
  },
  {
    id: 'abarrotes-viota-03',
    name: 'Abarrotes El Café',
    address: 'Calle 5',
    municipality: 'Viotá',
    coordinates: [4.439, -74.5215],
    approximate: true,
  },
  {
    id: 'mercado-viota-04',
    name: 'Mercado La Plaza',
    address: 'Carrera 2',
    municipality: 'Viotá',
    coordinates: [4.4371, -74.5251],
    approximate: true,
  },
  {
    id: 'tienda-viota-05',
    name: 'Tienda El Recuerdo',
    address: 'Calle 7',
    municipality: 'Viotá',
    coordinates: [4.4392, -74.5243],
    approximate: true,
  },
];

export const DEFAULT_STORE_ASSIGNMENTS: StoreAssignments = {
  'jumbo-la-mesa': 'w1',
  'ara-el-colegio': 'w1',
  'supermercado-ara-el-colegio': 'w1',
  'supermercado-anapoima': 'w2',
  'ara-anapoima-carrera-3': 'w2',
  'd1-anapoima': 'w2',
  'ara-anapoima-calle-12': 'w2',
  'tienda-la-mesa-01': 'w1',
  'minimercado-la-mesa-02': 'w1',
  'abarrotes-la-mesa-03': 'w1',
  'tienda-la-mesa-04': 'w1',
  'tienda-el-colegio-01': 'w1',
  'minimercado-el-colegio-02': 'w1',
  'abarrotes-el-colegio-03': 'w1',
  'tienda-tena-01': 'w1',
  'minimercado-tena-02': 'w1',
  'abarrotes-tena-03': 'w1',
  'tienda-tena-04': 'w1',
  'mercado-tena-05': 'w1',
  'tienda-anapoima-01': 'w2',
  'minimercado-apulo-01': 'w2',
  'tienda-apulo-02': 'w2',
  'abarrotes-apulo-03': 'w2',
  'mercado-apulo-04': 'w2',
  'tienda-apulo-05': 'w2',
  'tienda-viota-01': 'w2',
  'minimercado-viota-02': 'w2',
  'abarrotes-viota-03': 'w2',
  'mercado-viota-04': 'w2',
  'tienda-viota-05': 'w2',
};

const WORKER_COLORS: Record<string, string> = {
  w1: '#2563eb',
  w2: '#db2777',
};
const EXTRA_WORKER_COLORS = ['#7c3aed', '#0891b2', '#ea580c', '#65a30d'];

export function getWorkerRouteColor(worker: WorkerProfile, index: number): string {
  return WORKER_COLORS[worker.id] ?? EXTRA_WORKER_COLORS[index % EXTRA_WORKER_COLORS.length];
}

export function getAssignedStores(
  stores: MockStore[],
  assignments: StoreAssignments,
  workerId: string,
): MockStore[] {
  return stores
    .filter(store => assignments[store.id] === workerId)
    .sort((a, b) => b.coordinates[0] - a.coordinates[0] || a.coordinates[1] - b.coordinates[1]);
}
