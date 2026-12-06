-- Índice para a consulta de sessões ativas da tela de Métricas.
-- A página consultava user_sessions filtrando por logout_timestamp nulo e
-- login_timestamp recente, sem índice nenhum além da chave primária: cada
-- consulta varria as ~25 mil linhas da tabela.
create index if not exists user_sessions_ativas_idx
  on public.user_sessions (logout_timestamp, login_timestamp desc);

-- A lista de histórico filtra por período de login.
create index if not exists user_sessions_login_idx
  on public.user_sessions (login_timestamp desc);
