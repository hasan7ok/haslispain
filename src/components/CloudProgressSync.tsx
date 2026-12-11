import { useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { mergeGameState, mergeLearningTools } from '@/lib/progressMerge';
import { accountGameKey, GAME_KEY, saveGameCache } from '@/lib/gameCache';

const parse = (raw: string | null) => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } };

/** Keeps the signed-in learner's progress in their account so it follows them across devices. */
export function CloudProgressSync({ userId }: { userId: string }) {
  const ready = useRef(false);
  const timer = useRef<number>();

  useEffect(() => {
    let cancelled=false;
    ready.current = false;
    const toolsKey = `pixnol-learning-tools:${userId}`;
    const upload = async () => {
      if(cancelled)return;
      await supabase.from('user_progress').upsert({
        user_id: userId,
        game_state: parse(localStorage.getItem(accountGameKey(userId))) ?? {},
        learning_tools: parse(localStorage.getItem(toolsKey)) ?? {},
      });
    };
    (async () => {
      const { data,error } = await supabase.from('user_progress').select('game_state, learning_tools').eq('user_id', userId).maybeSingle();
      if(cancelled||error)return;
      const game = mergeGameState(parse(localStorage.getItem(accountGameKey(userId))), (data?.game_state as Record<string, unknown>) ?? null);
      const tools = mergeLearningTools(parse(localStorage.getItem(toolsKey)), (data?.learning_tools as Record<string, unknown>) ?? null);
      if (Object.keys(game).length) saveGameCache(localStorage, JSON.stringify(game));
      if (Object.keys(tools).length) localStorage.setItem(toolsKey, JSON.stringify(tools));
      window.dispatchEvent(new Event('pixnol-game-state'));
      window.dispatchEvent(new Event('pixnol-learning-tools'));
      ready.current = true;
      await upload();
    })();
    const onChange = () => {
      if (!ready.current) return;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(upload, 1500);
    };
    window.addEventListener('pixnol-progress-changed', onChange);
    return () => { cancelled=true;ready.current=false;window.removeEventListener('pixnol-progress-changed', onChange); window.clearTimeout(timer.current); };
  }, [userId]);

  return null;
}
