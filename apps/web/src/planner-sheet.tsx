import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';

const levels = ['peek', 'half', 'full'] as const;

export function revealJourneyMap() {
  const map=document.querySelector('.journey-grid .map-panel');
  map?.parentElement?.dispatchEvent(new Event('journey-sheet-peek'));
  map?.scrollIntoView({block:'nearest'});
}

export function PlannerSheet({ children }: { children: ReactNode }) {
  const [level, setLevel] = useState(1);
  const sheet = useRef<HTMLElement>(null);
  const gesture = useRef<{ id:number; start:number; offset:number; maximum:number; next:number } | null>(null);
  const frame = useRef(0);
  const dragged = useRef(false);
  function clearDrag() {
    cancelAnimationFrame(frame.current);
    frame.current=0;
    gesture.current=null;
    sheet.current?.removeAttribute('data-dragging');
    sheet.current?.style.removeProperty('transform');
  }
  useLayoutEffect(()=>{
    clearDrag();
    sheet.current?.parentElement?.dispatchEvent(new Event('journey-sheet-settled'));
    return ()=>cancelAnimationFrame(frame.current);
  },[level]);
  useEffect(()=>{
    const workspace=sheet.current?.parentElement;
    const reveal=()=>setLevel(0);
    workspace?.addEventListener('journey-sheet-peek',reveal);
    return()=>workspace?.removeEventListener('journey-sheet-peek',reveal);
  },[]);

  function begin(event:PointerEvent<HTMLButtonElement>) {
    if(event.button!==0||!sheet.current)return;
    const element=sheet.current,workspace=element.parentElement;
    if(!workspace||!matchMedia('(max-width: 960px)').matches)return;
    event.preventDefault();
    event.currentTarget.focus({preventScroll:true});
    const offset=element.getBoundingClientRect().top-(workspace.getBoundingClientRect().bottom-element.offsetHeight);
    gesture.current={id:event.pointerId,start:event.clientY,offset,maximum:workspace.clientHeight*.60,next:offset};
    dragged.current=false;
    element.dataset.dragging='true';
    // Preserve the currently displayed position if another snap is still in progress.
    element.style.transform=`translate3d(0,${offset}px,0)`;
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event:PointerEvent<HTMLButtonElement>) {
    const current=gesture.current;
    if(!current||current.id!==event.pointerId)return;
    const distance=event.clientY-current.start;
    if(Math.abs(distance)>8)dragged.current=true;
    current.next=Math.min(current.maximum,Math.max(0,current.offset+distance));
    if(!frame.current)frame.current=requestAnimationFrame(()=>{
      frame.current=0;
      if(gesture.current&&sheet.current)sheet.current.style.transform=`translate3d(0,${gesture.current.next}px,0)`;
    });
  }
  function end(event:PointerEvent<HTMLButtonElement>) {
    const current=gesture.current;
    if(!current||current.id!==event.pointerId)return;
    const distance=event.clientY-current.start;
    dragged.current=dragged.current||Math.abs(distance)>30;
    gesture.current=null;
    cancelAnimationFrame(frame.current);frame.current=0;
    const next=Math.max(0,Math.min(levels.length-1,level+(Math.abs(distance)>30?(distance<0?1:-1):0)));
    if(next===level)clearDrag();
    else setLevel(next);
  }
  return <section ref={sheet} className="planner-sheet" data-level={levels[level]}>
    <button type="button" className="sheet-handle" aria-label={`Resize journey panel, ${levels[level]}`} title="Drag or tap to resize"
      onPointerDown={begin} onPointerMove={move} onPointerUp={end}
      onPointerCancel={clearDrag} onLostPointerCapture={()=>{if(gesture.current)clearDrag();}}
      onClick={()=>{if(!dragged.current)setLevel(value=>(value+1)%levels.length);dragged.current=false;}}
      onKeyDown={event=>{if(event.key==='ArrowUp'||event.key==='ArrowDown'){event.preventDefault();setLevel(value=>Math.max(0,Math.min(2,value+(event.key==='ArrowUp'?1:-1))));}}}>
      <span aria-hidden="true"/>
    </button>
    <div className="planner-sheet-content">{children}</div>
  </section>;
}
