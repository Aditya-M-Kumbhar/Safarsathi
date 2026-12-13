import { z } from 'zod';

export const wgs84 = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
export type Point = z.infer<typeof wgs84>;
export const punePoint = wgs84.refine(([lon, lat]) => lon >= 73.63 && lon <= 74.08 && lat >= 18.35 && lat <= 18.77,
  'Choose a location in the Pune service area.');
export const roadPlace = z.object({ id: z.string(), label: z.string(), point: punePoint });
export type RoadPlace = z.infer<typeof roadPlace>;
export const roadPreview = z.object({ origin: punePoint, destination: punePoint }).strict()
  .refine(value => value.origin.some((part, index) => part !== value.destination[index]), 'Choose two different locations.');
export interface RoadRoute {
  metres: number;
  seconds: number;
  legs: { metres: number; seconds: number }[];
  lines: Point[][];
}
export interface RoutingPort {
  route(points: Point[], mode: 'drive' | 'walk'): Promise<RoadRoute | null>;
}
