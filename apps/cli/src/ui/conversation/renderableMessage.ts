import type { ModelMessage } from 'ai';
import type { AssistantContentBlock } from './assistantContent.js';

/** Ocean-owned display boundary. The upstream types/message.ts is absent from the reference tree. */
export type RenderableMessage = {
  uuid:string; type:'user'|'assistant'; key:number;
  message?:ModelMessage; blocks?:AssistantContentBlock[];
  historical?:boolean; streaming?:boolean; prompt?:string; searchText:string;
};
