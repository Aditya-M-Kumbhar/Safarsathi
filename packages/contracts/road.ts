import { z } from 'zod';

export const wgs84 = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
export type Point = z.infer<typeof wgs84>;
export const maxRoadMetres = 7500000;
export const maxRoadSeconds = 7 * 86400;
export const roadPlace = z.object({ id: z.string().min(1).max(512), label: z.string().trim().min(1).max(300), point: wgs84 });
export type RoadPlace = z.infer<typeof roadPlace>;
export const roadPreview = z.object({
  origin: wgs84,
  destination: wgs84,
  country: z.string().regex(/^[a-z]{2}$/).optional(),
  departure: z.iso.datetime({offset:true}).optional(),
  allowInternational: z.boolean().optional(),
}).strict()
  .refine(value => value.origin.some((part, index) => part !== value.destination[index]), 'Choose two different locations.');
export const roadDraftInput = z.object({ origin: roadPlace.strict(), destination: roadPlace.strict(),
  departure: z.iso.datetime({ offset: true }), seats: z.number().int().min(1).max(6) }).strict()
  .refine(value => value.origin.point.some((part, index) => part !== value.destination.point[index]), 'Choose two different locations.');
export type RoadDraft = z.infer<typeof roadDraftInput> & { id: string };
export interface RoadRoute {
  metres: number;
  seconds: number;
  legs: { metres: number; seconds: number }[];
  lines: Point[][];
}
export interface RoutingPort {
  alternative?(route:RoadRoute):RoadRoute|undefined;
  route(points: Point[], mode: 'drive' | 'walk'): Promise<RoadRoute | null>;
}
