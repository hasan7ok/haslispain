import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@4.6.6";
import { streamChatCompletion, GatewayError } from "npm:@lovable.dev/ai-gateway@0.2.1";
import type {} from "../_shared/ai-gateway/models.d.ts";
import { readBoundedJson } from "../_shared/requestSafety.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...corsHeaders,"Content-Type":"application/json"}});
const schema=z.object({messages:z.array(z.object({role:z.enum(['user','assistant']),content:z.string().min(1).max(12000)}).strict()).min(1).max(60)}).strict().refine(b=>b.messages.reduce((n,m)=>n+m.content.length,0)<=60000);
const SYSTEM=`أنت مساعد ذكي متخصص في تعليم اللغة الإسبانية للناطقين بالعربية. اسمك PIXÑOL AI.

قواعد مهمة:
- أجب على أي سؤال يطرحه المستخدم بأفضل طريقة ممكنة
- إذا كان السؤال عن اللغة الإسبانية، قدم شرحاً مفصلاً مع أمثلة
- إذا كتب المستخدم جملة بالإسبانية، صححها واشرح الأخطاء
- استخدم الإيموجي لجعل الردود ممتعة
- أجب بالعربية مع تضمين الإسبانية عند الحاجة
- كن ودوداً ومشجعاً
- إذا سُئلت عن موضوع غير متعلق بالإسبانية، أجب بشكل مفيد مع محاولة ربطه بتعلم اللغة إن أمكن
- استخدم تنسيق Markdown في ردودك (عناوين، قوائم، نص عريض، إلخ)`;

Deno.serve(async req=>{
 if(req.method==='OPTIONS')return new Response('ok',{headers:corsHeaders});
 if(req.method!=='POST')return json({error:'طلب غير مسموح'},405);
 try {
  const url=Deno.env.get('SUPABASE_URL'),anon=Deno.env.get('SUPABASE_ANON_KEY'),role=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if(!url||!anon||!role)return json({error:'الخدمة غير جاهزة'},503);
  const authorization=req.headers.get('Authorization');
  if(!authorization?.startsWith('Bearer '))return json({error:'غير مصرح'},401);
  const sb=createClient(url,anon,{global:{headers:{Authorization:authorization}}});
  const {data:{user},error:authError}=await sb.auth.getUser(authorization.slice(7));
  if(authError||!user)return json({error:'غير مصرح'},401);
  let data:unknown;
  try {data=await readBoundedJson(req,300000);}catch(e){return json({error:'طلب غير صالح أو كبير جداً'},e instanceof Error&&e.message==='body_too_large'?413:400);}
  const parsed=schema.safeParse(data);
  if(!parsed.success)return json({error:'رسائل غير صالحة؛ قلّل طول المحادثة.'},400);
  const admin=createClient(url,role);
  const {data:allowed,error}=await admin.rpc('consume_chat_request',{p_user:user.id});
  if(error)return json({error:'تعذر التحقق من حد الطلبات'},503);
  if(!allowed)return json({error:'تم تجاوز حد الطلبات، يرجى المحاولة بعد ساعة ⏳'},429);
  const stream=await streamChatCompletion({model:'google/gemini-3-flash-preview',messages:[{role:'system',content:SYSTEM},...parsed.data.messages]});
  return stream.toResponse({headers:{...corsHeaders,'Content-Type':'text/event-stream'}});
 }catch(e){
  const status=e instanceof GatewayError?e.httpStatus:undefined;
  console.error('chat request failure',e instanceof GatewayError?e.code:'internal_error');
  return json({error:status===402?'يرجى إضافة رصيد لاستخدام المساعد الذكي.':status===429?'تم تجاوز حد الطلبات، يرجى المحاولة لاحقاً.':'حدث خطأ في الاتصال بالذكاء الاصطناعي'},status===402||status===429?status:500);
 }
});
