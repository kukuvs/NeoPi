import test from 'node:test'
import assert from 'node:assert/strict'
import {filterOrchestratorTools,chooseOrchestratorBaseline,currentToolsAreControllerRestricted} from '../engine/swarm/src/runtime/orchestrator-policy.ts'

test('orchestration preserves only an available exact execution tool',()=>{
 const active=['agent_catalog','neopi_exec','neopi_exec_extra','shell','neopi_connector_0123456789abcdef']
 assert.deepEqual(filterOrchestratorTools(active),['agent_catalog','neopi_exec','neopi_connector_0123456789abcdef'])
 assert.equal(currentToolsAreControllerRestricted(true,['agent_catalog','neopi_exec']),true)
 assert.deepEqual(filterOrchestratorTools(['agent_catalog']),['agent_catalog'])
 assert(chooseOrchestratorBaseline(['agent_catalog'],true,['agent_catalog','neopi_exec'],[],true).includes('neopi_exec'))
 assert(!chooseOrchestratorBaseline(['agent_catalog','neopi_exec'],true,['agent_catalog'],[],true).includes('neopi_exec'))
})
