import { useRef, useState, type ReactNode } from 'react';

const levels = ['peek', 'half', 'full'] as const;

export function PlannerSheet({ children }: { children: ReactNode }) {
  const [level, setLevel] = useState(1);
  const start = useRef<number | null>(null);
  const dragged = useRef(false);
  return <section className="planner-sheet" data-level={levels[level]}>
    <button type="button" className="sheet-handle" aria-label={`Resize journey panel, ${levels[level]}`} title="Drag or tap to resize"
      onPointerDown={event => { start.current=event.clientY; dragged.current=false; event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerUp={event => {
        if(start.current===null)return;
        const distance=event.clientY-start.current;
        start.current=null;
        if(Math.abs(distance)>30){dragged.current=true;setLevel(value=>Math.max(0,Math.min(2,value+(distance<0?1:-1))));}
      }}
      onPointerCancel={()=>{start.current=null;}}
      onClick={()=>{if(!dragged.current)setLevel(value=>(value+1)%levels.length);dragged.current=false;}}
      onKeyDown={event=>{if(event.key==='ArrowUp'||event.key==='ArrowDown'){event.preventDefault();setLevel(value=>Math.max(0,Math.min(2,value+(event.key==='ArrowUp'?1:-1))));}}}>
      <span aria-hidden="true"/>
    </button>
    <div className="planner-sheet-content">{children}</div>
  </section>;
}
