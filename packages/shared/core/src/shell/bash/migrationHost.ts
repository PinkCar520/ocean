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
