import fs from 'node:fs'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {compact} from './resolve.mjs'

export const home=resolve(import.meta.dirname,'..')
export const read=file=>JSON.parse(fs.readFileSync(file,'utf8'))
const policies=read(join(home,'core/policies.json'))
const procedures=read(join(home,'core/procedures.json'))
assert(policies.version===1&&procedures.version===1)

const allowedActions=new Set(['infer'])
export function authorize({role,action,target,rules,includeProcedures=true,scopes=['core']}={}) {
  assert(typeof role==='string'&&/^[a-z][a-z0-9-]*$/.test(role),'Invalid role')
  assert(allowedActions.has(action)&&target==='provided-data','Only inference on supplied data')
  const selected=rules??policies.defaultRules
  assert(Array.isArray(selected),'Invalid role policy')
  assert(Array.isArray(scopes)&&scopes.every(x=>typeof x==='string'&&/^[a-z][a-z0-9-]*$/.test(x)),'Invalid policy scopes')
  const ids=['base',...selected]
  const parts=ids.map(id=>policies.rules[id])
  assert(parts.every(x=>typeof x==='string'&&x.length),'Missing mandatory rule')
  const prompt=[compact([...new Set(['core',...scopes])],includeProcedures),...parts].join('\n')
  return {prompt,rules:ids,hash:createHash('sha256').update(prompt).digest('hex')}
}

function validate(value,schema,path='$') {
  assert(schema&&typeof schema==='object'&&!Array.isArray(schema),'Invalid output schema')
  const type=schema.type
  if(type==='object'){
    assert(value!==null&&typeof value==='object'&&!Array.isArray(value),`Expected object at ${path}`)
    for(const key of schema.required??[])assert(Object.hasOwn(value,key),`Missing ${path}.${key}`)
    const properties=schema.properties??{}
    for(const [key,item] of Object.entries(value)){
      assert(Object.hasOwn(properties,key)||schema.additionalProperties!==false,`Unexpected ${path}.${key}`)
      if(Object.hasOwn(properties,key))validate(item,properties[key],`${path}.${key}`)
    }
  }else if(type==='array'){
    assert(Array.isArray(value),`Expected array at ${path}`)
    if(schema.minItems!==undefined)assert(value.length>=schema.minItems,`Too few items at ${path}`)
    if(schema.maxItems!==undefined)assert(value.length<=schema.maxItems,`Too many items at ${path}`)
    if(schema.items) value.forEach((item,i)=>validate(item,schema.items,`${path}[${i}]`))
  }else if(type==='string'){
    assert(typeof value==='string',`Expected string at ${path}`)
    if(schema.minLength!==undefined)assert(value.length>=schema.minLength,`String too short at ${path}`)
    if(schema.maxLength!==undefined)assert(value.length<=schema.maxLength,`String too long at ${path}`)
  }else if(type==='number') assert(typeof value==='number'&&Number.isFinite(value),`Expected finite number at ${path}`)
  else if(type==='integer') assert(Number.isSafeInteger(value),`Expected integer at ${path}`)
  else if(type==='boolean') assert(typeof value==='boolean',`Expected boolean at ${path}`)
  else if(type==='null') assert(value===null,`Expected null at ${path}`)
  else assert(false,`Unsupported schema type at ${path}`)
  if(schema.enum)assert(schema.enum.some(x=>Object.is(x,value)),`Value outside enum at ${path}`)
}

function procedureShape(procedure) {
  assert(procedure&&typeof procedure==='object'&&Array.isArray(procedure.steps)&&procedure.steps.length>0,'Invalid procedure')
  assert(procedure.steps.length<=32,'Procedure is too long')
  for(const step of procedure.steps){
    assert(step&&typeof step==='object'&&typeof step.role==='string','Invalid procedure step')
    assert(step.from==='input'||step.from==='context','Invalid step source')
    if(step.from==='context')assert(typeof step.key==='string'&&/^[a-z][a-zA-Z0-9_-]{0,63}$/.test(step.key),'Invalid context key')
    assert(typeof step.saveAs==='string'&&/^[a-z][a-zA-Z0-9_-]{0,63}$/.test(step.saveAs),'Invalid output key')
    assert(step.outputSchema&&typeof step.outputSchema==='object','Missing output schema')
  }
}

/**
 * Execute a caller-supplied sequence. Each result is checked against its
 * declared JSON schema before it can become context for a later step.
 */
export async function runProcedure(procedure,input,run) {
  procedureShape(procedure)
  assert(typeof run==='function','Missing step runner')
  const context={}
  for(const step of procedure.steps){
    const value=step.from==='input'?input:context[step.key]
    if(step.from==='context')assert(Object.hasOwn(context,step.key),'Unknown context input')
    const binding=authorize({role:step.role,action:step.action??'infer',target:step.target??'provided-data',rules:step.rules})
    const result=await run(step.role,structuredClone(value),binding)
    validate(result,step.outputSchema)
    assert(!Object.hasOwn(context,step.saveAs),'Duplicate output key')
    context[step.saveAs]=structuredClone(result)
  }
  return context
}

export {validate as validateOutputSchema}
export const procedureSchemaVersion=procedures.schemaVersion
