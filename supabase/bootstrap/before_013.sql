-- Sibling policy prerequisites checked by migration 013.
CREATE POLICY "Allow public read access" ON product_codes FOR SELECT USING (true);
CREATE POLICY "Editors can create product codes" ON product_codes FOR INSERT TO authenticated
  WITH CHECK ((SELECT current_user_hierarchy_level()) >= 60);
CREATE POLICY "System can insert audit logs" ON audit_logs FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());
-- rhino-product-code-description 011/012 revoked EXECUTE on public functions
-- from PUBLIC and anon in production. Access's own history never did this for
-- user_has_permission; production's privilege is reproduced here.
REVOKE EXECUTE ON FUNCTION public.user_has_permission(text, text, text) FROM PUBLIC, anon;
