-- Finanças pessoais (2ª parte): CARTÕES (fatura por mês), PAGO / NÃO PAGO das contas fixas e das faturas, e o número
-- pessoal que pode lançar gastos pelo WhatsApp da loja.
--   pf_cartoes      — cartões com dia de fechamento e de vencimento (a compra cai na fatura certa) e palavras do WhatsApp
--   pf_pagamentos   — "paguei": conta fixa (fixo_id) ou fatura de cartão (cartao_id) de um mês, com data e forma
--   pf_config       — configurações simples (chave → valor): números de WhatsApp que podem lançar gastos
--   pf_lancamentos  — + cartao_id e fatura (mês da fatura, AAAA-MM-01; parcelas caem cada uma na sua fatura)
-- Acesso só para usuário logado. Depende de 20261214120000_financas_pessoais.sql.

CREATE TABLE IF NOT EXISTS pf_cartoes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome        text NOT NULL CHECK (length(btrim(nome)) > 0),
  apelidos    text NOT NULL DEFAULT '',                                  -- palavras do WhatsApp, separadas por vírgula ("c6, c 6")
  final       text NOT NULL DEFAULT '',                                  -- 4 últimos dígitos (só para identificar)
  fechamento  smallint CHECK (fechamento BETWEEN 1 AND 31),              -- dia que a fatura fecha
  vencimento  smallint CHECK (vencimento BETWEEN 1 AND 31),              -- dia que a fatura vence
  limite      numeric(12,2) CHECK (limite IS NULL OR limite >= 0),
  cor         text NOT NULL DEFAULT '#f97316',
  ordem       double precision NOT NULL DEFAULT 0,
  ativo       boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS pf_cartoes_nome_uq ON pf_cartoes (lower(nome));

ALTER TABLE pf_lancamentos ADD COLUMN IF NOT EXISTS cartao_id uuid REFERENCES pf_cartoes(id) ON DELETE SET NULL;
ALTER TABLE pf_lancamentos ADD COLUMN IF NOT EXISTS fatura date;     -- mês da fatura (AAAA-MM-01); null = não é cartão
CREATE INDEX IF NOT EXISTS pf_lancamentos_fatura_idx ON pf_lancamentos (cartao_id, fatura);

CREATE TABLE IF NOT EXISTS pf_pagamentos (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fixo_id     uuid REFERENCES pf_fixos(id) ON DELETE CASCADE,
  cartao_id   uuid REFERENCES pf_cartoes(id) ON DELETE CASCADE,
  mes         date NOT NULL,                                              -- AAAA-MM-01
  pago_em     date NOT NULL,
  forma       text NOT NULL DEFAULT '',                                   -- "Itaú PJ", "Pix"...
  valor       numeric(12,2),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((fixo_id IS NOT NULL) <> (cartao_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS pf_pagamentos_fixo_uq ON pf_pagamentos (fixo_id, mes) WHERE fixo_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS pf_pagamentos_cartao_uq ON pf_pagamentos (cartao_id, mes) WHERE cartao_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS pf_config (
  chave       text PRIMARY KEY,
  valor       text NOT NULL DEFAULT '',
  updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE pf_cartoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE pf_pagamentos ENABLE ROW LEVEL SECURITY;
ALTER TABLE pf_config ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "authenticated full access" ON pf_cartoes;
CREATE POLICY "authenticated full access" ON pf_cartoes FOR ALL TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "authenticated full access" ON pf_pagamentos;
CREATE POLICY "authenticated full access" ON pf_pagamentos FOR ALL TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "authenticated full access" ON pf_config;
CREATE POLICY "authenticated full access" ON pf_config FOR ALL TO authenticated USING (true) WITH CHECK (true);
