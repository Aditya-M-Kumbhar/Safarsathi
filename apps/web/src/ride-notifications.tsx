import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { BellRinging, ArrowRight } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { api } from './api.ts';

export type RideNotification = {event_id:string;kind:string;target_id:string;created_at:string;read_at:string|null};

export const notificationText: Record<string,string> = {
  ManagedRouteOpportunity:'More potential riders with the same estimated arrival minute. Review the alternative in My rides.',
  ManagedDriverReapply:'Please review the administrator comments, correct your driver application and reapply.',
  ManagedDriverStageOnePassed:'Stage 1 passed. Your driver application is awaiting final administrator review in Stage 2.',
  PassengerRequestOpened:'A passenger requested a seat',
  BookingConfirmed:'A booking was confirmed',
  BookingCancelled:'A booking was cancelled',
  RideCancelled:'A ride was cancelled',
  CommunityMembershipApproved:'Your community membership was approved',
  CommunityMembershipRejected:'Your community request was declined',
  ManagedRideChatMessage:'New message in your ride chat',
  ManagedSeatRequested:'A passenger requested seats',
  ManagedActiveSeatRequested:'A passenger wants to join your journey in progress',
  ManagedJourneyUpdated:'A new passenger is confirmed. Reopen Google Maps for your updated stops.',
  ManagedAlternativeCancelled:'Your other ride request was cancelled because a ride was confirmed',
  ManagedFareOffered:'A new seat price has been offered',
  ManagedBookingConfirmed:'A seat request was confirmed',
  ManagedBookingDeclined:'A seat request was declined',
  ManagedBookingCancelled:'A passenger cancelled a seat request',
  ManagedTripStarted:'Your driver has started the ride',
  ManagedPassengerPickedUp:'Your pickup has been verified',
  ManagedPassengerDroppedOff:'Your drop-off has been recorded',
  ManagedTripCompleted:'Your ride has ended',
  ManagedTripCancelled:'Your ride was cancelled',
  ManagedRideAlertFound:'A ride matching your saved journey is available',
  ManagedRideAlertExpired:'Your ride alert has expired. Search again to continue looking.',
};

export function notificationDestination(item:RideNotification) {
  if(item.kind==='ManagedRouteOpportunity')return '/my-rides';
  if(['ManagedDriverStageOnePassed','ManagedDriverReapply'].includes(item.kind))return '/driver';
  if(item.kind==='ManagedRideAlertFound')return '/find?alert='+item.target_id;
  if(item.kind==='ManagedRideAlertExpired')return '/find?notice=alert-expired&renew='+item.target_id;
  return '/trip/'+item.target_id+(item.kind==='ManagedRideChatMessage'?'/chat':'');
}
export function notificationAction(item:RideNotification) {
  if(item.kind==='ManagedRouteOpportunity')return 'My rides';
  if(['ManagedDriverStageOnePassed','ManagedDriverReapply'].includes(item.kind))return 'View application';
  return item.kind==='ManagedRideChatMessage'?'Open chat':item.kind==='ManagedRideAlertFound'?'View matching rides':item.kind==='ManagedRideAlertExpired'?'Search again':'Open ride';
}

export function useRideNotifications(actor:string) {
  return useQuery({queryKey:['notifications',actor],queryFn:()=>api<RideNotification[]>('me/notifications'),
    refetchInterval:5000,refetchIntervalInBackground:true});
}

const preferenceEvent='safar-browser-alert-preference';
const disabledAccounts=new Set<string>();
const backgroundAccounts=new Set<string>();
function alertsEnabled(actor:string) {
  try { const value=localStorage.getItem('safar-browser-alerts:'+actor); if (value!==null) return value!=='disabled'; }
  catch { /* Storage is optional. */ }
  return !disabledAccounts.has(actor);
}
function setAlertsEnabled(actor:string,enabled:boolean) {
  if (enabled) disabledAccounts.delete(actor); else disabledAccounts.add(actor);
  try { localStorage.setItem('safar-browser-alerts:'+actor,enabled?'enabled':'disabled'); } catch { /* Storage is optional. */ }
  window.dispatchEvent(new Event(preferenceEvent));
}
function permissionState() { return 'Notification' in window ? Notification.permission : 'unsupported'; }
async function requestBrowserAlerts(actor:string) {
  if (!('Notification' in window)) return;
  try {
    const permission=Notification.permission==='default' ? await Notification.requestPermission() : Notification.permission;
    if (permission==='granted') {
      setAlertsEnabled(actor,true);
      await syncBackgroundAlerts(actor);
    }
  } catch { /* Browser settings may prevent an alert request. */ }
  finally { window.dispatchEvent(new Event(preferenceEvent)); }
}
async function syncBackgroundAlerts(actor:string) {
  if(permissionState()!=='granted'||!alertsEnabled(actor)||!('serviceWorker' in navigator)||!('PushManager' in window))return;
  try{
    await navigator.serviceWorker.register('/ride-notifications.js');
    const worker=await navigator.serviceWorker.ready;
    const {publicKey}=await api<{publicKey:string}>('me/push/key');
    const applicationServerKey=Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')),char=>char.charCodeAt(0));
    let subscription=await worker.pushManager.getSubscription();
    if(subscription&&subscription.options.applicationServerKey&&
      (subscription.options.applicationServerKey.byteLength!==applicationServerKey.length||
      !new Uint8Array(subscription.options.applicationServerKey).every((byte,index)=>byte===applicationServerKey[index]))){
      await subscription.unsubscribe();subscription=null;
    }
    subscription??=await worker.pushManager.subscribe({userVisibleOnly:true,applicationServerKey});
    const data=subscription.toJSON();
    if(!data.endpoint||!data.keys)throw new Error('Incomplete push subscription');
    await api('me/push/subscribe',{endpoint:data.endpoint,keys:data.keys});
    if(!alertsEnabled(actor)){
      await api('me/push/unsubscribe',{endpoint:data.endpoint});await subscription.unsubscribe();return;
    }
    backgroundAccounts.add(actor);
  }catch{backgroundAccounts.delete(actor);}
  finally{window.dispatchEvent(new Event(preferenceEvent));}
}
async function disableBackgroundAlerts(actor:string){
  setAlertsEnabled(actor,false);
  backgroundAccounts.delete(actor);
  try{
    if(!('serviceWorker' in navigator))return;
    const worker=await navigator.serviceWorker.getRegistration('/ride-notifications.js');
    const subscription=await worker?.pushManager?.getSubscription();
    if(subscription){
      try{await api('me/push/unsubscribe',{endpoint:subscription.endpoint});}
      finally{await subscription.unsubscribe();}
    }
  }catch{/* Local notifications remain disabled even when the browser is offline. */}
  finally{window.dispatchEvent(new Event(preferenceEvent));}
}
async function showBrowserAlert(item:RideNotification,actor:string) {
  if (permissionState()!=='granted' || !alertsEnabled(actor)) return;
  const body=notificationText[item.kind] || 'Ride update';
  const target=notificationDestination(item);
  const options={body,tag:'safar-'+item.event_id,icon:'/ridensync.png',data:{target}};
  try {
    if ('serviceWorker' in navigator) {
      await navigator.serviceWorker.register('/ride-notifications.js');
      const worker=await navigator.serviceWorker.ready;
      const present=await worker.getNotifications({tag:options.tag});
      if (!present.length&&alertsEnabled(actor) && permissionState()==='granted') await worker.showNotification('RideNSync',options);
    } else {
      const notification=new Notification('RideNSync',options);
      notification.onclick=()=>{ window.focus(); window.location.assign(target); };
    }
  } catch { /* The in-app notification remains available if the browser blocks a system alert. */ }
}

export function BrowserAlertControl({actor}:{actor:string}) {
  const [permission,setPermission]=useState(permissionState);
  const [enabled,setEnabled]=useState(()=>alertsEnabled(actor));
  const [background,setBackground]=useState(()=>backgroundAccounts.has(actor));
  useEffect(()=>{
    const refresh=()=>{setPermission(permissionState());setEnabled(alertsEnabled(actor));setBackground(backgroundAccounts.has(actor));};
    refresh();
    window.addEventListener(preferenceEvent,refresh);
    window.addEventListener('focus',refresh);
    window.addEventListener('storage',refresh);
    return ()=>{window.removeEventListener(preferenceEvent,refresh);window.removeEventListener('focus',refresh);window.removeEventListener('storage',refresh);};
  },[actor]);
  return <div className="row-actions">
    {(permission==='default' || (permission==='granted' && !enabled)) && <button type="button" className="secondary" onClick={()=>void requestBrowserAlerts(actor)}>Enable browser alerts</button>}
    {permission==='granted' && enabled && !background && <button type="button" className="secondary" onClick={()=>void syncBackgroundAlerts(actor)}>Enable background alerts</button>}
    {permission==='granted' && enabled && <button type="button" className="secondary" onClick={()=>void disableBackgroundAlerts(actor)}>Disable browser alerts</button>}
    <small>{permission==='granted'?(enabled?(background?'Background ride alerts enabled on this device.':'Browser alerts enabled while RideNSync is open. Enable background alerts for updates while using other apps.'):'Browser alerts disabled for your account on this device.'):
      permission==='denied'?'Browser alerts are blocked. You can allow site notifications in browser settings.':
      permission==='unsupported'?'Ride updates are available in your inbox.':'Enable alerts for seat requests and ride updates, including while using other apps on supported devices.'}</small>
  </div>;
}

function RideAlertPrompt({actor,onClose}:{actor:string;onClose:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const element=dialog.current;
    if(element&&!element.open)element.showModal();
  },[]);
  return <dialog ref={dialog} className="ride-alert-dialog" aria-labelledby="ride-alert-dialog-title"
    aria-describedby="ride-alert-dialog-description" onClose={onClose}
    onClick={event=>{if(event.currentTarget===event.target)dialog.current?.close();}}>
    <div className="ride-alert-dialog-content">
      <div className="ride-alert-dialog-icon"><BellRinging size={32} weight="duotone" aria-hidden="true"/></div>
      <h2 id="ride-alert-dialog-title">Never miss a ride request</h2>
      <p id="ride-alert-dialog-description">Stay informed when someone wants to join your journey, your booking is updated, or your driver is on the way.</p>
      <div className="ride-alert-dialog-highlight">
        <strong>Even while using Google Maps</strong>
        <span>RideNSync can send important ride alerts while you use other apps on supported devices.</span>
      </div>
      <button className="primary ride-alert-dialog-cta" type="button" autoFocus onClick={()=>{
        void requestBrowserAlerts(actor);
        dialog.current?.close();
      }}>Enable notifications <ArrowRight size={18}/></button>
      <button className="ride-alert-dialog-later" type="button" onClick={()=>dialog.current?.close()}>Maybe later</button>
      <small>You can change this anytime in your profile.</small>
    </div>
  </dialog>;
}

export function RideAlerts({ actor }: { actor:string }) {
  const client=useQueryClient();
  const navigate=useNavigate();
  const location=useLocation();
  const [promptOpen,setPromptOpen]=useState(false);
  const notifications=useRideNotifications(actor);
  const seen=useRef<Set<string>|null>(null);
  useEffect(()=>{
    const sync=()=>{if(permissionState()==='granted'){if(alertsEnabled(actor))void syncBackgroundAlerts(actor);else void disableBackgroundAlerts(actor);}};
    sync();
    window.addEventListener('online',sync);
    return ()=>{window.removeEventListener('online',sync);backgroundAccounts.delete(actor);};
  },[actor]);
  useEffect(()=>{
    const params=new URLSearchParams(location.search);
    if(params.get('rideAlerts')!=='setup')return;
    if(permissionState()==='default'&&alertsEnabled(actor))setPromptOpen(true);
    params.delete('rideAlerts');
    navigate({pathname:location.pathname,search:params.toString(),hash:location.hash},{replace:true,state:location.state});
  },[actor,location.pathname,location.search,location.hash,location.state,navigate]);
  useEffect(()=>()=>{toast.dismiss();},[actor]);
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
    const fresh=notifications.data.filter(item=>item.kind.startsWith('Managed') && !item.read_at && !known.has(item.event_id)&&
      (!!previous||!!remembered.length||item.kind==='ManagedRouteOpportunity'||['ManagedDriverStageOnePassed','ManagedDriverReapply'].includes(item.kind)||item.kind.startsWith('ManagedRideAlert')));
    for (const item of notifications.data) known.add(item.event_id);
    seen.current=new Set([...known].slice(-100));
    try { localStorage.setItem(key,JSON.stringify([...seen.current])); } catch { /* Storage is optional. */ }
    if (fresh.length) {
      void client.invalidateQueries({queryKey:['managed-trip']});
      void client.invalidateQueries({queryKey:['managed-mine']});
      void client.invalidateQueries({queryKey:['ride-alerts']});
      for (const item of fresh) {
        toast(notificationText[item.kind] || 'Ride update',{id:item.event_id,duration:10000,
          action:{label:notificationAction(item),onClick:()=>navigate(notificationDestination(item))}});
        void showBrowserAlert(item,actor);
      }
    }
  },[notifications.data,actor,client,navigate]);
  return promptOpen?<RideAlertPrompt actor={actor} onClose={()=>setPromptOpen(false)}/>:null;
}
