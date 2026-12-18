import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from './api.ts';

export type RideNotification = {event_id:string;kind:string;target_id:string;created_at:string;read_at:string|null};

export const notificationText: Record<string,string> = {
  PassengerRequestOpened:'A passenger requested a seat',
  BookingConfirmed:'A booking was confirmed',
  BookingCancelled:'A booking was cancelled',
  RideCancelled:'A ride was cancelled',
  CommunityMembershipApproved:'Your community membership was approved',
  CommunityMembershipRejected:'Your community request was declined',
  ManagedSeatRequested:'A passenger requested seats',
  ManagedFareOffered:'A new seat price has been offered',
  ManagedBookingConfirmed:'A seat request was confirmed',
  ManagedBookingDeclined:'A seat request was declined',
  ManagedBookingCancelled:'A passenger cancelled a seat request',
  ManagedTripCancelled:'Your ride was cancelled',
};

export function useRideNotifications(actor:string) {
  return useQuery({queryKey:['notifications',actor],queryFn:()=>api<RideNotification[]>('me/notifications'),
    refetchInterval:5000,refetchIntervalInBackground:true});
}

async function showBrowserAlert(item:RideNotification) {
  if (!('Notification' in window) || Notification.permission!=='granted') return;
  const body=notificationText[item.kind] || 'Ride update';
  const target='/trip/'+item.target_id;
  const options={body,tag:'safar-'+item.event_id,icon:'/safar-sathi.png',data:{target}};
  try {
    if ('serviceWorker' in navigator) {
      await navigator.serviceWorker.register('/ride-notifications.js');
      const worker=await navigator.serviceWorker.ready;
      await worker.showNotification('Safar Sathi',options);
    } else {
      const notification=new Notification('Safar Sathi',options);
      notification.onclick=()=>{ window.focus(); window.location.assign(target); };
    }
  } catch { /* The in-app notification remains available if the browser blocks a system alert. */ }
}

export function BrowserAlertControl() {
  const supported='Notification' in window;
  const [permission,setPermission]=useState(supported?Notification.permission:'unsupported');
  return <div className="row-actions">
    {permission==='default' && <button type="button" className="secondary" onClick={async()=>{
      try {
        const result=await Notification.requestPermission();
        setPermission(result);
        if (result==='granted' && 'serviceWorker' in navigator) await navigator.serviceWorker.register('/ride-notifications.js');
      } catch { setPermission('unsupported'); }
    }}>Enable browser alerts</button>}
    <small>{permission==='granted'?'Browser alerts enabled while Safar Sathi is open.':
      permission==='denied'?'Browser alerts are blocked. You can allow site notifications in browser settings.':
      permission==='unsupported'?'Ride updates are available in your inbox.':'Enable alerts for seat requests and price offers while the site is open.'}</small>
  </div>;
}

export function RideAlerts({ actor }: { actor:string }) {
  const client=useQueryClient();
  const notifications=useRideNotifications(actor);
  const seen=useRef<Set<string>|null>(null);
  const [alert,setAlert]=useState<RideNotification|null>(null);
  useEffect(()=>{
    if (!notifications.data) return;
    const key='safar-seen-alerts:'+actor;
    let remembered:string[]=[];
    try {
      const loaded:unknown=JSON.parse(localStorage.getItem(key) || '[]');
      if (Array.isArray(loaded)) remembered=loaded.filter((id): id is string=>typeof id==='string');
    } catch { /* Storage is optional. */ }
    const previous=seen.current;
    const known=new Set([...(previous || []),...remembered]);
    const fresh=previous || remembered.length ? notifications.data.filter(item=>
      item.kind.startsWith('Managed') && !item.read_at && !known.has(item.event_id)):[];
    for (const item of notifications.data) known.add(item.event_id);
    seen.current=new Set([...known].slice(-100));
    try { localStorage.setItem(key,JSON.stringify([...seen.current])); } catch { /* Storage is optional. */ }
    if (fresh.length) {
      setAlert(fresh[0]);
      void client.invalidateQueries({queryKey:['managed-trip']});
      void client.invalidateQueries({queryKey:['managed-mine']});
      for (const item of fresh) void showBrowserAlert(item);
    }
  },[notifications.data,actor,client]);
  if (!alert) return null;
  return <aside className="ride-alert" role="status">
    <span>{notificationText[alert.kind] || 'Ride update'}</span>
    <Link to={'/trip/'+alert.target_id} onClick={()=>setAlert(null)}>Open ride</Link>
    <button className="secondary" type="button" onClick={()=>setAlert(null)} aria-label="Dismiss ride notification">Dismiss</button>
  </aside>;
}
