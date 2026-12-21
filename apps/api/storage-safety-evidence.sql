-- Apply as the Supabase project administrator after migration 021.
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES ('safety-evidence','safety-evidence',false,5242908,ARRAY['application/octet-stream'])
ON CONFLICT (id) DO UPDATE SET public=false,file_size_limit=EXCLUDED.file_size_limit,allowed_mime_types=EXCLUDED.allowed_mime_types;
CREATE OR REPLACE FUNCTION public.ridensync_evidence_access(object_name text,operation text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS (
   SELECT 1 FROM safarsathi.safety_report_evidence e
   JOIN safarsathi.managed_accounts a ON a.id=auth.uid() AND a.state='active'
   WHERE e.actor_id::text||'/'||e.id::text=object_name AND (
     (operation='upload' AND e.state='uploading' AND e.actor_id=a.id)
     OR (operation='remove' AND e.state='removing' AND e.actor_id=a.id)
     OR (operation='read' AND (
       e.actor_id=a.id OR (e.state='ready' AND (
         (a.owner_email IS NOT NULL AND lower(auth.jwt()->>'email')=a.owner_email)
         OR (auth.jwt()->>'aal'='aal2' AND EXISTS (
           SELECT 1 FROM safarsathi.platform_roles r WHERE r.account_id=a.id AND r.role='safety_reviewer'
         ))
       ))
     ))
   )
 );
$$;
REVOKE ALL ON FUNCTION public.ridensync_evidence_access(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ridensync_evidence_access(text,text) TO authenticated;
DROP POLICY IF EXISTS ridensync_evidence_upload ON storage.objects;
DROP POLICY IF EXISTS ridensync_evidence_read ON storage.objects;
DROP POLICY IF EXISTS ridensync_evidence_remove ON storage.objects;
CREATE POLICY ridensync_evidence_upload ON storage.objects FOR INSERT TO authenticated WITH CHECK(bucket_id='safety-evidence' AND public.ridensync_evidence_access(name,'upload'));
CREATE POLICY ridensync_evidence_read ON storage.objects FOR SELECT TO authenticated USING(bucket_id='safety-evidence' AND public.ridensync_evidence_access(name,'read'));
CREATE POLICY ridensync_evidence_remove ON storage.objects FOR DELETE TO authenticated USING(bucket_id='safety-evidence' AND public.ridensync_evidence_access(name,'remove'));
