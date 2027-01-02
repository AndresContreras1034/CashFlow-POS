import React, { useState } from 'react';
import { useAction } from '../../hooks/useAction';
import { ActionSpinner, ActionStatus } from '../ui/ActionButton';
import { createCustomer, updateCustomer } from '../../services/customers.service';
import {
  DOCUMENT_TYPES,
  type Customer,
  type DocumentType,
} from '../../types/customers';
import {
  OTRO,
  SIN_ELEGIR,
  agregarExtra,
  cargarExtras,
  componerDireccion,
  estadoInicial,
  listaMunicipios,
  recordarMunicipio,
  resolverDireccion,
  MUNICIPIOS_BASE,
} from '../../utils/municipios';
import { actorField } from '../../utils/preferences';
import { LocationPicker, type LatLng } from './LocationPicker';
import './CustomerForm.css';

interface CustomerFormProps {
  initial: Customer | null;
  presetName?: string;
  onSaved: (customer: Customer) => void;
  onCancel: () => void;
}

interface Values {
  name: string;
  documentType: DocumentType | '';
  documentNumber: string;
  phone: string;
  email: string;
  address: string;
  /** Un municipio de la lista, `OTRO` o `SIN_ELEGIR`. */
  municipality: string;
  /** Texto escrito cuando se elige «Otro…». */
  otherMunicipality: string;
  notes: string;
}

type Errors = Partial<Record<keyof Values, string>>;

const blankToNull = (text: string): string | null => {
  const trimmed = text.trim();
  return trimmed === '' ? null : trimmed;
};

const validate = (values: Values): Errors => {
  const errors: Errors = {};
  const name = values.name.trim();
  if (!name) errors.name = 'El nombre es obligatorio';
  else if (name.length > 150) errors.name = 'Máximo 150 caracteres';

  const hasNumber = values.documentNumber.trim() !== '';
  if (values.documentType && !hasNumber) {
    errors.documentNumber = 'Indica el número o quita el tipo';
  }
  if (!values.documentType && hasNumber) {
    errors.documentType = 'Elige el tipo de documento';
  }
  if (values.documentNumber.trim().length > 30) {
    errors.documentNumber = 'Máximo 30 caracteres';
  }

  const email = values.email.trim();
  if (
    email.length > 150 ||
    (email &&
      (!email.includes('@') ||
        /\s/.test(email) ||
        email.startsWith('@') ||
        email.endsWith('@')))
  ) {
    errors.email = email.length > 150 ? 'Máximo 150 caracteres' : 'El email no es válido';
  }
  if (values.phone.trim().length > 50) errors.phone = 'Máximo 50 caracteres';
  if (values.address.trim().length > 2000) errors.address = 'Máximo 2000 caracteres';
  if (values.notes.trim().length > 2000) errors.notes = 'Máximo 2000 caracteres';
  return errors;
};

export const CustomerForm: React.FC<CustomerFormProps> = ({
  initial,
  presetName,
  onSaved,
  onCancel,
}) => {
  const editing = initial !== null;
  const [extras] = useState<string[]>(() => cargarExtras());
  const [addToList, setAddToList] = useState(false);
  const [values, setValues] = useState<Values>(() => {
    const start = estadoInicial(initial?.address ?? null, initial === null, extras);
    return {
      name: initial?.name ?? presetName ?? '',
      documentType: initial?.document_type ?? '',
      documentNumber: initial?.document_number ?? '',
      phone: initial?.phone ?? '',
      email: initial?.email ?? '',
      address: start.calle,
      municipality: start.seleccion,
      otherMunicipality: start.otro,
      notes: initial?.notes ?? '',
    };
  });
  const [errors, setErrors] = useState<Errors>({});
  const act = useAction({ soundOnUnmount: true, errorPrefix: 'No se pudo guardar el cliente' });
  const submitting = act.pending;

  const set = <K extends keyof Values>(key: K, value: Values[K]) => {
    setValues(current => ({ ...current, [key]: value }));
    setErrors(current => (current[key] ? { ...current, [key]: undefined } : current));
  };

  const [point, setPoint] = useState<LatLng | null>(
    initial?.latitude != null && initial?.longitude != null ? { lat: initial.latitude, lng: initial.longitude } : null,
  );
  const [focus, setFocus] = useState<LatLng | null>(null);
  const [locating, setLocating] = useState(false);
  const [locateNote, setLocateNote] = useState<string | null>(null);

  const toState = (v: Values) => ({ calle: v.address, seleccion: v.municipality, otro: v.otherMunicipality });

  /** Busca la dirección en OpenStreetMap (Nominatim). Solo se envía la dirección escrita, al pulsar el botón. */
  const locateByAddress = async () => {
    const query = componerDireccion(values.address, resolverDireccion(toState(values), extras).municipio);
    if (!values.address.trim()) {
      setLocateNote('Escribe primero la dirección.');
      return;
    }
    setLocating(true);
    setLocateNote(null);
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=co&q=${encodeURIComponent(query)}`;
      const response = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const rows = (await response.json()) as Array<{ lat: string; lon: string; display_name: string }>;
      if (rows.length === 0) {
        setLocateNote('No se encontró esa dirección. Revisa el municipio elegido y la dirección, o marca el punto en el mapa.');
        return;
      }
      const found = { lat: Number(rows[0].lat), lng: Number(rows[0].lon) };
      setFocus(found);
      setPoint(found);
      setLocateNote(`Encontrado: ${rows[0].display_name}. Si no es el lugar, haz clic en el mapa para corregirlo.`);
    } catch {
      setLocateNote('No se pudo consultar el mapa (¿sin internet?). Marca el punto en el mapa con un clic.');
    } finally {
      setLocating(false);
    }
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    // Dentro de «Nuevo fiado» este formulario va anidado: sin esto enviaba también el de fuera.
    event.stopPropagation();
    if (submitting) return;

    const found = validate(values);
    const resolved = resolverDireccion(toState(values), extras);
    if (resolved.error) found.address = resolved.error;
    else if ((resolved.direccion ?? '').length > 2000) found.address = 'Máximo 2000 caracteres';
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    const fields = {
      name: values.name.trim(),
      document_type: values.documentType === '' ? null : values.documentType,
      document_number: blankToNull(values.documentNumber),
      phone: blankToNull(values.phone),
      email: blankToNull(values.email),
      address: resolved.direccion,
      latitude: point ? point.lat : null,
      longitude: point ? point.lng : null,
      notes: blankToNull(values.notes),
    };

    void act.run(async () => {
      const saved = editing
        ? await updateCustomer(initial.id, { ...fields, ...actorField('updated_by') })
        : await createCustomer({ ...fields, ...actorField('created_by') });
      if (resolved.municipio) {
        let nombre = resolved.municipio;
        if (resolved.esNuevo && addToList) nombre = agregarExtra(nombre);
        if (!editing) recordarMunicipio(nombre);
      }
      onSaved(saved);
      return editing ? `Cliente «${fields.name}» actualizado` : `Cliente «${fields.name}» registrado`;
    });
  };

  const invalid = (key: keyof Values) => (errors[key] ? true : undefined);

  return (
    <form className="customer-form" onSubmit={handleSubmit} noValidate>
      <ActionStatus state={act.state} message={act.message} banner pendingText="Guardando…" />

      <div className="customer-form-grid">
        <div className="customer-field customer-wide">
          <label htmlFor="customer-name">Nombre *</label>
          <input
            id="customer-name"
            className="customers-input"
            type="text"
            maxLength={151}
            autoFocus
            value={values.name}
            aria-invalid={invalid('name')}
            onChange={event => set('name', event.target.value)}
          />
          {errors.name && <span className="customer-field-error">{errors.name}</span>}
        </div>

        <div className="customer-field">
          <label htmlFor="customer-doc-type">Tipo de documento</label>
          <select
            id="customer-doc-type"
            className="customers-input"
            value={values.documentType}
            aria-invalid={invalid('documentType')}
            onChange={event => set('documentType', event.target.value as DocumentType | '')}
          >
            <option value="">Sin documento</option>
            {DOCUMENT_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
          </select>
          {errors.documentType && (
            <span className="customer-field-error">{errors.documentType}</span>
          )}
        </div>

        <div className="customer-field">
          <label htmlFor="customer-doc-number">Número de documento</label>
          <input
            id="customer-doc-number"
            className="customers-input"
            type="text"
            maxLength={31}
            value={values.documentNumber}
            aria-invalid={invalid('documentNumber')}
            onChange={event => set('documentNumber', event.target.value)}
          />
          {errors.documentNumber && (
            <span className="customer-field-error">{errors.documentNumber}</span>
          )}
        </div>

        <div className="customer-field">
          <label htmlFor="customer-phone">Teléfono</label>
          <input
            id="customer-phone"
            className="customers-input"
            type="tel"
            maxLength={51}
            value={values.phone}
            aria-invalid={invalid('phone')}
            onChange={event => set('phone', event.target.value)}
          />
          {errors.phone && <span className="customer-field-error">{errors.phone}</span>}
        </div>

        <div className="customer-field">
          <label htmlFor="customer-email">Email</label>
          <input
            id="customer-email"
            className="customers-input"
            type="email"
            maxLength={151}
            value={values.email}
            aria-invalid={invalid('email')}
            onChange={event => set('email', event.target.value)}
          />
          {errors.email && <span className="customer-field-error">{errors.email}</span>}
        </div>

        <div className="customer-field">
          <label htmlFor="customer-municipality">Municipio</label>
          <select
            id="customer-municipality"
            className="customers-input"
            value={values.municipality}
            onChange={event => set('municipality', event.target.value)}
          >
            <option value={SIN_ELEGIR}>Sin municipio</option>
            <optgroup label="Tu ruta">
              {MUNICIPIOS_BASE.filter(m => !m.sugerido).map(m => <option key={m.nombre} value={m.nombre}>{m.nombre}</option>)}
            </optgroup>
            <optgroup label="Sugeridos (misma ruta)">
              {MUNICIPIOS_BASE.filter(m => m.sugerido).map(m => <option key={m.nombre} value={m.nombre}>{m.nombre}</option>)}
            </optgroup>
            {extras.length > 0 && (
              <optgroup label="Añadidos por ti">
                {listaMunicipios(extras).slice(MUNICIPIOS_BASE.length).map(name => <option key={name} value={name}>{name}</option>)}
              </optgroup>
            )}
            <option value={OTRO}>Otro…</option>
          </select>
          {values.municipality === OTRO && (
            <>
              <input
                id="customer-municipality-other"
                className="customers-input"
                type="text"
                maxLength={100}
                aria-label="Nombre del municipio"
                placeholder="Escribe el municipio"
                value={values.otherMunicipality}
                onChange={event => set('otherMunicipality', event.target.value)}
              />
              <label className="customer-check">
                <input
                  type="checkbox"
                  checked={addToList}
                  onChange={event => setAddToList(event.target.checked)}
                />{' '}
                Añadirlo a mi lista de municipios
              </label>
            </>
          )}
        </div>

        <div className="customer-field customer-wide">
          <label htmlFor="customer-address">Dirección (calle y número)</label>
          <input
            id="customer-address"
            className="customers-input"
            type="text"
            maxLength={2001}
            value={values.address}
            aria-invalid={invalid('address')}
            onChange={event => set('address', event.target.value)}
          />
          {errors.address && <span className="customer-field-error">{errors.address}</span>}
        </div>

        <div className="customer-field customer-wide">
          <label>Ubicación en el mapa</label>
          <LocationPicker
            value={point}
            focus={focus}
            onChange={next => {
              setPoint(next);
              setLocateNote(null);
            }}
          />
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 }}>
            <button type="button" className="customers-btn" disabled={locating} onClick={() => void locateByAddress()}>
              {locating ? 'Buscando…' : 'Buscar la dirección en el mapa'}
            </button>
            {point && (
              <button type="button" className="customers-btn" onClick={() => setPoint(null)}>Quitar ubicación</button>
            )}
          </div>
          {locateNote && <span role="status">{locateNote}</span>}
          {!point && (
            <span role="alert" className="customer-field-error">
              Este cliente no tiene ubicación: márcala en el mapa o, si no sabes dónde queda, escribe una nota con cómo llegar.
              {values.notes.trim() === '' && ' (Campo «Notas» más abajo.)'}
            </span>
          )}
          <small>Haz clic en el mapa para marcar el punto. Se envía al celular del vendedor para que sepa a dónde ir.</small>
        </div>

        <div className="customer-field customer-wide">
          <label htmlFor="customer-notes">Notas</label>
          <textarea
            id="customer-notes"
            className="customers-input customers-textarea"
            rows={3}
            maxLength={2001}
            value={values.notes}
            aria-invalid={invalid('notes')}
            onChange={event => set('notes', event.target.value)}
          />
          {errors.notes && <span className="customer-field-error">{errors.notes}</span>}
        </div>
      </div>

      <div className="customer-form-actions">
        <button type="button" className="customers-btn" onClick={onCancel} disabled={submitting}>
          Cancelar
        </button>
        <button
          type="submit"
          className="customers-btn customers-btn-primary"
          disabled={submitting}
        >
          {submitting ? <><ActionSpinner /> Guardando…</> : editing ? 'Guardar cambios' : 'Registrar cliente'}
        </button>
      </div>
    </form>
  );
};
