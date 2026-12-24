// Run self-contained synchronous checks only. No host functions, file loader or OS bindings.
export async function checkScript(source){
  if(typeof source!=='string'||source.length>65536)throw Error('Invalid check size')
  const {getQuickJS}=await import('quickjs-emscripten')
  const vm=(await getQuickJS()).newContext()
  try{
    vm.runtime.setMemoryLimit(12*1024*1024)
    vm.runtime.setMaxStackSize(256*1024)
    const deadline=performance.now()+500
    vm.runtime.setInterruptHandler(()=>performance.now()>deadline)
    const result=vm.evalCode('"use strict";\n'+source+'\n;test() === true','check.js',{type:'global'})
    if(result.error){result.error.dispose();throw Error('Isolated script failed or exceeded its limit')}
    try{if(!vm.eq(result.value,vm.true))throw Error('Expected test() to return true')}
    finally{result.value.dispose()}
    return true
  }finally{vm.dispose()}
}
