import test from 'node:test'
import assert from 'node:assert/strict'
import {createConnectorEngine,connectorOperationHash,validateConnectorOperation} from '../engine/runtime/connectors.mjs'

const url='http://127.0.0.1:4567/mcp'
const catalog={connector:'mcp',method:'tools/list',server:'local',transport:{url},id:'catalog'}
const ssh={connector:'ssh',bridgeUrl:url,host:'lab',remoteCommand:'hostname',id:'probe'}
function fixture(op){
  const operation=validateConnectorOperation(structuredClone(op))
  const role='reader',operationHash=connectorOperationHash(role,operation)
  const calls=[]
  const fetch=async (address,request)=>{
    assert.equal(address,url)
    assert.equal(request.redirect,'error')
    const {id,method,params}=JSON.parse(request.body)
    calls.push(method)
    if(id===1)return Response.json({id,result:{protocolVersion:'2025-03-26'}},{headers:{'mcp-session-id':'local'}})
    assert.equal(request.headers['mcp-session-id'],'local')
    if(!id)return new Response(null,{status:202})
    if(method==='tools/call'){
      assert.deepEqual(params,{name:'execute_command',arguments:{target:'lab',command:'hostname',use_sudo:false,timeout_sec:3}})
      return Response.json({id,result:{structuredContent:{ok:true,exit_code:0,...params.arguments,stdout:'testhost'}}})
    }
    const result={tools:[{name:'not-disclosed'}]}
    return new Response('data: '+JSON.stringify({id,result})+'\r\n\r\n',{headers:{'content-type':'text/event-stream'}})
  }
  const engine=createConnectorEngine({role,adapters:{fetch},grants:[{role,operation,operationHash,approved:true}]})
  return {calls,engine}
}
test('loopback catalog returns counts only and rejects arbitrary inputs',async()=>{
  const {calls,engine}=fixture(catalog)
  await assert.rejects(engine.invoke('catalog',{command:'x'}))
  assert.deepEqual(await engine.invoke('catalog'),{tools:1,more:false})
  assert.deepEqual(calls,['initialize','notifications/initialized','tools/list'])
  assert.throws(()=>validateConnectorOperation({...catalog,method:'tools/call'}))
})
test('bridge uses exact approved SSH arguments',async()=>{
  const {engine}=fixture(ssh)
  await assert.rejects(engine.invoke('probe',{host:'other'}))
  assert.equal((await engine.invoke('probe')).stdout,'testhost')
  for(const bad of ['https://example.org/mcp',url+'?x=1',url+'/../other']){
    assert.throws(()=>validateConnectorOperation({...ssh,bridgeUrl:bad}))
    assert.throws(()=>validateConnectorOperation({...catalog,transport:{url:bad}}))
  }
})
