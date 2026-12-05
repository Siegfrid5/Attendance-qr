// Supabase is Postgres; use its pooled runtime URL, not Supabase Auth or SDKs.
import type { DatabaseAdapterOptions } from '../../core/lib/db.ts';
import { createPostgresAdapter } from './postgres.adapter.ts';
export const createSupabaseAdapter = (options: DatabaseAdapterOptions) => createPostgresAdapter(options);
