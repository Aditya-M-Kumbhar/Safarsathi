// Pre-generate compact country border polygons for server-side route validation.
// Uses high-resolution Natural Earth 10m polygons for South Asia and 50m worldwide.
import { readFileSync, writeFileSync } from 'node:fs';
import { feature } from 'topojson-client';

const worldCountries = JSON.parse(readFileSync('node_modules/world-countries/countries.json', 'utf8'));
const ccn3ToCca2 = new Map(worldCountries.map(country => [country.ccn3, country.cca2.toLowerCase()]));

// Higher precision along India's land borders where corridors (e.g. Siliguri) are narrow.
const highResolution = new Set(['in', 'bd', 'np', 'bt', 'pk', 'cn', 'mm', 'lk', 'af']);

const atlas50 = JSON.parse(readFileSync('node_modules/world-atlas/countries-50m.json', 'utf8'));
const atlas10 = JSON.parse(readFileSync('node_modules/world-atlas/countries-10m.json', 'utf8'));
const features50 = feature(atlas50, atlas50.objects.countries).features;
const features10 = feature(atlas10, atlas10.objects.countries).features;

function ringArea(ring) {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  }
  return Math.abs(area) / 2;
}

function packFeature(entry, precision, minArea) {
  const round = value => Math.round(value * precision) / precision;
  const geometry = entry.geometry;
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const packed = [];
  let minLon = 180;
  let minLat = 90;
  let maxLon = -180;
  let maxLat = -90;

  for (const polygon of polygons) {
    if (polygons.length > 1 && ringArea(polygon[0]) < minArea) continue;
    const rings = [];
    for (let ringIndex = 0; ringIndex < polygon.length; ringIndex++) {
      const ring = polygon[ringIndex];
      if (ringIndex > 0 && ringArea(ring) < minArea / 2) continue;
      const flat = [];
      for (const [lon, lat] of ring) {
        const roundedLon = round(lon);
        const roundedLat = round(lat);
        if (flat.length >= 2 && flat[flat.length - 2] === roundedLon && flat[flat.length - 1] === roundedLat) continue;
        flat.push(roundedLon, roundedLat);
        if (ringIndex === 0) {
          if (roundedLon < minLon) minLon = roundedLon;
          if (roundedLon > maxLon) maxLon = roundedLon;
          if (roundedLat < minLat) minLat = roundedLat;
          if (roundedLat > maxLat) maxLat = roundedLat;
        }
      }
      if (flat.length >= 8) rings.push(flat);
    }
    if (rings.length) packed.push(rings);
  }
  return packed.length ? { b: [minLon, minLat, maxLon, maxLat], p: packed } : null;
}

const out = {};
const extra = {};
function add(code,packed) {
  if(!packed)return;
  if(!out[code]){out[code]=packed;return;}
  // Retain the earlier geometry when Natural Earth reuses an ISO code.
  (extra[code]??=[]).push(out[code]);
  out[code]=packed;
}
for (const entry of features50) {
  const code = ccn3ToCca2.get(entry.id) || (entry.properties?.name === 'Kosovo' ? 'xk' : null);
  if (!code || highResolution.has(code)) continue;
  const packed = packFeature(entry, 1000, 0.002);
  add(code,packed);
}
for (const entry of features10) {
  const code = ccn3ToCca2.get(entry.id);
  if (!code || !highResolution.has(code)) continue;
  const packed = packFeature(entry, 10000, 0.0005);
  add(code,packed);
}

// Small coastal islands can disappear at 50m resolution, including Manhattan.
const usa=features10.find(entry=>entry.id==='840');
const islands=usa.geometry.coordinates.filter(poly=>poly[0].every(([x,y])=>x>-74.5&&x<-71&&y>40.4&&y<41.4));
const coast=packFeature({geometry:{type:'MultiPolygon',coordinates:islands}},10000,0.0005);
if(coast)(extra.us??=[]).push(coast);
writeFileSync('packages/geo/country-supplements.json',JSON.stringify(extra)+'\n');
const sorted = Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync('packages/geo/country-borders.json', JSON.stringify(sorted) + '\n');
console.log(`Wrote packages/geo/country-borders.json (${Object.keys(sorted).length} countries)`);
