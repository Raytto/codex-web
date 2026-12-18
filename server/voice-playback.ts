import crypto from 'node:crypto';

type Timed = {bytes:Buffer;start:number;end:number};
type Frame = {bytes:Buffer;played:boolean;epoch:number};

// Primary Live audio has no timestamps. Match exact PCM bytes from the timed
// sideband to frames actually consumed by the browser. Never infer heard text
// from captions, packet counts, wall time or a server fixture acknowledgement.
export class VoicePlaybackEvidence {
  private frames=new Map<number,Frame>();
  private timed:Timed[]=[];
  ranges:number[][]=[];
  heardEpochs=new Set<number>();

  sent(seq:number,bytes:Buffer,epoch=0){
    this.frames.set(seq,{bytes,played:false,epoch});
    if(this.frames.size>600)this.frames.delete(this.frames.keys().next().value!);
  }

  reflected(bytes:Buffer,start:number,end:number){
    if(!bytes.length || bytes.length%2 || !Number.isFinite(start)||!Number.isFinite(end)||end<=start||Math.abs(bytes.length/48-(end-start))>1)return;
    const incoming={bytes,start,end};
    this.timed.push(incoming);
    if(this.timed.length>600)this.timed.shift();
    // Each old pair was already compared when its later half arrived.
    // Only the new sideband record can confirm older unmatched frames.
    for(const [seq,f] of this.frames){
      if(f.played && this.match(f.bytes,incoming))this.frames.delete(seq);
    }
  }

  played(seq:number){
    const f=this.frames.get(seq);
    if(!f || f.played)return;
    f.played=true;
    if(!f.bytes.length || f.bytes.length%2){this.frames.delete(seq);return;}
    let energy=0;
    for(let i=0;i<f.bytes.length;i+=2)energy+=(f.bytes.readInt16LE(i)/32768)**2;
    // Repeated silence cannot prove a playback interval.
    if(Math.sqrt(energy/(f.bytes.length/2))<.006){this.frames.delete(seq);return;}
    this.heardEpochs.add(f.epoch);
    if(f.bytes.length<960 || this.timed.some(t=>this.match(f.bytes,t)))this.frames.delete(seq);
  }

  private match(bytes:Buffer,t:Timed){
    let at=t.bytes.indexOf(bytes),start:number,end:number;
    if(at>=0 && at%2===0){start=t.start+at/48;end=start+bytes.length/48;}
    else {
      at=bytes.indexOf(t.bytes);
      if(at<0||at%2)return false;
      start=t.start;end=t.end;
    }
    // Usually this extends the last contiguous range. Preserve the original
    // tolerance for delayed, overlapping or out-of-order timestamps.
    let lo=0,hi=this.ranges.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(this.ranges[mid][1]+.1<start)lo=mid+1;
      else hi=mid;
    }
    let after=lo;
    while(after<this.ranges.length && this.ranges[after][0]<=end+.1){
      start=Math.min(start,this.ranges[after][0]);
      end=Math.max(end,this.ranges[after][1]);
      after++;
    }
    this.ranges.splice(lo,after-lo,[start,end]);
    return true;
  }

  get digest(){return crypto.createHash('sha256').update(JSON.stringify([this.ranges,[...this.heardEpochs]])).digest('hex');}
}
