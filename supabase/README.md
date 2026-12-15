# `supabase`

Database migrations (`migrations/`) and serverless Edge Functions (`functions/`) for the cricket MVP.

## Applying `001_initial_schema.sql`

1. Create a free project in the [Supabase Dashboard](https://supabase.com/dashboard) (pick the region closest to your players, e.g. `ap-south-1` Mumbai).
2. Enable **Email** and **Google** under **Authentication → Providers**.
3. Open **SQL Editor → New query**, paste the contents of `supabase/migrations/001_initial_schema.sql`, and click **Run** (or run `supabase db push` if using the Supabase CLI). If you already ran `001_initial_schema.sql` earlier, run `supabase/migrations/002_fix_grants_and_username_login.sql` in **SQL Editor**.
4. Copy your **Project URL** and **anon public key** into `.env` as `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`.
