// Bounded, process-local memoization for public lookup results only.
export class LookupCache<T> {
  private entries=new Map<string,{value:T;expires:number}>();
  private pending=new Map<string,Promise<T>>();
  constructor(private capacity:number,private ttl:number,private clock=Date.now){}
  async lookup(key:string,load:()=>Promise<T>,cacheable:(result:T)=>boolean=()=>true):Promise<T>{
    const hit=this.entries.get(key);
    if(hit){
      this.entries.delete(key);
      if(hit.expires>this.clock()){
        this.entries.set(key,hit);
        return hit.value;
      }
    }
    const current=this.pending.get(key);
    if(current)return current;
    const task=Promise.resolve().then(load).then(value=>{
      if(cacheable(value)){
        if(this.entries.size>=this.capacity)this.entries.delete(this.entries.keys().next().value!);
        this.entries.set(key,{value,expires:this.clock()+this.ttl});
      }
      return value;
    }).finally(()=>{if(this.pending.get(key)===task)this.pending.delete(key);});
    if(this.pending.size<this.capacity)this.pending.set(key,task);
    return task;
  }
}
