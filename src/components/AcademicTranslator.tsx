import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileText, Upload, X, Languages, Download, ShieldCheck, Loader2, RotateCcw, CheckCircle2, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Progress } from '@/components/ui/progress';
import { parseDocument, detectKind, MAX_FILE_BYTES } from '@/lib/docTranslator/extract';
import { batchSegments, joinTranslations, segmentsOf, verifyCoverage, type ParsedDoc, type Segment } from '@/lib/docTranslator/types';
import { translatorAvailability, translateBatch, type BatchResult, type BatchResponse } from '@/lib/docTranslator/client';
import { downloadBlob, exportDocx, exportPdf } from '@/lib/docTranslator/export';

const languages=[['ar','العربية'],['en','الإنجليزية'],['es','الإسبانية'],['fr','الفرنسية'],['de','الألمانية'],['tr','التركية']];
type Phase='idle'|'reading'|'prepared'|'translating'|'failed'|'ready';
export default function AcademicTranslator() {
  const input=useRef<HTMLInputElement>(null);
  const active=useRef(false);
  const revision=useRef(0);
  const job=useRef<{batches:Segment[][];next:number;raw:Map<string,string>;glossary:BatchResult['glossary']}|null>(null);
  const [file,setFile]=useState<File|null>(null);
  const [doc,setDoc]=useState<ParsedDoc|null>(null);
  const [target,setTarget]=useState('ar');
  const [phase,setPhase]=useState<Phase>('idle');
  const [progress,setProgress]=useState(0);
  const [error,setError]=useState('');
  const [dragging,setDragging]=useState(false);
  const [exporting,setExporting]=useState('');
  const [translations,setTranslations]=useState(new Map<string,string>());
  const [retryState,setRetryState]=useState(false);
  const availability=useQuery({queryKey:['academic-translator-availability'],queryFn:translatorAvailability,retry:false,staleTime:60000});
  const available=availability.data===true;
  useEffect(()=>()=>{revision.current++;},[]);
  const busy=phase==='reading'||phase==='translating'||Boolean(exporting);
  const reset=()=>{
    revision.current++;job.current=null;setFile(null);setDoc(null);setPhase('idle');setProgress(0);setError('');setTranslations(new Map());setRetryState(false);
    if(input.current)input.current.value='';
  };
  const choose=async(selected:File|undefined)=>{
    if(!selected||active.current||busy)return;
    reset();const rev=revision.current;
    if(!detectKind(selected)){setError('اختر ملف PDF أو DOCX أو PPTX.');return;}
    if(!selected.size||selected.size>MAX_FILE_BYTES){setError('الملف فارغ أو حجمه يتجاوز 20 ميغابايت.');return;}
    setFile(selected);setPhase('reading');
    try {
      const parsed=await parseDocument(selected,p=>{if(rev===revision.current)setProgress(Math.round(p*100));});
      if(rev!==revision.current)return;
      const segs=segmentsOf(parsed.blocks);if(!segs.length)throw new Error('لم يُعثر على نص قابل للترجمة.');
      batchSegments(segs); // Preflight oversized unbroken sentences before any API use.
      setDoc(parsed);setPhase('prepared');setProgress(0);
    } catch(e){if(rev===revision.current){setError(e instanceof Error?e.message:'تعذرت قراءة الملف.');setPhase('failed');}}
  };
  const run=async()=>{
    if(!doc||!available||active.current)return;
    active.current=true;setError('');setPhase('translating');
    if(!job.current)job.current={batches:batchSegments(segmentsOf(doc.blocks)),next:0,raw:new Map(),glossary:[]};
    const state=job.current;
    try {
      for(;state.next<state.batches.length;state.next++) {
        const batch=state.batches[state.next];
        const context=state.next?state.batches[state.next-1].map(s=>s.text).join('\n').slice(-1500):'';
        let result: BatchResponse;
        if(retryState) {
          result=await translateBatch(batch,target,state.glossary,context,'status');
          if(result.status==='failed')result=await translateBatch(batch,target,state.glossary,context,'retry');
          else if(result.status==='not_started')result=await translateBatch(batch,target,state.glossary,context);
        } else result=await translateBatch(batch,target,state.glossary,context);
        if(result.status!=='complete'||!result.result)throw new Error(result.error ?? (result.status==='processing'||result.status==='busy'?'الدفعة ما زالت قيد التنفيذ؛ افحص حالتها لاحقاً دون تكرار الطلب.':result.status==='blocked'?'الخدمة متوقفة لهذه العملية؛ يلزم معالجة سبب الإيقاف أولاً.':'نتيجة الدفعة غير مؤكدة؛ لا يُعاد إرسالها تلقائياً.'));
        const map=new Map(result.result.translations.map(t=>[t.id,t.translation]));
        if(batch.some(s=>!map.get(s.id)?.trim())||map.size!==batch.length)throw new Error('الدفعة ناقصة؛ لم يُعتمد الملف.');
        map.forEach((v,k)=>state.raw.set(k,v));
        const terms=new Map(state.glossary.map(g=>[g.term,g.translation]));
        result.result.glossary.forEach(g=>{if(!terms.has(g.term))terms.set(g.term,g.translation);});
        state.glossary=Array.from(terms,([term,translation])=>({term,translation})).slice(-120);
        setProgress(Math.round(((state.next+1)/state.batches.length)*95));
      }
      const joined=joinTranslations(state.raw);verifyCoverage(doc,joined);setTranslations(joined);setProgress(100);setPhase('ready');setRetryState(false);
    } catch(e){setError(e instanceof Error?e.message:'تعذرت الترجمة.');setPhase('failed');setRetryState(true);}
    finally {active.current=false;}
  };
  const download=async(format:'docx'|'pdf')=>{
    if(!doc||phase!=='ready'||exporting)return;
    setExporting(format);setError('');
    try {const blob=format==='docx'?await exportDocx(doc,translations,target):await exportPdf(doc,translations,target);downloadBlob(blob,`${doc.name}-${target}-bilingual.${format}`);}
    catch(e){setError(e instanceof Error?e.message:'تعذر إنشاء الملف؛ الترجمة محفوظة في هذه الجلسة.');}
    finally {setExporting('');}
  };
  const preview=doc?segmentsOf(doc.blocks).slice(0,3):[];
  return <section dir="rtl" className="px-3 pb-8 space-y-5 font-body" aria-label="ترجمة الملفات الذكية">
    <div className="flex items-center gap-3"><Languages className="text-primary shrink-0"/><div><h2 className="text-lg font-semibold text-foreground">ترجمة الملفات الذكية</h2><p className="text-sm text-muted-foreground">مستند أكاديمي ثنائي اللغة</p></div></div>
    {!available && <div role="status" className="border border-border bg-secondary/40 p-4 rounded-md text-sm leading-7">
      <strong className="text-foreground">{availability.isPending?'جارٍ التحقق من توفر الترجمة…':availability.isError?'تعذر التحقق من خدمة الترجمة.':'الترجمة غير مفعّلة حالياً'}</strong>
      <p className="text-muted-foreground">يمكن فحص الملف، لكن لن تبدأ ترجمته أو يُستهلك أي رصيد دون موافقة صاحب الموقع؛ لم يُفعّل بديل مجاني.</p>
    </div>}
    <input ref={input} id="academic-file" type="file" accept=".pdf,.docx,.pptx" className="sr-only" disabled={busy} onChange={e=>void choose(e.target.files?.[0])}/>
    <div className={`border-2 border-dashed rounded-md p-6 sm:p-9 text-center transition-colors ${dragging?'border-primary bg-primary/10':'border-border bg-card/40'}`} onDragOver={e=>{e.preventDefault();if(!busy)setDragging(true);}} onDragLeave={()=>setDragging(false)} onDrop={e=>{e.preventDefault();setDragging(false);if(!busy)void choose(e.dataTransfer.files[0]);}}>
      <Upload className="mx-auto mb-3 text-primary" size={28}/><p className="text-foreground font-medium mb-2">اسحب الملف هنا</p>
      <Button variant="outline" disabled={busy} onClick={()=>input.current?.click()}><Upload/>اختيار ملف</Button>
      <p className="text-xs text-muted-foreground mt-3" dir="ltr">PDF · DOCX · PPTX · 20 MB</p>
    </div>
    {file && <div className="flex items-center gap-3 border-b border-border pb-4"><FileText className="text-primary shrink-0"/><div className="min-w-0 flex-1"><p className="font-medium break-all text-sm" dir="auto">{file.name}</p><p className="text-xs text-muted-foreground" dir="ltr">{(file.size/1024/1024).toFixed(2)} MB · {detectKind(file)?.toUpperCase()}</p></div><Button variant="ghost" size="icon" aria-label="إزالة الملف" disabled={busy} onClick={reset}><X/></Button></div>}
    <div className="flex flex-col sm:flex-row gap-3 sm:items-end"><div className="flex-1 min-w-0"><label className="block text-sm mb-2" htmlFor="translation-language">لغة الترجمة</label><Select value={target} onValueChange={setTarget} disabled={busy||Boolean(job.current)}><SelectTrigger id="translation-language"><SelectValue/></SelectTrigger><SelectContent>{languages.map(([code,label])=><SelectItem key={code} value={code}>{label}</SelectItem>)}</SelectContent></Select></div><Button disabled={!available||!doc||busy||phase==='ready'} onClick={()=>void run()}>{busy?<Loader2 className="animate-spin"/>:retryState?<RotateCcw/>:<Languages/>}{retryState?'فحص الحالة واستكمال':'بدء الترجمة'}</Button></div>
    {doc && <p className="text-sm text-muted-foreground">{segmentsOf(doc.blocks).length} أجزاء نصية · {doc.blocks.filter(b=>b.kind==='image').length} صور · {doc.blocks.filter(b=>b.kind==='table').length} جداول</p>}
    {(phase==='reading'||phase==='translating'||phase==='ready')&&<div role="status" aria-live="polite"><div className="flex justify-between text-sm mb-2"><span>{phase==='reading'?'استخراج المحتوى':phase==='ready'?'اكتملت الترجمة وفحص الأجزاء':'ترجمة الدفعات'}</span><span>{progress}%</span></div><Progress value={progress}/></div>}
    {error&&<div role="alert" className="flex gap-2 text-destructive text-sm leading-6"><AlertTriangle className="shrink-0" size={18}/><p>{error}</p></div>}
    {doc?.warnings.length ? <details className="border-b border-border pb-4 text-sm" open><summary className="cursor-pointer font-medium text-foreground">حدود تنسيق هذا الملف</summary><ul className="mt-2 space-y-2 list-disc list-inside text-muted-foreground">{doc.warnings.map(w=><li key={w}>{w}</li>)}</ul></details>:null}
    {preview.length>0&&<div className="space-y-3"><h3 className="font-semibold text-sm">{phase==='ready'?'معاينة ثنائية اللغة':'معاينة النص المستخرج — لم يُترجم بعد'}</h3>{preview.map(s=><div key={s.id} className="border-b border-border pb-3 space-y-2 text-sm leading-7"><p dir="auto" className="whitespace-pre-wrap break-words">{s.text}</p>{translations.has(s.id)&&<p dir={target==='ar'?'rtl':'ltr'} className="text-primary whitespace-pre-wrap break-words">{translations.get(s.id)}</p>}</div>)}</div>}
    {phase==='ready'&&<div className="space-y-3"><p className="flex gap-2 text-sm text-primary"><CheckCircle2 size={18}/>كل جزء أصلي له ترجمة؛ راجع دقة المصطلحات قبل الاعتماد الأكاديمي.</p><div className="flex flex-wrap gap-3"><Button onClick={()=>void download('docx')} disabled={Boolean(exporting)}>{exporting==='docx'?<Loader2 className="animate-spin"/>:<Download/>}تحميل Word</Button><Button variant="outline" onClick={()=>void download('pdf')} disabled={Boolean(exporting)}>{exporting==='pdf'?<Loader2 className="animate-spin"/>:<Download/>}تحميل PDF</Button></div><p className="text-xs text-muted-foreground">Word قابل للتعديل. PDF مصوّر للطباعة؛ النص غير قابل للبحث أو النسخ، وقد تمتد الجداول الطويلة على صفحات.</p></div>}
    <div className="flex items-start gap-2 text-xs text-muted-foreground leading-6"><ShieldCheck size={18} className="shrink-0 mt-1"/><p>الملف الأصلي يبقى في جهازك. عند تفعيل الترجمة يُرسل النص فقط، وتُحفظ النتائج الخاصة مؤقتاً حتى ساعتين ثم تُحذف بفحص ساعي. تُمسح نسخة الجلسة عند إغلاق الصفحة أو إزالة الملف. تجنب رفع بيانات مرضى أو معلومات سرية.</p></div>
  </section>;
}
