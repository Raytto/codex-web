import {createHash} from 'node:crypto';
import {MAX_VOICE_EDIT_CLIPS} from './voice-edit.js';
import fs from 'node:fs';
import path from 'node:path';
import type { Request,RequestHandler } from 'express';
import multer from 'multer';
import {safeUploadName} from './paths.js';
import {UploadCapacity,UploadCapacityError,type UploadLease} from './upload-capacity.js';

type Receiver = { lease: UploadLease; stored: number };

/** Reserve the multipart request once, including all files. Quota and
 * attachment limits remain attached to the actual accepted file rows. */
export function attachmentUpload(capacity:UploadCapacity,directory:(req:Request)=>string,maxFileBytes:number,voiceEdit=false):RequestHandler {
  const pending=new WeakMap<Request,Receiver>();
  function acquire(req:Request):Receiver {
    const current=pending.get(req);if(current)return current;
    const bytes=Number(req.headers['content-length']??0);
    const state:Receiver={stored:0,lease:undefined!};
    try{state.lease=capacity.begin('multipart',bytes,()=>state.stored);}
    catch(e){
      // The HTTP framing and text fields do not reach disk. An exact-fit
      // request can still succeed by claiming its measured file bytes.
      if(!(e instanceof UploadCapacityError) || e.code!=='DISK_WATERMARK' || !bytes)throw e;
      state.lease=capacity.begin('multipart',0,()=>state.stored);
    }
    pending.set(req,state);return state;
  }
  const storage:multer.StorageEngine={
    _handleFile(req,file,callback){
      void (async()=>{
        const destination=directory(req),filename=safeUploadName(file.originalname).diskName;
        const state=acquire(req),target=path.join(destination,filename);
        const handle=await fs.promises.open(target,'wx');
        file.path=target;
        const digest=voiceEdit || req.path.endsWith('/messages') ? createHash('sha256') : null;
        let size=0;
        try{
          if(req.aborted || file.stream.destroyed)throw Error('upload_aborted');
          for await(const chunk of file.stream.iterator({destroyOnReturn:false})){
            const data=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
            digest?.update(data);
            state.lease.beforeWrite(data.length);
            for(let offset=0;offset<data.length;){
              const {bytesWritten}=await handle.write(data,offset,data.length-offset);
              if(!bytesWritten)throw Error('upload_write_stalled');
              size+=bytesWritten;state.stored+=bytesWritten;offset+=bytesWritten;
            }
          }
          await handle.close();
          return {destination,filename,path:target,size,sha256:digest?.digest('hex')};
        }catch(e){
          await handle.close().catch(()=>undefined);
          await fs.promises.rm(target,{force:true}).catch(()=>undefined);
          throw e;
        }
      })().then(info=>callback(null,info),error=>{
        // Multer handles stream errors itself. A failed admission still
        // needs to drain the body before handing the error to Express.
        if(!file.stream.errored){file.stream.resume();callback(error);}
      });
    },
    _removeFile(_req,file,callback){fs.rm(file.path,{force:true},callback);},
  };
  // Reader sends include message, quote, voice IDs, model, reasoning and
  // composer fields. Keep field limits separate from the file-count bound.
  const count=voiceEdit ? 12 + MAX_VOICE_EDIT_CLIPS : 12;
  const receive=multer({storage,limits:{files:count,fields:voiceEdit ? 9 : 8,fileSize:maxFileBytes}}).array('files',count);
  return (req,res,next)=>{
    const close=()=>{pending.get(req)?.lease.finish();pending.delete(req);};
    res.once('close',close);
    receive(req,res,error=>{close();res.removeListener('close',close);next(error);});
  };
}
