export interface Edge { from: string; to: string; metres: number; seconds: number }
export interface Path { stops: string[]; edges: Edge[]; metres: number; seconds: number }

// A small deterministic graph is deliberately separate from any real-road provider.
export function shortestPath(edges: readonly Edge[], from: string, to: string): Path | null {
  const queue: Path[] = [{ stops: [from], edges: [], metres: 0, seconds: 0 }];
  const visited = new Set<string>();
  while (queue.length) {
    queue.sort((a, b) => a.seconds - b.seconds || a.stops.join(',').localeCompare(b.stops.join(',')));
    const current = queue.shift()!;
    const at = current.stops.at(-1)!;
    if (visited.has(at)) continue;
    if (at === to) return current;
    visited.add(at);
    for (const edge of edges) {
      if (edge.from !== at || visited.has(edge.to)) continue;
      queue.push({ stops: [...current.stops, edge.to], edges: [...current.edges, edge],
        metres: current.metres + edge.metres, seconds: current.seconds + edge.seconds });
    }
  }
  return null;
}
