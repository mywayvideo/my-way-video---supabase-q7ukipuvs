-- Snapshot determinístico da ficha extraída da B&H por URL.
-- Motivo (05/12/2026): a mesma URL devolvia 14, 17 e 18 pares em chamadas seguidas
-- (o passo de extração por LLM não é determinístico). A edge extract-product-bhphoto
-- passa a servir esta ficha dentro de 24 h e só substitui por uma mais completa.
create table if not exists public.extraction_cache (
  url_key text primary key,
  source_url text not null,
  pair_count integer not null default 0,
  technical_info text,
  payload jsonb not null default '{}'::jsonb,
  expires_at timestamptz,
  served_count integer not null default 0,
  last_served_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.extraction_cache is
  'Snapshot deterministico da ficha extraida da B&H por URL (edge extract-product-bhphoto v51). Evita que uma raspagem parcial da mesma URL substitua uma ficha mais completa. Escrita so pela service_role da edge; leitura de staff.';

alter table public.extraction_cache enable row level security;
revoke all on public.extraction_cache from anon;
grant select on public.extraction_cache to authenticated;

drop policy if exists extraction_cache_staff_read on public.extraction_cache;
create policy extraction_cache_staff_read on public.extraction_cache
  for select to authenticated using (public.is_catalog_staff());
