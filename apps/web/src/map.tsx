import { useEffect, useMemo,useRef, useState } from 'react';
import { LocateFixed, MapPin, Minus, Plus } from 'lucide-react';
import type { Place } from '../../../packages/contracts/index.ts';
import type { Point } from '../../../packages/contracts/road.ts';
import { wrapLongitude } from '../../../packages/geo/geometry.ts';
import { countryMap } from '../../../packages/geo/countries.ts';
import type { Map as MapInstance, GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

const puneCentre: Point = [73.8567, 18.5204];
const defaultZoom = 12.35;

type Selection = { label: string; point?: Point; onPick: (point: Point) => void; onCancel: () => void };
export type JourneyMarker={point:Point;kind:'pickup'|'dropoff'|'completed'|'start'|'destination'|'meeting'};
const emptyPlaces:Place[]=[];
const emptyPath:string[]=[];
const emptyPins:Point[]=[];
const emptyMarkers:JourneyMarker[]=[];

export function JourneyMap({ places=emptyPlaces,path=emptyPath,styleUrl,heading='Journey map',caption,realLines,pins=emptyPins,selection,country,markers=emptyMarkers,livePosition }: {
  places?: Place[]; path?: string[]; styleUrl: string; heading?: string; caption?: string; realLines?: Point[][];
  pins?: Point[]; selection?: Selection | null; country?:string; markers?:JourneyMarker[]; livePosition?:Point|null;
}) {
  const container = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLElement>(null);
  const engine = useRef<MapInstance | null>(null);
  const [mode, setMode] = useState<'loading' | 'live' | 'failed'>('loading');
  const [retry, setRetry] = useState(0);
  const previousLive=useRef<Point|null>(null);
  const geometryKey=useMemo(()=>JSON.stringify(realLines??[path.flatMap(id=>{
    const place=places.find(point=>point.id===id);return place?[[place.lon,place.lat] as Point]:[];
  })]),[realLines,path,places]);
  const pinsKey=useMemo(()=>JSON.stringify(pins),[pins]);
  const markersKey=useMemo(()=>JSON.stringify(markers),[markers]);
  const selecting = Boolean(selection);
  const selectionLabel = selection?.label;
  const selectionPoint = selection?.point;
  const demo = realLines === undefined;
  const region=country ? countryMap[country] : undefined;
  const initialCentre: Point = demo ? puneCentre : region?.centre ?? [0,20];
  const initialZoom = demo ? defaultZoom : region ? 5 : 1.6;
  const focusMap = (map:MapInstance) => {
    const bounds=region?.focus ?? region?.bounds;
    if (bounds && !demo) {
      const [west,south,east,north]=bounds;
      if (east>west && north>south) {
        map.fitBounds([[west,Math.max(-85,south)],[east,Math.min(85,north)]],{padding:18,maxZoom:13,duration:0});
        return;
      }
    }
    map.jumpTo({center:initialCentre,zoom:initialZoom});
  };

  useEffect(() => {
    if (!container.current) return;
    let disposed = false;
    let map: MapInstance | undefined;
    setMode('loading');
    const deadline = window.setTimeout(() => {
      if (!disposed) setMode(value => value === 'live' ? value : 'failed');
    }, 14000);
    void import('maplibre-gl').then(({ default: lib }) => {
      if (disposed || !container.current) return;
      map = new lib.Map({ container: container.current, style: styleUrl, center:initialCentre, zoom: initialZoom,
        renderWorldCopies:!region || Boolean(region.bounds && (region.bounds[0]<-180 || region.bounds[2]>180)),
        maxZoom: 20, attributionControl: { compact: true }, cooperativeGestures: true });
      map.once('load', () => {
        if (disposed || !map) return;
        engine.current = map;
        map.addSource('safar-overlay', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        for (const [id, color, width] of [['safar-outline', '#fff', 9], ['safar-route', '#087f5b', 5]] as const) {
          map.addLayer({ id, type: 'line', source: 'safar-overlay',
            filter: ['==', ['geometry-type'], 'LineString'],
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': color, 'line-width': width, ...(demo ? { 'line-dasharray': [2, 2] } : {}) } });
        }
        map.addLayer({ id: 'safar-pins', type: 'circle', source: 'safar-overlay',
          filter: ['==', ['geometry-type'], 'Point'],
          paint: { 'circle-color': ['match',['get','kind'],'pickup','#087f5b','dropoff','#264d77','completed','#84938a','start','#436050','destination','#113b59','meeting','#a66a1b',['match', ['get', 'index'], 0, '#087f5b', '#113b59']],
            'circle-radius': 8, 'circle-stroke-width': 3, 'circle-stroke-color': '#fff' } });
        map.addSource('safar-live-position',{type:'geojson',data:{type:'FeatureCollection',features:[]}});
        map.addLayer({id:'safar-live-driver',type:'circle',source:'safar-live-position',paint:{'circle-radius':10,'circle-color':'#1569bf','circle-stroke-width':3,'circle-stroke-color':'#fff'}});
        if (region?.bounds && !demo) {
          const [west,south,east,north]=region.bounds;
          const lngPad=Math.max(0.02,(east-west)*0.2), latPad=Math.max(0.02,(north-south)*0.2);
          if (west-lngPad>=-180 && east+lngPad<=180 && east-west<180)
            map.setMaxBounds([[west-lngPad,Math.max(-85,south-latPad)],[east+lngPad,Math.min(85,north+latPad)]]);
        }
        focusMap(map);
        window.clearTimeout(deadline);
        setMode('live');
      });
    }).catch(() => { if (!disposed) setMode('failed'); });
    return () => { disposed = true; window.clearTimeout(deadline); map?.remove(); engine.current = null; previousLive.current=null; };
    // A route is either a road route or an explicitly labelled demo overlay for the lifetime of this map.
  }, [styleUrl, retry, demo, initialZoom,country]);

  useEffect(() => {
    const map = engine.current;
    if (!map || mode !== 'live') return;
    const lines = (JSON.parse(geometryKey) as Point[][]).filter(line => line.length >= 2);
    const explicit = JSON.parse(pinsKey) as Point[];
    const markerList=JSON.parse(markersKey) as JourneyMarker[];
    const anchor = lines[0]?.[0][0] ?? explicit[0]?.[0] ?? 0;
    const unwrap = ([lon,lat]: Point): Point => [anchor + wrapLongitude(lon-anchor),lat];
    const dateLine = lines.some(line => line.some(([lon],i) => i > 0 && Math.abs(lon-line[i-1][0]) > 180)) ||
      (explicit.length === 2 && Math.abs(explicit[1][0]-explicit[0][0]) > 180);
    if (dateLine) {
      for (const [i,line] of lines.entries()) lines[i] = line.map(unwrap);
      for (const [i,point] of explicit.entries()) explicit[i] = unwrap(point);
      for (const marker of markerList) marker.point=unwrap(marker.point);
    }
    const points = lines.flat();
    const endpoints = points.length ? [points[0], points.at(-1)!] : [];
    const stops = explicit.length ? explicit : markerList.length ? [] : endpoints;
    const route = map.getSource<GeoJSONSource>('safar-overlay');
    route?.setData({ type: 'FeatureCollection', features: [
      ...lines.map(coordinates => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates } })),
      ...stops.map((point, index) => ({ type: 'Feature' as const, properties: { index }, geometry: { type: 'Point' as const, coordinates: point } })),
      ...markerList.map(marker=>({type:'Feature' as const,properties:{kind:marker.kind},geometry:{type:'Point' as const,coordinates:marker.point}})),
    ] });
    if (selecting) return;
    const extent = points.length ? [...points, ...explicit,...markerList.map(marker=>marker.point)] : [...stops,...markerList.map(marker=>marker.point)];
    if (extent.length > 1) {
      let [west, south] = extent[0];
      let [east, north] = extent[0];
      for (const [lon, lat] of extent) {
        west = Math.min(west, lon); east = Math.max(east, lon);
        south = Math.min(south, lat); north = Math.max(north, lat);
      }
      map.fitBounds([[west, south], [east, north]], { padding: 65, maxZoom: 16.25, duration: 0 });
    } else if (extent[0]) map.jumpTo({ center: extent[0], zoom: Math.max(map.getZoom(), 15.5) });
  }, [geometryKey, pinsKey, markersKey, mode, selecting]);

  useEffect(()=>{
    const source=engine.current?.getSource<GeoJSONSource>('safar-live-position');
    if (!source || mode!=='live') return;
    if (!livePosition) {previousLive.current=null;source.setData({type:'FeatureCollection',features:[]});return;}
    const from=previousLive.current??livePosition,to=livePosition;
    const start=performance.now();
    let frame=0;
    const draw=(now:number)=>{
      const fraction=Math.min(1,(now-start)/450);
      const point:Point=[wrapLongitude(from[0]+wrapLongitude(to[0]-from[0])*fraction),from[1]+(to[1]-from[1])*fraction];
      previousLive.current=point;
      source.setData({type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Point',coordinates:point}}]});
      if(fraction<1) frame=requestAnimationFrame(draw);
    };
    frame=requestAnimationFrame(draw);
    return ()=>cancelAnimationFrame(frame);
  },[mode,livePosition?.[0],livePosition?.[1]]);

  useEffect(() => {
    const map = engine.current;
    if (!selection || !map || mode !== 'live') return;
    const listener = map.on('click', ({ lngLat }) => selection.onPick([lngLat.wrap().lng, lngLat.lat]));
    return () => listener.unsubscribe();
  }, [mode, selection]);

  useEffect(() => {
    if (!selectionLabel) return;
    if (matchMedia('(max-width: 760px)').matches)
      section.current?.scrollIntoView({ block: 'nearest' });
    const map = engine.current;
    if (!map || mode !== 'live') return;
    if (selectionPoint) map.jumpTo({ center: selectionPoint, zoom: Math.max(map.getZoom(), 17) });
    map.getCanvas().focus({ preventScroll: true });
  }, [mode, selectionLabel, selectionPoint]);

  function useCentre() {
    const centre = engine.current?.getCenter().wrap();
    if (centre) selection?.onPick([centre.lng, centre.lat]);
  }
  return <section className={`map-panel map-panel-real${selecting ? ' map-selecting' : ''}`} ref={section} aria-label="Journey map"
    onKeyDown={event => { if (event.key === 'Escape') selection?.onCancel(); }}>
    <div className={`live-map ${mode === 'live' ? 'shown' : ''}`} ref={container} aria-hidden={mode !== 'live'}/>
    <div className="map-heading"><MapPin size={17}/><span><strong>{region?.name ?? heading}</strong>{caption && <small>{caption}</small>}</span></div>
    {mode !== 'live' && <div className="map-placeholder" role="status">
      {mode === 'loading' ? 'Loading street map…' : <div><p>The street map is unavailable.</p>
        <button type="button" className="secondary" onClick={() => setRetry(value => value + 1)}>Retry map</button>
        <a className="text-link" href="https://www.openstreetmap.org/" target="_blank" rel="noreferrer">Open OpenStreetMap</a>
      </div>}
    </div>}
    {mode === 'live' && <>
      <div className="map-controls">
        <button type="button" aria-label="Zoom in" onClick={() => engine.current?.zoomIn()}><Plus size={18}/></button>
        <button type="button" aria-label="Zoom out" onClick={() => engine.current?.zoomOut()}><Minus size={18}/></button>
        <button type="button" aria-label="Reset map view" onClick={() => { if (engine.current) focusMap(engine.current); }}><LocateFixed size={17}/></button>
      </div>
      {selection && <><span className="pin-crosshair" aria-hidden="true">+</span><div className="map-pin-action">
        <button type="button" className="primary" onClick={useCentre}>Set {selection.label.toLowerCase()} at map centre</button>
      </div></>}
    </>}
  </section>;
}
