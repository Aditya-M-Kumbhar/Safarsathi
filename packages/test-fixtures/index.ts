import type { Place } from '../contracts/index.ts';
import type { Edge } from '../geo/index.ts';

export const places: Place[] = [
  { id: 'wakad', name: 'Wakad', area: 'Pimpri-Chinchwad', lat: 18.5987, lon: 73.7654 },
  { id: 'hinjawadi', name: 'Hinjawadi', area: 'IT Park', lat: 18.5927, lon: 73.7380 },
  { id: 'balewadi', name: 'Balewadi High Street', area: 'Balewadi', lat: 18.5760, lon: 73.7748 },
  { id: 'baner', name: 'Baner', area: 'Baner Road', lat: 18.5590, lon: 73.7868 },
  { id: 'aundh', name: 'Aundh', area: 'ITI Road', lat: 18.5570, lon: 73.8081 },
  { id: 'shivaji', name: 'Shivajinagar', area: 'Central Pune', lat: 18.5324, lon: 73.8490 },
  { id: 'coep', name: 'COEP area', area: 'Shivajinagar', lat: 18.5308, lon: 73.8553 },
  { id: 'station', name: 'Pune Station', area: 'Sangamvadi', lat: 18.5289, lon: 73.8737 },
  { id: 'kothrud', name: 'Kothrud', area: 'West Pune', lat: 18.5038, lon: 73.8095 },
  { id: 'viman', name: 'Viman Nagar', area: 'East Pune', lat: 18.5677, lon: 73.9143 },
];

const forward: Edge[] = [
  { from: 'hinjawadi', to: 'wakad', metres: 4100, seconds: 720 },
  { from: 'wakad', to: 'balewadi', metres: 3600, seconds: 520 },
  { from: 'balewadi', to: 'baner', metres: 3200, seconds: 540 },
  { from: 'baner', to: 'aundh', metres: 2800, seconds: 480 },
  { from: 'aundh', to: 'shivaji', metres: 5600, seconds: 900 },
  { from: 'shivaji', to: 'coep', metres: 950, seconds: 240 },
  { from: 'coep', to: 'station', metres: 2700, seconds: 480 },
  { from: 'station', to: 'viman', metres: 7400, seconds: 1100 },
  { from: 'baner', to: 'kothrud', metres: 8600, seconds: 1220 },
  { from: 'kothrud', to: 'shivaji', metres: 6700, seconds: 1070 },
];

export const fixtureEdges = [...forward, ...forward.map(edge =>
  ({ ...edge, from: edge.to, to: edge.from, seconds: edge.seconds + 50 }))];
export const passenger = '10000000-0000-4000-8000-000000000001';
export const driver = '10000000-0000-4000-8000-000000000002';
export const community = '20000000-0000-4000-8000-000000000001';
