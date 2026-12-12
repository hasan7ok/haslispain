CREATE OR REPLACE FUNCTION public.award_nft(p_unlock_condition text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_user uuid; v_nft uuid;
BEGIN
 v_user := auth.uid();
 IF v_user IS NULL OR p_unlock_condition <> 'signup' THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE user_id=v_user AND quiz_completed=true) THEN RETURN false; END IF;
 SELECT id INTO v_nft FROM public.nft_collections WHERE unlock_condition='signup' LIMIT 1;
 IF v_nft IS NULL THEN RETURN false; END IF;
 INSERT INTO public.user_nfts(user_id,nft_id) VALUES(v_user,v_nft) ON CONFLICT DO NOTHING;
 RETURN true;
END $$;
REVOKE EXECUTE ON FUNCTION public.award_nft(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.award_nft(text) TO authenticated,service_role;