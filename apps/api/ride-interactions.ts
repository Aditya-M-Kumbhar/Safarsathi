import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../../packages/contracts/index.ts';
import type { Database,DatabaseQuery } from './db.ts';
import { blocked,missing,managedEvent } from './drivers.ts';
import { DomainError } from './market.ts';

type ChatTrip=Record<string,unknown>&{id:string;driver_id:string;state:string};
const openChat="state IN ('published','active') AND arrival>clock_timestamp()-interval '4 hours'";
const accepted="(state='confirmed' OR (state='completed' AND picked_up_at IS NOT NULL))";
export class RideInteractions {
  constructor(private readonly db:Database){}
  private async chatTrip(tx:DatabaseQuery,actor:Actor,id:string,write=false){
    const trip=(await tx.query<ChatTrip>(`SELECT id,driver_id,state FROM managed_trips WHERE id=$1 AND ${openChat} ${write?'FOR UPDATE':'FOR SHARE'}`,[id])).rows[0];
    if(!trip)throw missing();
    if(trip.driver_id!==actor.id&&!(await tx.query(`SELECT 1 FROM managed_trip_bookings WHERE trip_id=$1 AND passenger_id=$2 AND ${accepted}`,[id,actor.id])).rows.length)throw missing();
    return trip;
  }
  async chat(actor:Actor,id:string,before?:string){
    return this.db.transaction(async tx=>{
      const trip=await this.chatTrip(tx,actor,id);
      const rows=await tx.query(`SELECT m.id,m.body,m.created_at,p.name,m.sender_id=$2 AS mine,
        CASE WHEN m.sender_id=$3 THEN 'driver' ELSE 'passenger' END AS role
        FROM managed_chat_messages m JOIN people p ON p.id=m.sender_id WHERE m.trip_id=$1
        AND ($4::uuid IS NULL OR (m.created_at,m.id)<(SELECT created_at,id FROM managed_chat_messages WHERE id=$4 AND trip_id=$1))
        ORDER BY m.created_at DESC,m.id DESC LIMIT 51`,[id,actor.id,trip.driver_id,before??null]);
      return {messages:rows.rows.slice(0,50).reverse(),more:rows.rows.length>50};
    });
  }
  async send(actor:Actor,id:string,key:string,payload:unknown){
    const {message}=z.object({message:z.string().trim().min(1).max(1000)}).strict().parse(payload);
    return this.db.transaction(async tx=>{
      const trip=await this.chatTrip(tx,actor,id,true);
      const existing=(await tx.query<{id:string;body:string}>('SELECT id,body FROM managed_chat_messages WHERE trip_id=$1 AND sender_id=$2 AND request_key=$3',[id,actor.id,key])).rows[0];
      if(existing){if(existing.body!==message)throw blocked('This message request was already used.');return {id:existing.id};}
      const recent=(await tx.query<{count:number}>("SELECT count(*)::int AS count FROM managed_chat_messages WHERE sender_id=$1 AND created_at>clock_timestamp()-interval '1 minute'",[actor.id])).rows[0].count;
      if(recent>=20)throw new DomainError(429,'CHAT_LIMIT','Please wait a moment before sending more messages.');
      const notify=!(await tx.query("SELECT 1 FROM managed_chat_messages WHERE trip_id=$1 AND sender_id=$2 AND created_at>clock_timestamp()-interval '30 seconds' LIMIT 1",[id,actor.id])).rows.length;
      const messageId=randomUUID();await tx.query('INSERT INTO managed_chat_messages(id,trip_id,sender_id,request_key,body) VALUES ($1,$2,$3,$4,$5)',[messageId,id,actor.id,key,message]);
      if(notify){
        const passengers=(await tx.query<{passenger_id:string}>(`SELECT passenger_id FROM managed_trip_bookings WHERE trip_id=$1 AND ${accepted}`,[id])).rows.map(row=>row.passenger_id);
        const recipients=[trip.driver_id,...passengers].filter(person=>person!==actor.id);
        if(recipients.length)await managedEvent(tx,'ManagedRideChatMessage',id,recipients);
      }
      return {id:messageId};
    });
  }
  async rate(actor:Actor,id:string,payload:unknown){
    const {rating}=z.object({rating:z.number().int().min(1).max(5)}).strict().parse(payload);
    return this.db.transaction(async tx=>{
      const booking=(await tx.query<{passenger_id:string;driver_id:string}>(`SELECT b.passenger_id,t.driver_id FROM managed_trip_bookings b JOIN managed_trips t ON t.id=b.trip_id
        WHERE b.id=$1 AND b.state='completed' AND b.picked_up_at IS NOT NULL FOR UPDATE OF b`,[id])).rows[0];
      if(!booking||![booking.passenger_id,booking.driver_id].includes(actor.id))throw missing();
      const ratedId=actor.id===booking.driver_id?booking.passenger_id:booking.driver_id;
      if(ratedId===actor.id)throw missing();
      const role=actor.id===booking.driver_id?'passenger':'driver';
      const result=await tx.query(`INSERT INTO managed_ride_ratings(booking_id,rater_id,rated_id,role,rating) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(booking_id,rater_id) DO NOTHING RETURNING rating`,[id,actor.id,ratedId,role,rating]);
      if(!result.rows.length){const previous=(await tx.query<{rating:number}>('SELECT rating FROM managed_ride_ratings WHERE booking_id=$1 AND rater_id=$2',[id,actor.id])).rows[0];if(previous.rating!==rating)throw blocked('You have already rated this ride.');return {rating};}
      await tx.query(`INSERT INTO managed_rating_stats(actor_id,role,rating_sum,rating_count) VALUES ($1,$2,$3,1)
        ON CONFLICT(actor_id,role) DO UPDATE SET rating_sum=managed_rating_stats.rating_sum+EXCLUDED.rating_sum,rating_count=managed_rating_stats.rating_count+1`,[ratedId,role,rating]);
      return {rating};
    });
  }
}
