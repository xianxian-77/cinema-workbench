import {parentPort,workerData} from 'node:worker_threads';
import {DatabaseSync} from 'node:sqlite';

const database=new DatabaseSync(workerData.filename);

function reply(id,work){
  try{parentPort.postMessage({id,result:work()});}
  catch(error){parentPort.postMessage({id,error:error instanceof Error?error.message:String(error)});}
}

parentPort.on('message',message=>{
  if(message.operation==='get'){
    reply(message.id,()=>{
      const row=database.prepare('SELECT payload FROM records WHERE kind=? AND id=?').get(message.kind,message.rowId);
      return row?JSON.parse(row.payload):undefined;
    });
    return;
  }
  if(message.operation==='query'){
    reply(message.id,()=>database.prepare(message.sql).all(...message.params));
  }
});
