// A fast caption can confirm a render-thread candidate or reopen buffered
// acknowledgment audio. Late captions never clear a fresh answer.
export class VoiceBargeIn {
  private at=0;
  private text='';
  private pending=false;
  private released=false;
  begin(now=Date.now()){this.at=now;this.text='';this.pending=true;this.released=false;}
  clear(){this.pending=false;this.text='';}
  private acknowledgment(prefix=false){
    const text=this.text.toLowerCase().replace(/[\s,.!?，。！？、…—-]/g,'');
    const cues=['mmhmm','mmhm','mhm','hmm','uhhuh','yeah','yes','right','okay','ok'];
    return !text||(text.length<=20&&(/^[嗯哼啊哦噢唔对好是的]+$/u.test(text)||/^[mh]+$/.test(text)||cues.some(c=>prefix?c.startsWith(text):c===text)));
  }
  observe(delta:string,now=Date.now()) {
    if(!this.pending||now-this.at>2400){this.pending=false;return false;}
    this.text=(this.text+delta).slice(-200);
    if(this.acknowledgment(true))return false;
    this.pending=false;return true;
  }
  takeAcknowledgment(){
    if(this.pending&&!this.released&&this.text.trim()&&this.acknowledgment()){this.released=true;return true;}
    return false;
  }
  static acknowledgment(text:string){const b=new VoiceBargeIn();b.begin();b.text=text;return !!text.trim()&&b.acknowledgment();}
}
