import { supabase } from '@/integrations/supabase/client';
import type { Segment } from './types';
export interface BatchResult { translations:{id:string;translation:string}[];glossary:{term:string;translation:string}[] }
export interface BatchResponse {status:string;result?:BatchResult;error?:string;code?:string}
export async function translatorAvailability() {
  const {data,error}=await supabase.functions.invoke('translate-document',{method:'GET'});
  if(error)throw new Error('تعذر التحقق من توفر خدمة الترجمة.');
  return Boolean(data?.enabled);
}
export async function translateBatch(segments:Segment[],targetLang:string,glossary:BatchResult['glossary'],context:string,action='translate'):Promise<BatchResponse> {
  const {data:{session}}=await supabase.auth.getSession();
  if(!session)throw new Error('سجّل الدخول أولاً.');
  const response=await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/translate-document`,{
    method:'POST',headers:{Authorization:`Bearer ${session.access_token}`,'Content-Type':'application/json',apikey:import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY},
    body:JSON.stringify({segments,targetLang,glossary,context,action}),
  });
  if(!response.ok) {
    const body=await response.json().catch(()=>({}));
    throw new Error(body.error ?? 'تعذر الاتصال بخدمة الترجمة.');
  }
  if(!response.headers.get('content-type')?.includes('ndjson'))return response.json();
  const reader=response.body?.getReader();if(!reader)throw new Error('استجابة غير قابلة للقراءة.');
  const decoder=new TextDecoder();let pending='';let final:BatchResponse|undefined;
  try { while(true) {
    const {value,done}=await reader.read();pending+=decoder.decode(value,{stream:!done});
    const lines=pending.split('\n');pending=lines.pop()??'';
    if(pending.length>2000000)throw new Error('استجابة الدفعة كبيرة جداً؛ افحص حالتها دون تكرار الترجمة.');
    for(const line of lines)if(line.trim()){const event:BatchResponse=JSON.parse(line);if(event.status!=='processing')final=event;}
    if(done){if(pending.trim()){const event:BatchResponse=JSON.parse(pending);if(event.status!=='processing')final=event;}break;}
  } } finally {reader.releaseLock();}
  if(!final)throw new Error('انقطع الاتصال؛ افحص حالة الدفعة قبل إعادة المحاولة.');
  return final;
}
