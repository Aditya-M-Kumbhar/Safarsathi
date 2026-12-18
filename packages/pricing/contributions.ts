export const currencies = Intl.supportedValuesOf('currency');
export const maxMinor = 100000000;

export function currencyDigits(currency: string) {
  return new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits ?? 2;
}

export function toMinor(value: string, currency: string): number | null {
  const digits = currencyDigits(currency);
  if (!/^\d+(?:\.\d+)?$/.test(value) || (value.split('.')[1]?.length ?? 0)>digits) return null;
  const amount = Math.round(Number(value)*10**digits);
  return Number.isSafeInteger(amount) && amount<=maxMinor ? amount : null;
}

export function formatContribution(amount: number, currency: string) {
  return new Intl.NumberFormat(undefined,{style:'currency',currency}).format(amount/10**currencyDigits(currency));
}

// A conservative cost-sharing limit across the offered seats.
export function suggestedSeatPrice(cost: number, seats: number) {
  return Math.floor(Math.min(cost/4,cost/(2*seats)));
}

export function contributionForSegment(price: number, sharedMetres: number, routeMetres: number) {
  return Math.floor(price*Math.min(1,sharedMetres/Math.max(1,routeMetres)));
}
