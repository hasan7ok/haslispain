DROP POLICY IF EXISTS "Delete own finished translation batches" ON public.academic_translation_batches;
REVOKE DELETE ON public.academic_translation_batches FROM authenticated, anon;
CREATE OR REPLACE FUNCTION public.consume_chat_request(p_user uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.chat_rate_limits;
BEGIN
 IF p_user IS NULL THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('chat:' || p_user::text,0));
 SELECT * INTO r FROM public.chat_rate_limits WHERE user_id=p_user AND window_start > now()-interval '1 hour' ORDER BY window_start DESC LIMIT 1 FOR UPDATE;
 IF FOUND THEN
  IF r.request_count >= 20 THEN RETURN false; END IF;
  UPDATE public.chat_rate_limits SET request_count=request_count+1 WHERE id=r.id;
 ELSE
  INSERT INTO public.chat_rate_limits(user_id,request_count,window_start) VALUES(p_user,1,now());
 END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.consume_chat_request(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.consume_chat_request(uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.claim_academic_translation(p_user uuid,p_key text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r public.academic_translation_batches;
BEGIN
 IF p_user IS NULL OR p_key !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid batch identity'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 SELECT * INTO r FROM public.academic_translation_batches WHERE user_id=p_user AND batch_key=p_key;
 IF FOUND THEN RETURN jsonb_build_object('claimed',false,'status',r.status,'result',CASE WHEN r.expires_at > now() THEN r.result ELSE NULL END,'code',r.error_code); END IF;
 IF EXISTS (SELECT 1 FROM public.academic_translation_batches WHERE user_id=p_user AND status='blocked' AND expires_at>now()) THEN RETURN jsonb_build_object('claimed',false,'status','blocked'); END IF;
 IF EXISTS (SELECT 1 FROM public.academic_translation_batches WHERE user_id=p_user AND status='processing' AND expires_at>now()) THEN RETURN jsonb_build_object('claimed',false,'status','busy'); END IF;
 IF (SELECT count(*) FROM public.academic_translation_batches WHERE user_id=p_user AND created_at>now()-interval '1 hour') >= 60 THEN RETURN jsonb_build_object('claimed',false,'status','blocked','code','hourly_limit'); END IF;
 INSERT INTO public.academic_translation_batches(user_id,batch_key) VALUES(p_user,p_key);
 RETURN jsonb_build_object('claimed',true);
END $$;
REVOKE ALL ON FUNCTION public.claim_academic_translation(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_academic_translation(uuid,text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.award_nft(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.award_nft(text) TO authenticated,service_role;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC,anon,authenticated;
REVOKE EXECUTE ON FUNCTION public.update_updated_at_column() FROM PUBLIC,anon,authenticated;
DO $$ BEGIN
 IF has_function_privilege('authenticated','public.consume_chat_request(uuid)','EXECUTE') OR has_function_privilege('anon','public.claim_academic_translation(uuid,text)','EXECUTE') OR has_table_privilege('authenticated','public.academic_translation_batches','DELETE') THEN RAISE EXCEPTION 'Internal permissions are not locked'; END IF;
END $$;