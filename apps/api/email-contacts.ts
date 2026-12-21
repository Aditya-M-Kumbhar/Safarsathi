import { z } from 'zod';
import type { DatabaseQuery } from './db.ts';

const emailAddress=z.email().max(254);
export function confirmedEmail(record:{email?:unknown;email_confirmed_at?:unknown},claim?:string) {
  const email=typeof record.email==='string'?record.email.trim().toLowerCase():'';
  if(!record.email_confirmed_at||!emailAddress.safeParse(email).success||(claim!==undefined&&claim!==email))return undefined;
  return email;
}

export async function recordEmailContact(tx:DatabaseQuery,account:string,email:string) {
  await tx.query(`INSERT INTO email_contacts(account_id,email) VALUES ($1,$2)
    ON CONFLICT(account_id) DO UPDATE SET email=EXCLUDED.email,
      next_attempt_at=CASE WHEN email_contacts.email IS DISTINCT FROM EXCLUDED.email THEN clock_timestamp() ELSE email_contacts.next_attempt_at END`,[account,email]);
}
