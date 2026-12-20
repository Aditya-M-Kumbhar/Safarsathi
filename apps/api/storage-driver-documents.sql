-- Run as the Supabase project database administrator after migration 019.
-- The objects are encrypted by the API; the bucket is never public.
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES ('driver-documents','driver-documents',false,5242908,ARRAY['application/octet-stream'])
ON CONFLICT (id) DO UPDATE SET public=false,file_size_limit=EXCLUDED.file_size_limit,allowed_mime_types=EXCLUDED.allowed_mime_types;
CREATE OR REPLACE FUNCTION public.ridensync_document_access(object_name text, operation text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS (
   SELECT 1 FROM safarsathi.driver_documents d
   JOIN safarsathi.managed_accounts a ON a.id=auth.uid() AND a.state='active'
   WHERE d.actor_id::text || '/' || d.id::text = object_name AND (
     (operation='upload' AND d.state='uploading' AND d.actor_id=a.id)
     OR (operation IN ('read','remove') AND d.state IN ('ready','removing','uploading') AND (
       d.actor_id=a.id OR (a.id<>d.actor_id AND (
       (a.owner_email IS NOT NULL AND lower(auth.jwt()->>'email')=a.owner_email)
       OR (auth.jwt()->>'aal'='aal2' AND EXISTS(SELECT 1 FROM safarsathi.platform_roles r WHERE r.account_id=a.id AND r.role='vehicle_reviewer'))))))
     OR (operation='read' AND d.state='ready' AND d.kind='photo' AND EXISTS (
       SELECT 1 FROM safarsathi.managed_trips t JOIN safarsathi.managed_trip_bookings b ON b.trip_id=t.id
       WHERE t.driver_id=d.actor_id AND b.passenger_id=a.id AND b.state='confirmed' AND t.state IN ('published','active') AND t.arrival>clock_timestamp()-interval '4 hours'
     ))
   ) AND (operation<>'remove' OR d.state='removing')
 );
$$;
REVOKE ALL ON FUNCTION public.ridensync_document_access(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ridensync_document_access(text,text) TO authenticated;
DROP POLICY IF EXISTS ridensync_documents_upload ON storage.objects;
DROP POLICY IF EXISTS ridensync_documents_read ON storage.objects;
DROP POLICY IF EXISTS ridensync_documents_remove ON storage.objects;
CREATE POLICY ridensync_documents_upload ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id='driver-documents' AND public.ridensync_document_access(name,'upload'));
CREATE POLICY ridensync_documents_read ON storage.objects FOR SELECT TO authenticated USING (bucket_id='driver-documents' AND public.ridensync_document_access(name,'read'));
CREATE POLICY ridensync_documents_remove ON storage.objects FOR DELETE TO authenticated USING (bucket_id='driver-documents' AND public.ridensync_document_access(name,'remove'));