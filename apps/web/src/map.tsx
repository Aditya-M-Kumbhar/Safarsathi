import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, LocateFixed, MapPin, Minus, Plus } from 'lucide-react';
import type { Place } from '../../../packages/contracts/index.ts';
import type { Point } from '../../../packages/contracts/road.ts';
import type { Map as MapInstance, GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

const bounds = { west: 73.711, east: 73.932, north: 18.635, south: 18.47 };
const toPoint = (place: Place) => [(place.lon - bounds.west) / (bounds.east - bounds.west) * 760,
  (bounds.north - place.lat) / (bounds.north - bounds.south) * 520];
const mainRoads = [
  'M-25 113Q95 125 173 174T322 199T583 145L790 122', 'M-25 165Q107 178 205 230L300 258Q409 304 515 321T786 324',
  'M-20 252Q113 274 206 296T372 301Q466 285 559 275L780 230', 'M-18 329Q95 326 222 348T409 383L531 398Q690 410 788 362',
  'M-20 432Q138 426 231 391T431 399L785 487', 'M64 -12Q79 122 136 240T220 520',
  'M171 -20Q181 66 170 131T223 270Q260 363 325 520', 'M291 -20Q272 141 317 227T379 335L407 526',
  'M429 -20Q415 109 398 213Q390 298 459 351T529 536', 'M590 -20Q506 118 512 250Q529 378 643 535',
  'M721 -20Q662 111 653 205T676 383L760 528', 'M-20 500Q150 468 312 467T559 485L770 506',
  'M-20 53Q142 62 285 88T505 70L785 66', 'M-20 384Q109 379 186 413T290 510', 'M737 0L717 145Q709 290 752 404',
];
const minorRoads = Array.from({ length: 21 }, (_, i) => {
  const row = i * 27 - 20;
  return `M-20 ${row}Q90 ${row + (i % 3) * 19} 173 ${row + 12}T362 ${row + 26}T548 ${row + 8}T785 ${row + 34}`;
}).concat(Array.from({ length: 22 }, (_, i) => {
  const col = i * 38 - 25;
  return `M${col} -20Q${col - 60 + (i % 4) * 35} 130 ${col + 15} 252T${col + 32} 540`;
}));

export function JourneyMap({ places, path, styleUrl, heading = 'Pune', caption = 'Explore the ride area', realLines }: {
  places: Place[]; path: string[]; styleUrl: string; heading?: string; caption?: string; realLines?: Point[][];
}) {
  const container = useRef<HTMLDivElement>(null);
  const engine = useRef<MapInstance | null>(null);
  const [mode, setMode] = useState<'schematic' | 'loading' | 'live' | 'failed'>('schematic');
  const real = realLines !== undefined;
  const [mapRequested, setMapRequested] = useState(real);
  const [zoom, setZoom] = useState(1);
  const selected = path.map(id => places.find(place => place.id === id)).filter((place): place is Place => !!place);
  const coordinates = selected.map(place => [place.lon, place.lat]);
  const geometryKey = JSON.stringify(realLines || [coordinates]);

  useEffect(() => {
    if (!styleUrl || !mapRequested || !container.current) return;
    let disposed = false;
    let map: MapInstance | undefined;
    const deadline = window.setTimeout(() => { if (!disposed) setMode(value => value === 'live' ? value : 'failed'); }, 12000);
    setMode('loading');
    void import('maplibre-gl').then(({ default: lib }) => {
      if (disposed || !container.current) return;
      map = new lib.Map({ container: container.current, style: styleUrl, center: [73.824, 18.552], zoom: 10.9,
        attributionControl: { compact: true }, cooperativeGestures: true });
      map.on('load', () => {
        if (disposed || !map) return;
        engine.current = map;
        map.addSource('safar-route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        map.addLayer({ id: 'safar-outline', type: 'line', source: 'safar-route', filter: ['==', '$type', 'LineString'],
          layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 9 } });
        map.addLayer({ id: 'safar-line', type: 'line', source: 'safar-route', filter: ['==', '$type', 'LineString'],
          layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#087f5b', 'line-width': 5 } });
        map.addLayer({ id: 'safar-stops', type: 'circle', source: 'safar-route', filter: ['==', '$type', 'Point'],
          paint: { 'circle-color': '#087f5b', 'circle-radius': 7, 'circle-stroke-width': 3, 'circle-stroke-color': '#ffffff' } });
        setMode('live');
      });
    }).catch(() => { if (!disposed) setMode('failed'); });
    return () => { disposed = true; window.clearTimeout(deadline); map?.remove(); engine.current = null; };
  }, [styleUrl, mapRequested]);

  useEffect(() => {
    const map = engine.current;
    if (!map || mode !== 'live') return;
    const lines = (JSON.parse(geometryKey) as Point[][]).filter(line => line.length >= 2);
    const points = lines.flat();
    const route = map.getSource<GeoJSONSource>('safar-route');
    const stops = [points[0], points.at(-1)].filter((point): point is [number, number] => !!point);
    route?.setData({ type: 'FeatureCollection', features: points.length < 2 ? [] : [
      { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } },
      ...stops.map(point => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'Point' as const, coordinates: point } }))
    ] });
    if (points.length >= 2) {
      map.fitBounds([[Math.min(...points.map(point => point[0])), Math.min(...points.map(point => point[1]))],
        [Math.max(...points.map(point => point[0])), Math.max(...points.map(point => point[1]))]],
        { padding: 65, maxZoom: 13, duration: 0 });
    }
  }, [geometryKey, mode]);

  function adjust(delta: number) {
    if (engine.current && mode === 'live') engine.current.setZoom(engine.current.getZoom() + delta);
    else setZoom(value => Math.max(1, Math.min(2.2, value + delta * 0.3)));
  }
  const line = selected.map(toPoint).map(point => point.join(',')).join(' ');
  const mapFocus = selected.length > 1 ? selected : places.filter(place => ['wakad', 'coep'].includes(place.id));

  return <section className={`map-panel ${real ? 'map-panel-real' : ''}`} aria-label="Journey map">
    <div className={`live-map ${mode === 'live' ? 'shown' : ''}`} ref={container} aria-hidden={mode !== 'live'} />
    {!real && mode !== 'live' && <svg viewBox="0 0 760 520" preserveAspectRatio="xMidYMid slice" className="schematic" aria-label="Illustrated Pune demo map" role="img">
      <rect width="760" height="520" fill="#e8ebe1"/>
      <g transform={`translate(380 260) scale(${zoom}) translate(-380 -260)`}>
        <path d="M0 0H221L196 83 137 128 0 132ZM569 0H760V97L670 102 624 59ZM0 361L121 360 204 430 148 520H0ZM343 321l61 18 9 87-80 31-53-36Z" fill="#d3e2c8"/>
        <path d="M-35 87C83 67 99 132 160 155S264 110 306 147 325 254 423 261 486 179 525 187 570 236 620 230 706 171 798 195" fill="none" stroke="#b8dbe0" strokeWidth="16"/>
        <path d="M510 185C458 218 511 300 485 324S432 344 430 375 450 472 384 538" fill="none" stroke="#b8dbe0" strokeWidth="11"/>
        {minorRoads.map((road, i) => <path key={road} d={road} fill="none" stroke={i % 3 ? '#f5f6f0' : '#f8f9f4'} strokeWidth={i % 3 ? 2.5 : 4.5}/>)}
        {mainRoads.map(road => <path key={road} d={road} fill="none" stroke="#cfd2bc" strokeWidth="7"/>)}
        {mainRoads.map((road, i) => <path key={road} d={road} fill="none" stroke={i % 3 ? '#fbfaf2' : '#f7efcd'} strokeWidth="5"/>)}
        {places.filter(place => !mapFocus.some(item => item.id === place.id)).map(place => {
          const [x, y] = toPoint(place);
          return <g key={place.id}><circle cx={x} cy={y} r="2.4" fill="#879586"/><text x={x + 7} y={y - 7} className="map-label">{place.name}</text></g>;
        })}
        {line && <><polyline points={line} fill="none" stroke="#fff" strokeWidth="11" strokeLinejoin="round" strokeLinecap="round"/>
          <polyline points={line} fill="none" stroke="#087f5b" strokeWidth="6" strokeLinejoin="round" strokeLinecap="round"/></>}
        {[mapFocus[0], mapFocus.at(-1)].filter((place): place is Place => !!place).map((place, i) => {
          const [x, y] = toPoint(place);
          return <g key={place.id}><circle cx={x} cy={y} r="13" fill={i ? '#183329' : '#087f5b'} stroke="white" strokeWidth="3"/>
            <circle cx={x} cy={y} r="3" fill="white"/><text x={x} y={y + 30} textAnchor="middle" className="map-label strong">{place.name}</text></g>;
        })}
        <text x="559" y="403" className="city-label">PUNE</text>
      </g>
    </svg>}
    <div className="map-heading"><MapPin size={17}/><span><strong>{heading}</strong><small>{caption}</small></span></div>
    {real && mode !== 'live' && <div className="map-placeholder" role="status">{mode === 'loading' ? 'Loading map…' : 'Map unavailable'}</div>}
    {(!real || mode === 'live') && <div className="map-controls">
      <button title="Zoom in" aria-label="Zoom in" onClick={() => adjust(1)}><Plus size={18}/></button>
      <button title="Zoom out" aria-label="Zoom out" onClick={() => adjust(-1)}><Minus size={18}/></button>
      <button title="Reset map view" aria-label="Reset map view" onClick={() => { setZoom(1); engine.current?.jumpTo({ center: [73.824, 18.552], zoom: 10.9 }); }}><LocateFixed size={17}/></button>
    </div>}
    <div className="map-footer">
      <span>{mode === 'live' ? 'OpenFreeMap · OpenStreetMap' : real ? '' : 'Illustrated demo map'}</span>
      {mode !== 'live' && <button onClick={() => setMapRequested(value => !value)} disabled={mode === 'loading'}>
        {mode === 'loading' ? 'Loading map…' : mode === 'failed' && mapRequested ? 'Reset map' : 'Open street map'} <ArrowUpRight size={13}/>
      </button>}
    </div>
  </section>;
}
