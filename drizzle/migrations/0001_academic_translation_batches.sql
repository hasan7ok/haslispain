CREATE TABLE public.academic_translation_batches (
 user_id uuid NOT NULL,
 batch_key text NOT NULL,
 status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','complete','failed','unknown','blocked')),
 result jsonb,
 error_code text,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT now() + interval '1 hour',
 PRIMARY KEY (user_id,batch_key)
);
GRANT SELECT, DELETE ON public.academic_translation_batches TO authenticated;
GRANT ALL ON public.academic_translation_batches TO service_role;
ALTER TABLE public.academic_translation_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Own unexpired translation batches" ON public.academic_translation_batches FOR SELECT TO authenticated USING ((select auth.uid()) = user_id AND expires_at > now());
CREATE POLICY "Delete own finished translation batches" ON public.academic_translation_batches FOR DELETE TO authenticated USING ((select auth.uid()) = user_id AND status <> 'processing');
CREATE INDEX academic_translation_expiry ON public.academic_translation_batches(expires_at);
CREATE FUNCTION public.claim_academic_translation(p_user uuid, p_key text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.academic_translation_batches;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 SELECT * INTO r FROM public.academic_translation_batches WHERE user_id=p_user AND batch_key=p_key;
 IF FOUND THEN RETURN jsonb_build_object('claimed',false,'status',r.status,'result',CASE WHEN r.expires_at > now() THEN r.result ELSE NULL END,'code',r.error_code); END IF;
 IF EXISTS (SELECT 1 FROM public.academic_translation_batches WHERE user_id=p_user AND status='blocked' AND expires_at>now()) THEN RETURN jsonb_build_object('claimed',false,'status','blocked'); END IF;
 IF EXISTS (SELECT 1 FROM public.academic_translation_batches WHERE user_id=p_user AND status='processing' AND expires_at>now()) THEN RETURN jsonb_build_object('claimed',false,'status','busy'); END IF;
 INSERT INTO public.academic_translation_batches(user_id,batch_key) VALUES(p_user,p_key);
 RETURN jsonb_build_object('claimed',true);
END $$;
REVOKE ALL ON FUNCTION public.claim_academic_translation(uuid,text) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_academic_translation(uuid,text) TO service_role;
CREATE EXTENSION IF NOT EXISTS pg_cron;
SELECT cron.schedule('academic-translation-expiry','0 * * * *', $cron$ DELETE FROM public.academic_translation_batches WHERE expires_at < now(); $cron$);