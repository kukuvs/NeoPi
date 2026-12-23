import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import fs from 'node:fs';
import { resolve } from 'node:path';

test('chat decoration memo refreshes when native text or width changes', async t => {
  const hook=registerHooks({
    load(url,context,nextLoad){
      if(url.startsWith('file:')&&url.endsWith('.ts'))return {format:'module',shortCircuit:true,source:stripTypeScriptTypes(fs.readFileSync(new URL(url),'utf8'),{mode:'transform'})};
      return nextLoad(url,context);
    },
    resolve(specifier,context,nextResolve){
      if(specifier==='@earendil-works/pi-tui')return {format:'module',shortCircuit:true,url:'data:text/javascript,export%20const%20truncateToWidth%3Dx%3D%3Ex%3Bexport%20const%20visibleWidth%3Dx%3D%3Ex.replace(%2F%5C%5Cx1b%5C%5B%5B0-9%3B]*m%2Fg%2C%22%22).length%3Bexport%20const%20stripTerminalSequences%3Dx%3D%3Ex.replace(%2F%5C%5Cx1b%5C%5B%5B0-9%3B]*m%2Fg%2C%22%22)%3Bexport%20const%20wrapTextWithAnsi%3D(x)%3D%3E%5Bx%5D'};
      return nextResolve(specifier,context);
    }
  });
  t.after(()=>hook.deregister());
  const {styleChat}=await import(`../engine/extensions/neopi-ui/chat.ts?scroll=${Date.now()}`);
  class UserMessageComponent {constructor(){this.timestamp=1000;this.children=[]}render(){return ['question']}}
  class AssistantMessageComponent {constructor(){this.timestamp=2000;this.lastMessage={timestamp:2000,content:[{type:'text',text:'first'}]};this.children=[]}render(width){return [this.lastMessage.content[0].text+' '.repeat(Math.max(0,width-5))]}}
  const user=new UserMessageComponent(),assistant=new AssistantMessageComponent();
  const chat={children:[user,assistant]};
  const state={enabled:true,raw:false,fold:false,sidebar:true,calls:[]};
  styleChat(chat,state);
  const first=assistant.render(50);
  assert.match(first.join('\n'),/first/);
  first[0]='caller mutation';
  assert.doesNotMatch(assistant.render(50).join('\n'),/caller mutation/);
  assistant.lastMessage={timestamp:2000,content:[{type:'text',text:'second'}]};
  const second=assistant.render(50).join('\n');
  assert.match(second,/second/);
  assert.doesNotMatch(second,/first/);
  const wider=assistant.render(70).join('\n');
  assert.notEqual(wider,second);
  const last=new AssistantMessageComponent()
  chat.children.push(last)
  state.swarm=['Active 2 Held 0 Unsettled 2']
  styleChat(chat,state)
  assert.match(last.render(70).join(''),/Ход работы/)
  assert.doesNotMatch(last.render(70).join(''),/✓ Итог/)
  state.swarm=['Active 0 Held 0 Unsettled 0']
  assert.match(last.render(70).join(''),/✓ Итог/)
});
