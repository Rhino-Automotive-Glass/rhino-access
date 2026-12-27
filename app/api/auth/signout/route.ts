import { NextResponse } from 'next/server';
import { createClient } from '@/app/lib/supabase/server';
import { getInstallation } from '@/app/lib/installation';

export async function POST() {
  const supabase = await createClient();
  const scope = getInstallation().signOutScope;
  await supabase.auth.signOut(scope ? { scope } : undefined);

  return NextResponse.json({ success: true });
}
