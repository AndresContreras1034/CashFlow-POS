import { useState } from 'react';
import { ActionStatus } from '../../components/ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import {
  saveDeliveryDayRule, saveDeliveryRoute, scheduleDeliveriesByRoute, setDeliveryRouteStops, setDeliveryRouteWorker,
  type DeliveryRoute,
} from '../../services/deliveries.service';
import type { FieldWorker } from '../../services/fieldTeam.service';
import type { RouteStore } from '../../utils/routes';
import { WEEKDAYS, weekdayLabel } from '../../utils/deliveries';
import { splitStops } from '../../utils/deliverySplit';

interface Props {
  routes: DeliveryRoute[];
  workers: FieldWorker[];
  stores: RouteStore[];
  onSaved: () => Promise<void>;
}

/** «Las entregas son los jueves y las hace Andrés»: crea las rutas, reparte sus tiendas y fija los días, en un paso. */
export function DeliverySetup({ routes, workers, stores, onSaved }: Props) {
  const [picked, setPicked] = useState<number[]>([4]);
  const [chosen, setChosen] = useState('');
  const [everything, setEverything] = useState(true);
  const act = useAction({ errorPrefix: 'No se pudo guardar' });
  const active = workers.filter(worker => worker.is_active);
  const worker = active.find(item => item.id === chosen) ?? active[0];
  const own = worker ? stores.filter(store => store.workerId === worker.id).map(store => Number(store.id)) : [];
  const names = picked.map(value => weekdayLabel(value).toLowerCase());
  const day = names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}` : names[0];
  const single = picked.length === 1;
  const toggle = (value: number) => setPicked(current => {
    if (!current.includes(value)) return [...current, value].sort((a, b) => a - b);
    return current.length > 1 ? current.filter(item => item !== value) : current;
  });

  const save = () => act.run(async () => {
    if (!worker) return 'Crea primero un trabajador';
    const mine = routes.filter(item => item.driver_worker_id === worker.id);
    const chosenRoutes = picked.map(value => mine.find(item => item.weekday === value && item.is_active));
    // Se respeta el orden y el día que ya tuviera cada tienda.
    const plan = splitStops(own, chosenRoutes.map(route => route?.stops.map(stop => stop.customer_id) ?? []));
    // En los días que ya no se usan, sus tiendas salen de la ruta para que no se programen ahí.
    for (const other of mine.filter(item => item.is_active && !picked.includes(item.weekday))) {
      const rest = other.stops.map(stop => stop.customer_id).filter(store => !own.includes(store));
      if (rest.length < other.stops.length) await setDeliveryRouteStops(other.id, rest);
    }
    for (const [index, value] of picked.entries()) {
      const route = chosenRoutes[index];
      const id = route?.id ?? await saveDeliveryRoute({
        id: null, weekday: value, name: `${weekdayLabel(value)} · ${worker.name}`, driver_id: null, is_active: true,
      });
      await setDeliveryRouteWorker(id, worker.id);
      if (plan[index].length !== (route?.stops.length ?? 0)) await setDeliveryRouteStops(id, plan[index]);
    }
    // Con un solo día se puede mandar todo a ese día; con varios, cada tienda va en el suyo.
    if (!single || everything) {
      for (const sold of WEEKDAYS) await saveDeliveryDayRule(sold.value, single ? picked[0] : null);
    }
    const scheduled = await scheduleDeliveriesByRoute();
    await onSaved();
    const split = picked.map((value, index) => `${weekdayLabel(value).toLowerCase()} ${plan[index].length}`).join(', ');
    return `Listo: ${worker.name} entrega los ${day}. Tiendas por día: ${split}.`
      + (scheduled > 0 ? ` ${scheduled} venta(s) quedaron programadas.` : '');
  });

  return (
    <section className="delivery-setup" aria-label="Día de entrega">
      <h2>¿Qué días se entrega?</h2>
      <p className="deliveries-hint">Si en un día no alcanza el tiempo, marca dos o más y las tiendas se reparten.</p>
      <div className="delivery-setup__days" role="group" aria-label="Días de entrega">
        {WEEKDAYS.map(item => (
          <button type="button" key={item.value} aria-pressed={picked.includes(item.value)} onClick={() => toggle(item.value)}>
            {item.label}
          </button>
        ))}
      </div>
      <div className="delivery-setup__row">
        <label>Quién entrega
          <select className="form-input" value={worker?.id ?? ''} onChange={event => setChosen(event.target.value)}>
            {active.length === 0 && <option value="">Aún no hay trabajadores</option>}
            {active.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <button type="button" className="btn btn-primary" disabled={!worker || act.pending} onClick={() => void save()}>
          {act.pending ? 'Guardando…' : `Entregar los ${day}`}
        </button>
      </div>
      {single && (
        <label className="delivery-setup__check">
          <input type="checkbox" checked={everything} onChange={event => setEverything(event.target.checked)} />
          Todo lo que se venda, cualquier día, se entrega el {day}
        </label>
      )}
      <p className="deliveries-hint">
        {worker ? `Se agregan las ${own.length} tienda(s) de ${worker.name}. Si le asignas tiendas nuevas, guarda otra vez. Lo que no alcance a entregar le sigue saliendo como atrasado. ` : ''}
        Quien entrega también puede vender: en su celular usa «Agregar a esta factura».
      </p>
      <ActionStatus state={act.state} message={act.message} banner pendingText="Guardando…" />
    </section>
  );
}
