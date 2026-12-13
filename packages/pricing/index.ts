export interface PriceInput {
  journeyPaise: bigint; journeyMetres: bigint; sharedMetres: bigint;
  individualCap: bigint; remainingCap: bigint; budget: bigint;
}

// Policy approval and feature enablement belong to the caller.
export function quote(input: PriceInput): bigint | null {
  if (Object.values(input).some(value => value < 0n) || input.journeyMetres === 0n) return null;
  const distance = input.sharedMetres < input.journeyMetres ? input.sharedMetres : input.journeyMetres;
  const proportional = input.journeyPaise * distance / input.journeyMetres;
  const contribution = [proportional, input.individualCap, input.remainingCap]
    .reduce((lowest, value) => value < lowest ? value : lowest);
  return contribution <= input.budget ? contribution : null;
}
