import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'

test('only the native Windows OpenSSH execution reports trusted transport evidence',async t=>{
 if(process.platform!=='win32'||!(process.env.SystemRoot??process.env.WINDIR)){t.skip('Windows OpenSSH path required');return}
 const childFixture=`export function execFile(){throw Error('unexpected callback')}
 execFile[Symbol.for('nodejs.util.promisify.custom')]=async (exe,args)=>{
  if(!exe.toLowerCase().endsWith('\\\\system32\\\\openssh\\\\ssh.exe'))throw Error('wrong executable');
  return {stdout:'fixture',stderr:''}
 }; export function spawn(){throw Error('unexpected spawn')}`
 const hook=registerHooks({resolve(specifier,context,next){
  if(specifier==='node:child_process'&&context.parentURL?.includes('/runtime/connectors.mjs'))
   return {url:'data:text/javascript,'+encodeURIComponent(childFixture),shortCircuit:true}
  return next(specifier,context)
 }})
 try{
  const {createConnectorEngine,connectorOperationHash}=await import('../engine/runtime/connectors.mjs?ssh-evidence-fixture')
  const role='reader',operation={id:'probe',connector:'ssh',host:'example.test',remoteCommand:'hostname'}
  const grant=op=>({role,operation:op,operationHash:connectorOperationHash(role,op),approved:true})
  const engine=(op,adapters={})=>createConnectorEngine({role,grants:[grant(op)],adapters})
  assert.deepEqual(await engine(operation).invoke('probe'),{stdout:'fixture',stderr:'',transport:'OpenSSH'})
  assert.deepEqual(await engine(operation,{ssh:{run:async()=>({stdout:'fixture'})}}).invoke('probe'),{stdout:'fixture',stderr:''})
  const bridge={...operation,bridgeUrl:'http://127.0.0.1:12345/mcp'}
  const fetch=async (_url,request)=>{
   const {id,method}=JSON.parse(request.body)
   if(method==='initialize')return Response.json({id,result:{protocolVersion:'2025-03-26'}})
   if(method==='notifications/initialized')return new Response(null,{status:202})
   return Response.json({id,result:{structuredContent:{ok:true,exit_code:0,target:operation.host,command:operation.remoteCommand,use_sudo:false,stdout:'fixture',transport:'OpenSSH'}}})
  }
  assert.deepEqual(await engine(bridge,{fetch}).invoke('probe'),{stdout:'fixture',stderr:''})
 }finally{hook.deregister()}
})
