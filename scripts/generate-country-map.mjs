// Country currency data from world-countries and display extents from Natural Earth (world-atlas).
import { readFileSync, writeFileSync } from 'node:fs';
import { feature } from 'topojson-client';

const countries = JSON.parse(readFileSync('node_modules/world-countries/countries.json','utf8'));
const atlas = JSON.parse(readFileSync('node_modules/world-atlas/countries-50m.json','utf8'));
const shapes = feature(atlas,atlas.objects.countries).features;
const supported = new Set(Intl.supportedValuesOf('currency'));
const round = value => Number(value.toFixed(4));
const unwrap = (lon,centre) => centre + ((lon-centre+540)%360)-180;
const bounds = points => points.reduce(([west,south,east,north],[lon,lat]) =>
  [Math.min(west,lon),Math.min(south,lat),Math.max(east,lon),Math.max(north,lat)],
[Infinity,Infinity,-Infinity,-Infinity]).map(round);
const data = {};
for (const country of countries.sort((a,b)=>a.cca2.localeCompare(b.cca2))) {
  const [lat,lon] = country.latlng;
  const centre = [lon,Math.max(-80,Math.min(80,lat))];
  const shape = shapes.find(item=>item.id===country.ccn3 || (country.cca2==='XK' && item.properties.name==='Kosovo'));
  const polygons = shape ? (shape.geometry.type==='Polygon' ? [shape.geometry.coordinates] : shape.geometry.coordinates) : [];
  const rings = polygons.map(polygon=>polygon[0].map(([x,y])=>[unwrap(x,lon),y]));
  const close = rings.filter(ring=>ring.some(([x,y])=>Math.abs(x-lon)<25 && Math.abs(y-lat)<25));
  const currencies = Object.keys(country.currencies || {}).filter(currency=>supported.has(currency));
  data[country.cca2.toLowerCase()] = { name:country.name.common,centre,currencies,
    bounds:rings.length ? bounds(rings.flat()) : null,
    focus:close.length ? bounds(close.flat()) : null };
}
writeFileSync('packages/geo/country-map.json',JSON.stringify(data,null,0)+'\n');
