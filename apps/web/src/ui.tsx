import { useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { IconContext, CaretDown as ChevronDown } from '@phosphor-icons/react';
import { api, ApiError, type Bootstrap } from './api.ts';

export const name = (data: Bootstrap, id: string) => data.places.find(place => place.id === id)?.name ?? id;
const date = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const local = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
export const formatDate = (value: string) => date.format(new Date(value));
export const localInput = (hours = 0) => local.format(Date.now() + hours * 3600000).replace(' ', 'T');
export const instant = (value: string) => new Date(value + ':00+05:30').toISOString();
export const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const localDateTime = new Intl.DateTimeFormat('sv-SE', { year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit' });
const localDisplay = new Intl.DateTimeFormat(undefined, { day:'numeric',month:'short',hour:'numeric',minute:'2-digit',timeZoneName:'short' });
export const browserInput = (value: Date) => localDateTime.format(value).replace(' ', 'T');
export const browserInstant = (value: string) => new Date(value).toISOString();
export const browserDate = (value: string) => localDisplay.format(new Date(value));

export function Failure({ value }: { value?: string }) {
  return value ? <p className="notice error" role="alert">{value}</p> : null;
}
export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return <div className="empty"><span className="tile-icon"><IconContext.Provider value={{weight:"duotone",size:28,"aria-hidden":true}}>{icon}</IconContext.Provider></span><h3>{title}</h3><p>{children}</p></div>;
}
export function PageTitle({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <div className="page-title"><div><h1>{title}</h1><p>{description}</p></div>{action}</div>;
}
export function useCommand(onMembershipRequired?:()=>void) {
  const client = useQueryClient();
  const key = useRef({ signature: '', value: '' });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  async function run<T>(action: string, data: unknown): Promise<T | undefined> {
    const signature = JSON.stringify([action, data]);
    if (key.current.signature !== signature) key.current = { signature, value: crypto.randomUUID() };
    setBusy(true);
    setFailure('');
    try {
      const result = await api<T>('commands/' + action, data, key.current.value);
      key.current = { signature: '', value: '' };
      await client.invalidateQueries();
      return result;
    } catch (error) {
      if(error instanceof ApiError&&error.status===402){void client.invalidateQueries({queryKey:['bootstrap']});if(onMembershipRequired){onMembershipRequired();return;}}
      setFailure((error as Error).message);
    }
    finally { setBusy(false); }
  }
  return { run, busy, failure };
}
export function PlaceField({ label, value, change, data, destination }: {
  label: string; value: string; change: (value: string) => void; data: Bootstrap; destination?: boolean;
}) {
  return <label className="place-field"><span className={destination ? 'field-dot square' : 'field-dot'}/>
    <span className="place-detail"><span>{label}</span><select aria-label={label} value={value} required onChange={event => change(event.target.value)}>
      <option value="">Choose a stop</option>{data.places.map(place => <option key={place.id} value={place.id}>{place.name}</option>)}
    </select></span><ChevronDown size={16} aria-hidden="true"/></label>;
}
