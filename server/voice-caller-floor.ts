// Honor explicit requests to finish an explanation. This steers conversation;
// it never authorizes tools, changes transcripts, or gates microphone audio.
export class VoiceCallerFloor {
  private text='';
  holding=false;
  private releasePending=false;
  observe(delta:string):'hold'|undefined {
    this.text=(this.text+delta).slice(-1600).replace(/’/g,"'");
    const last=(pattern:RegExp)=>[...this.text.matchAll(pattern)].at(-1)?.index??-1;
    const hold=last(/我(?:还|仍)(?:没有|没)说完|请(?:先)?(?:让我|听我)(?:把话|完整)?说完|i (?:haven't finished|have not finished|am not done)|i'm not done|please listen(?: to .{0,80}?)? (?:until i (?:finish|am done)|before replying)/gi);
    const release=last(/我(?:现在)?(?:已经|已)?说完了|现在我的话说完|(?:i have|i've|i am|i'm) (?:finished|done)|my final request|请(?:你)?只(?:说|回答)|please (?:say|answer) (?:only|now)|你可以(?:回答|接着说)|轮到你|你觉得呢|你怎么看|what do you think|your turn|you can answer|that's all/gi);
    if(hold>release){this.releasePending=false;if(!this.holding){this.holding=true;return 'hold';}}
    else if(release>hold&&this.holding)this.releasePending=true;
  }
  settle(quiet:boolean) {
    if(!quiet||!this.holding||!this.releasePending)return false;
    this.holding=false;this.releasePending=false;return true;
  }
}
