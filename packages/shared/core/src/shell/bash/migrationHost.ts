/** Node host bindings for the migrated reference modules. */
export function memoizeOnce<T>(fn:()=>T):()=>T {
  let initialized=false,value:T;
  return ()=>{if(!initialized){value=fn();initialized=true;}return value;};
}
export function logError(error:Error):void {
  if(process.env.OCEAN_DEBUG==='1')process.stderr.write('[ocean/bash] '+error.name+'\n');
}
export function jsonStringify(value:unknown):string {
  return JSON.stringify(value)??String(value);
}

/** Local diagnostic adapter. Retain reference check identifiers without
 * transmitting command text, environment values or proprietary analytics. */
export function logEvent(event:string,metadata:Record<string,unknown>):void {
  if(process.env.OCEAN_DEBUG!=='1')return;
  const safe=Object.fromEntries(Object.entries(metadata).filter(([,value])=>typeof value==='number'||typeof value==='boolean'));
  try{process.stderr.write('[ocean/bash] '+event+' '+JSON.stringify(safe)+'\n');}
  catch{/* Diagnostics never change authorization. */}
}
