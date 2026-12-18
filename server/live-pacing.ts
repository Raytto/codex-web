/** Upstream Live accepts realtime PCM. TCP can accept seconds of writes
 * during a stalled proxy and flush them in a burst when it recovers.
 * Keep the surplus in the existing bounded, speech-aware input queue. */
export class LivePacing {
  private probeAt=0;
  private nextProbe=0;
  private lastReceive=0;
  private nextAudio=0;

  reset(now:number) {
    this.probeAt=0;
    this.nextProbe=now;
    this.lastReceive=now;
    this.nextAudio=0;
  }

  received(now:number,pong=false) {
    this.lastReceive=now;
    if(pong)this.probeAt=0;
  }

  heartbeat(now:number):'probe'|'recover'|'wait' {
    if(this.probeAt && now-this.probeAt>=15000) {
      if(now-this.lastReceive>=15000)return 'recover';
      // An advancing stream proves liveness even if a proxy lost one pong.
      this.probeAt=0;
    }
    if(this.probeAt || now<this.nextProbe)return 'wait';
    this.probeAt=now;
    this.nextProbe=now+2000;
    return 'probe';
  }

  claim(now:number,bytes:number):boolean {
    if(this.probeAt && now-this.probeAt>=2400 && now-this.lastReceive>=3000)return false;
    // Tolerate normal callback jitter, never bank credit over a pause.
    if(now+35<this.nextAudio)return false;
    this.nextAudio=Math.max(now,this.nextAudio)+bytes/48;
    return true;
  }
}

export const liveModel = (value:string|undefined) => value?.trim() ?? '';
