const ownerEmails = new Set(['ridensyncofficial@gmail.com', 'adityamkumbharofficial@gmail.com']);

export function ownerEmail(email: unknown): string | undefined {
  if (typeof email !== 'string') return undefined;
  const value = email.trim().toLowerCase();
  return ownerEmails.has(value) ? value : undefined;
}

export function verifiedGoogleOwner(record:{email?:unknown;email_confirmed_at?:unknown;identities?:{provider:string;identity_data?:{email?:unknown;email_verified?:unknown}|null}[]|null},tokenEmail?:string){
  const candidate=ownerEmail(record.email);
  return candidate&&tokenEmail===candidate&&record.email_confirmed_at&&record.identities?.some(identity=>identity.provider==='google'&&
    identity.identity_data?.email_verified===true&&ownerEmail(identity.identity_data.email)===candidate)?candidate:null;
}
