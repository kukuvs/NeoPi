import {isDeepStrictEqual as same} from 'node:util'

const reviewTitle=title=>/^\[review\]/i.test(title)
const roleKey=role=>role.trim().toLowerCase()

// The caller passes the graph and *the same* branch validated by native readJournal.
// Select its opening, including owner switches. Other objectives may reuse task IDs.
function objectiveEvents(graph,branch){
  const events=[]
  let active=false
  for(const entry of branch){
    if(entry.type!=='custom'||entry.customType!=='pi-subagents.task-graph')continue
    const e=entry.data.event
    if(e.action==='open')active=e.objective===graph.objective&&same(e.origin,graph.origin)
    if(e.action==='owner'&&e.objective)active=events.length>0&&e.objective===graph.objective
    if(active)events.push({...e,journalTime:Date.parse(entry.timestamp)})
  }
  return events
}

// Native review records update(artifact) -> evidence -> accept. The first step
// advances revision, even though no inputs, requirements or assignee changed.
// Only bridge that one observed transition, never an arbitrary prior revision.
function trace(events,t,a,settled){
  let title,dispatch=0,started=false,complete=false,bound=false,accepted=false,artifact
  let start,end,time
  for(const [position,e] of events.entries()){
    if((e.action==='open'||e.action==='create')&&e.packet.id===t.id)title=e.packet.title
    if(e.action==='dispatch'&&++dispatch===a.binding.dispatch){
      if(!title||reviewTitle(title)!==reviewTitle(t.title))return false
      started=true
      start=position
      time=e.journalTime
    }
    if(!started)continue
    if(e.action==='settle'&&e.dispatch===a.binding.dispatch){
      complete=same(e.slots[a.binding.index],settled)
      end=position
    }
    if(e.id!==t.id)continue
    if(e.action==='owner'&&e.operation==='reparent')return false
    if(e.action==='update'){
      if(e.title)title=e.title
      if(reviewTitle(title)!==reviewTitle(t.title)||e.addDependencies||e.addCriteria||e.makeRequired||e.state)return false
      if(e.artifact&&e.artifact!==artifact){
        if(!complete||bound||e.artifact!==t.artifact)return false
        artifact=e.artifact
        bound=true
      }
    }
    if(e.action==='accept')accepted=complete&&e.taskRevision===t.revision&&e.artifact===t.artifact&&same(e.evidence,t.acceptance.evidence)
  }
  if(accepted&&title===t.title&&complete&&(a.taskRevision===t.revision||bound&&a.taskRevision+1===t.revision))
    return {start,end,time}
  return false
}

export function reviewer(graph,writers=[],branch,outputs=[]){
  try{
    if(!graph||graph.cancelled||graph.paused||!Array.isArray(writers))return false
    const denied=new Set(writers.map(roleKey))
    const events=branch===undefined?null:objectiveEvents(graph,branch)
    const authors=new Set(), reviewers=[]
    let lastSettlement=-1
    for(const t of graph.tasks){
      if(!t.artifact||t.state||t.acceptance?.revision!==t.revision||t.acceptance.artifact!==t.artifact)continue
      const isReview=reviewTitle(t.title)
      const roles=new Set()
      const completed=[]
      for(const a of t.attempts){
        if(!a.binding||a.withdrawn||!a.role)continue
        const {dispatch,index}=a.binding
        const d=graph.dispatches[dispatch-1],s=d?.settlement?.[index],result=d?.result?.[index]
        if(s?.outcome!=='completed'||!s.receipt||result?.notStarted||s.receipt!==result?.receipt)continue
        if(graph.origin&&d.session!==graph.origin.session)continue
        if(d.slots&&(d.slots[index]?.role!==a.role||d.slots[index]?.owner!==a.owner))continue
        const span=events?trace(events,t,a,s):a.taskRevision===t.revision&&{start:dispatch,end:dispatch}
        if(!span)continue
        const role=roleKey(a.role)
        if(role){
          roles.add(role)
          completed.push({role,...span})
        }
      }
      if(isReview){
        // A shared review packet cannot attribute the accepted result to
        // just one of several different completed roles.
        if(roles.size===1)reviewers.push(...completed)
      }else for(const {role,end} of completed){
        authors.add(role)
        lastSettlement=Math.max(lastSettlement,end)
      }
    }
    // A parallel computation can agree with the author without ever seeing the
    // delivered revision. Review must start after the final contributor settles.
    // A later write (even identical bytes) also invalidates an earlier review.
    return authors.size>0&&reviewers.some(({role,start,time})=>
      !denied.has(role)&&!authors.has(role)&&start>lastSettlement&&
      outputs.every(o=>authors.has(roleKey(o.writer))&&Number.isSafeInteger(o.writtenAt)&&time>o.writtenAt))
  }catch{return false}
}
