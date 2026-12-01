import { supabase } from './supabase';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

export interface SaleItem {
  name: string;
  quantity: number;
  price: number;
}

export interface GenerateShippingLabelParams {
  customer_name: string;
  customer_cpf: string;
  street: string;
  number: string;
  complement?: string;
  neighborhood: string;
  city: string;
  state: string;
  zip_code: string;
  items: SaleItem[];
  invoice_key?: string;
}

export interface ShippingLabelResult {
  success: boolean;
  tracking_code?: string | null;
  label_url?: string;
  order_id?: string | number;
  label_price?: number | null;
  error?: string;
}

const REMETENTE = {
  name: "Loja Triumph LTDA",
  address: "Rua Quinze de Novembro",
  number: "106",
  complement: "Rink Offices SL 908",
  district: "Centro",
  city: "Niterói",
  state_abbr: "RJ",
  postal_code: "24020125",
  document: "49923481000104",
};
// inscrição estadual da loja: exigida pelo Super Frete quando o envio vai com nota fiscal (sem nota fica vazio)
const REMETENTE_IE = "13748756";

export async function generateShippingLabel(
  params: GenerateShippingLabelParams
): Promise<ShippingLabelResult> {
  try {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      return { success: false, error: 'Configuração do Supabase não encontrada' };
    }

    if (!params.street || !params.number || !params.neighborhood || !params.city || !params.state) {
      return { success: false, error: 'Preencha os dados completos para envio' };
    }

    if (!params.customer_cpf) {
      return { success: false, error: 'CPF/CNPJ do destinatário é obrigatório' };
    }

    const sanitizeCEP = (cep: string) => cep.replace(/\D/g, '');

    const products = params.items.map(item => ({
      name: item.name || 'Produto',
      quantity: item.quantity || 1,
      unitary_value: item.price || 100,
    }));

    if (products.length === 0) {
      products.push({ name: 'Smartwatch', quantity: 1, unitary_value: 100 });
    }

    const comNota = !!params.invoice_key;
    const nfNumero = params.invoice_key && params.invoice_key.length === 44
      ? String(parseInt(params.invoice_key.substring(25, 34), 10))
      : params.invoice_key;
    const payload = {
      from: comNota ? { ...REMETENTE, state_register: REMETENTE_IE } : REMETENTE,
      to: {
        name: params.customer_name,
        address: params.street,
        number: params.number || "S/N",
        complement: params.complement || "",
        district: params.neighborhood || "NA",
        city: params.city,
        state_abbr: params.state.toUpperCase(),
        postal_code: sanitizeCEP(params.zip_code),
        document: params.customer_cpf.replace(/\D/g, ''),
      },
      service: 2,
      volumes: {
        height: 2,
        width: 15,
        length: 16,
        weight: 0.3,
      },
      products,
      options: {
        insurance_value: 150,
        non_commercial: !comNota,
        // padrão da API (igual ao Melhor Envio): a nota vai em options.invoice.key
        ...(comNota ? { invoice: { key: params.invoice_key, number: nfNumero } } : {}),
      },
      ...(params.invoice_key ? {
        invoice: {
          // invoice.key = chave de acesso de 44 dígitos
          // invoice.number = número sequencial da NF extraído da chave (posição 25–33)
          number: nfNumero,
          key: params.invoice_key,
        },
      } : {}),
      platform: "TriumphStore",
    };

    console.log('Payload enviado:', JSON.stringify(payload, null, 2));

    const apiUrl = `${SUPABASE_URL}/functions/v1/generate-shipment`;

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json();
    console.log('Resposta da edge function:', JSON.stringify(data, null, 2));

    if (!response.ok || !data.success) {
      console.error('Super Frete API Error:', data);
      return {
        success: false,
        error: data.error || `Erro ao gerar etiqueta: ${response.status}`,
      };
    }

    return {
      success: true,
      tracking_code: data.tracking_code || null,
      label_url: data.label_url,
      order_id: data.order_id,
      label_price: data.label_price ?? null,
    };

  } catch (error) {
    console.error('Error generating shipping label:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Erro desconhecido ao gerar etiqueta',
    };
  }
}