import type { AppSupabase } from '../../supabase';
import { toAppError } from '../errors';

export async function getSettings(sb: AppSupabase): Promise<Record<string, unknown>> {
  const { data, error } = await sb.from('app_settings').select('key, value');
  if (error) throw toAppError(error);

  const result: Record<string, unknown> = {};
  (data ?? []).forEach(({ key, value }: any) => {
    result[key] = value;
  });
  return result;
}

export async function updateSetting(sb: AppSupabase, key: string, value: unknown): Promise<void> {
  const { data, error } = await sb
    .from('app_settings')
    .update({ value, updated_at: new Date().toISOString() })
    .eq('key', key)
    .select('key');
  if (error) throw toAppError(error);
  if (!data || data.length === 0) throw toAppError({ message: 'invalid_input' });
}

export async function getDocuments(sb: AppSupabase): Promise<Record<string, string>> {
  const { data, error } = await sb.from('documents').select('key, storage_path, version');
  if (error) throw toAppError(error);

  const result: Record<string, string> = {};
  for (const r of data ?? []) {
    const { data: urlData } = sb.storage.from('documents').getPublicUrl(r.storage_path);
    result[r.key] = `${urlData.publicUrl}?v=${r.version}`;
  }
  return result;
}

export async function uploadDocument(
  sb: AppSupabase,
  key: string,
  file: { uri: string; name: string; type: string; size?: number }
): Promise<void> {
  const { data: cur } = await sb.from('documents').select('version').eq('key', key).maybeSingle();
  const version = (cur?.version ?? 0) + 1;
  const path = `${key}/v${version}.pdf`;

  const up = await sb.storage.from('documents').upload(
    path,
    { uri: file.uri, name: file.name, type: 'application/pdf' } as any,
    { contentType: 'application/pdf', upsert: false }
  );
  if (up.error) throw toAppError(up.error);

  const { data: { user } } = await sb.auth.getUser();
  const { error } = await sb.from('documents').upsert({
    key,
    storage_path: path,
    version,
    original_filename: file.name,
    updated_by: user?.id,
    updated_at: new Date().toISOString(),
  });
  if (error) throw toAppError(error);
}
