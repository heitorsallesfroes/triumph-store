-- Gestão › Finanças pessoais: custo de vida da CASA e PESSOAL (não é a loja).
--   pf_categorias  — categorias (Casa, Carro, Comida fora...) com orçamento mensal dos gastos que variam
--   pf_fixos       — contas fixas (financiamento, condomínio, plano de saúde...), com periodicidade e parcelas
--   pf_lancamentos — gastos do dia a dia: manual, pelo WhatsApp (extensão) ou importados da fatura do cartão
--   pf_regras      — "palavra → categoria" para o WhatsApp e a fatura já virem com a categoria
-- Acesso só para usuário logado, como as outras tabelas do ERP ("authenticated full access").
-- Sem esta migration a página mostra o aviso "Falta aplicar a migration" e não grava nada.
-- Os valores do Heitor NÃO ficam aqui (são cadastrados pela própria página).

CREATE TABLE IF NOT EXISTS pf_categorias (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome        text NOT NULL CHECK (length(btrim(nome)) > 0),
  grupo       text NOT NULL DEFAULT 'pessoal' CHECK (grupo IN ('casa', 'pessoal')),
  emoji       text NOT NULL DEFAULT '•',
  orcamento   numeric(12,2) NOT NULL DEFAULT 0 CHECK (orcamento >= 0),  -- quanto pode gastar por mês (variáveis)
  ordem       double precision NOT NULL DEFAULT 0,
  ativo       boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS pf_categorias_nome_uq ON pf_categorias (lower(nome));

CREATE TABLE IF NOT EXISTS pf_fixos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  descricao      text NOT NULL CHECK (length(btrim(descricao)) > 0),
  categoria_id   uuid REFERENCES pf_categorias(id) ON DELETE SET NULL,
  grupo          text NOT NULL DEFAULT 'casa' CHECK (grupo IN ('casa', 'pessoal')),
  valor          numeric(12,2) NOT NULL CHECK (valor >= 0),             -- valor de cada cobrança
  periodicidade  text NOT NULL DEFAULT 'mensal' CHECK (periodicidade IN ('mensal', 'bimestral', 'trimestral', 'semestral', 'anual')),
  dia            smallint CHECK (dia BETWEEN 1 AND 31),                  -- dia do vencimento
  pagamento      text NOT NULL DEFAULT '',                               -- "Itaú PF", "Cartão C6"...
  inicio         date,                                                    -- 1º mês (AAAA-MM-01); null = já vigente
  parcelas       smallint CHECK (parcelas IS NULL OR parcelas > 0),      -- null = sem fim
  ativo          boolean NOT NULL DEFAULT true,
  obs            text NOT NULL DEFAULT '',
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pf_lancamentos (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  data          date NOT NULL,
  valor         numeric(12,2) NOT NULL CHECK (valor > 0),
  descricao     text NOT NULL DEFAULT '',
  categoria_id  uuid REFERENCES pf_categorias(id) ON DELETE SET NULL,   -- null = "sem categoria" (falta definir)
  fixo_id       uuid REFERENCES pf_fixos(id) ON DELETE SET NULL,        -- pagamento de uma conta fixa (não soma de novo)
  ignorar       boolean NOT NULL DEFAULT false,                          -- não é gasto pessoal (da loja, reembolso...)
  origem        text NOT NULL DEFAULT 'manual' CHECK (origem IN ('manual', 'whatsapp', 'cartao')),
  cartao        text NOT NULL DEFAULT '',                                -- de qual fatura veio
  parcela       text NOT NULL DEFAULT '',                                -- "2/10"
  chave         text UNIQUE,                                             -- evita importar/lançar duas vezes (fatura ou mensagem)
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pf_lancamentos_data_idx ON pf_lancamentos (data DESC);

CREATE TABLE IF NOT EXISTS pf_regras (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  padrao        text NOT NULL CHECK (length(btrim(padrao)) > 1),         -- pedaço do texto, sem acento e minúsculo
  categoria_id  uuid REFERENCES pf_categorias(id) ON DELETE CASCADE,
  fixo_id       uuid REFERENCES pf_fixos(id) ON DELETE CASCADE,          -- ou: é o pagamento desta conta fixa
  ignorar       boolean NOT NULL DEFAULT false,                          -- ou: não é gasto pessoal
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS pf_regras_padrao_uq ON pf_regras (padrao);

-- updated_at automático
CREATE OR REPLACE FUNCTION pf_set_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;

DROP TRIGGER IF EXISTS pf_fixos_updated_at ON pf_fixos;
CREATE TRIGGER pf_fixos_updated_at BEFORE UPDATE ON pf_fixos FOR EACH ROW EXECUTE FUNCTION pf_set_updated_at();
DROP TRIGGER IF EXISTS pf_lancamentos_updated_at ON pf_lancamentos;
CREATE TRIGGER pf_lancamentos_updated_at BEFORE UPDATE ON pf_lancamentos FOR EACH ROW EXECUTE FUNCTION pf_set_updated_at();

-- RLS: só usuário logado
ALTER TABLE pf_categorias ENABLE ROW LEVEL SECURITY;
ALTER TABLE pf_fixos ENABLE ROW LEVEL SECURITY;
ALTER TABLE pf_lancamentos ENABLE ROW LEVEL SECURITY;
ALTER TABLE pf_regras ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "authenticated full access" ON pf_categorias;
CREATE POLICY "authenticated full access" ON pf_categorias FOR ALL TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "authenticated full access" ON pf_fixos;
CREATE POLICY "authenticated full access" ON pf_fixos FOR ALL TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "authenticated full access" ON pf_lancamentos;
CREATE POLICY "authenticated full access" ON pf_lancamentos FOR ALL TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "authenticated full access" ON pf_regras;
CREATE POLICY "authenticated full access" ON pf_regras FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- Categorias iniciais (genéricas; o orçamento de cada uma é definido na página)
INSERT INTO pf_categorias (nome, grupo, emoji, ordem) VALUES
  ('Moradia', 'casa', '🏠', 1),
  ('Contas da casa', 'casa', '💡', 2),
  ('Mercado', 'casa', '🛒', 3),
  ('Diarista e serviços', 'casa', '🧹', 4),
  ('Pet', 'casa', '🐾', 5),
  ('Carro', 'pessoal', '🚗', 10),
  ('iFood e delivery', 'pessoal', '🛵', 11),
  ('Restaurantes e saídas', 'pessoal', '🍽️', 12),
  ('Saúde e farmácia', 'pessoal', '💊', 13),
  ('Cuidados pessoais', 'pessoal', '💇', 14),
  ('Roupas', 'pessoal', '👕', 15),
  ('Lazer e viagens', 'pessoal', '🎉', 16),
  ('Presentes', 'pessoal', '🎁', 17),
  ('Assinaturas', 'pessoal', '📺', 18),
  ('Celular e internet', 'pessoal', '📱', 19),
  ('Outros', 'pessoal', '📦', 99)
ON CONFLICT DO NOTHING;
