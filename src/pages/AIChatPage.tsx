import { lazy, Suspense } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Header from '@/components/Header';
import AIChat from '@/components/AIChat';
import { ArrowLeft, Languages, MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
const AcademicTranslator = lazy(() => import('@/components/AcademicTranslator'));

export default function AIChatPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tool') === 'translator' ? 'translator' : 'chat';

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <Header />
      <main className="flex-1 flex flex-col container mx-auto max-w-2xl">
        <div className="px-3 pt-4">
          <Button variant="ghost" onClick={() => navigate('/')} className="flex items-center gap-2 text-muted-foreground hover:text-foreground font-body text-sm mb-2">
            <ArrowLeft size={16} /> العودة
          </Button>
          <div className="pixel-card-primary p-3 mb-3 flex items-center gap-3">
            <span className="text-2xl font-pixel text-primary" style={{ filter: 'drop-shadow(0 0 8px hsl(var(--primary) / 0.5))' }}>⚡</span>
            <div>
              <h1 className="font-pixel text-[0.65rem] text-primary">PIXÑOL AI</h1>
              <p className="text-muted-foreground font-body text-xs">مساعدك الذكي لتعلم الإسبانية</p>
            </div>
          </div>
        </div>
        <div className="flex-1 min-h-0">
          <Tabs value={tab} onValueChange={value => { const next = new URLSearchParams(params); if (value === 'translator') next.set('tool', value); else next.delete('tool'); setParams(next, { replace: true }); }} className="h-full">
            <TabsList className="mx-3 mb-4 grid grid-cols-2 h-auto" dir="rtl">
              <TabsTrigger value="chat" className="gap-2 px-2 py-3"><MessageCircle size={16} />المحادثة</TabsTrigger>
              <TabsTrigger value="translator" className="gap-2 px-2 py-3 whitespace-normal"><Languages size={16} className="shrink-0" />ترجمة الملفات الذكية</TabsTrigger>
            </TabsList>
            <TabsContent value="chat" forceMount className="data-[state=inactive]:hidden"><AIChat /></TabsContent>
            <TabsContent value="translator"><Suspense fallback={<p className="p-4 text-muted-foreground">جارٍ فتح ترجمة الملفات…</p>}><AcademicTranslator /></Suspense></TabsContent>
          </Tabs>
        </div>
      </main>
    </div>
  );
}
