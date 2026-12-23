import {readFileSync} from 'node:fs'
export const memoryEditorPrompt=readFileSync(new URL('../agents/memory-editor/INSTRUCTIONS.md',import.meta.url),'utf8').trim()
