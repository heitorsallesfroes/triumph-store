/* eslint-disable @typescript-eslint/no-explicit-any */
// 🏷️🧾 Etiqueta do Super Frete + DANFE Simplificado (etiqueta) numa folha A4 só:
// a etiqueta fica onde o Super Frete já desenha (metade esquerda) e o DANFE simplificado vai na metade direita.
import { supabase } from './supabase';
import { nfeGet } from './nfeApi';
import { code128c, lerNota } from './danfe';

const fmt = (v: unknown) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const chaveFmt = (c: string) => String(c || '').replace(/(\d{4})(?=\d)/g, '$1 ');
const docFmt = (d: string) => { d = String(d || ''); return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : d; };
const cepFmt = (c: string) => String(c || '').replace(/^(\d{5})(\d{3})$/, '$1-$2');
const dataFmt = (s: string) => { if (!s) return ''; const [d, h] = String(s).split('T'); return `${d.split('-').reverse().join('/')} ${String(h || '').slice(0, 8)}`; };
const nnf = (n: string) => String(n).padStart(9, '0').replace(/(\d{3})(?=\d)/g, '$1.');

// tamanho do DANFE simplificado (pt): mesmo tamanho da etiqueta do Super Frete
const DW = 282, DH = 378;

export async function danfeSimplificado(xml: string): Promise<ArrayBuffer> {
  const { jsPDF } = await import('jspdf');
  const n = lerNota(xml);
  const pdf: any = new jsPDF({ unit: 'pt', format: [DW, DH] });
  const M = 8, L = DW - 2 * M;
  pdf.setLineWidth(0.6);
  pdf.rect(M, M, L, DH - 2 * M);
  let y = M + 14;
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10.5); pdf.text('DANFE SIMPLIFICADO - ETIQUETA', DW / 2, y, { align: 'center' });
  y += 9; pdf.setFont('helvetica', 'normal'); pdf.setFontSize(6); pdf.text('Documento Auxiliar da Nota Fiscal Eletrônica', DW / 2, y, { align: 'center' });
  if (n.tpAmb === '2') { y += 9; pdf.setFont('helvetica', 'bold'); pdf.setTextColor(200, 0, 0); pdf.text('EMITIDA EM HOMOLOGAÇÃO - SEM VALOR FISCAL', DW / 2, y, { align: 'center' }); pdf.setTextColor(0, 0, 0); }
  y += 6; pdf.line(M, y, M + L, y);

  // código de barras da chave
  const barras = code128c(n.chave);
  const bw = L - 16, mod = bw / barras.split('').reduce((a, c) => a + Number(c), 0);
  let x = M + 8; pdf.setFillColor(0, 0, 0);
  barras.split('').forEach((w, i) => { const larg = Number(w) * mod; if (i % 2 === 0) pdf.rect(x, y + 6, larg, 34, 'F'); x += larg; });
  y += 48; pdf.setFont('helvetica', 'normal'); pdf.setFontSize(5.5); pdf.text('CHAVE DE ACESSO', M + 4, y);
  y += 8; pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.2); pdf.text(chaveFmt(n.chave), DW / 2, y, { align: 'center' });
  y += 10; pdf.setFont('helvetica', 'normal'); pdf.setFontSize(5.5); pdf.text('PROTOCOLO DE AUTORIZAÇÃO DE USO', M + 4, y);
  y += 8; pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7); pdf.text(`${n.protocolo}  -  ${dataFmt(n.dhRecbto)}`, M + 4, y);
  y += 6; pdf.line(M, y, M + L, y);

  // nota
  y += 10; pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8.5);
  pdf.text(`NF-e Nº ${nnf(n.numero)}   SÉRIE ${String(n.serie).padStart(3, '0')}`, M + 4, y);
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(6.5);
  pdf.text(`${n.tpNF === '0' ? '0 - ENTRADA' : '1 - SAÍDA'}   Emissão: ${dataFmt(n.dhEmi).slice(0, 10)}`, M + L - 4, y, { align: 'right' });
  y += 6; pdf.line(M, y, M + L, y);

  // emitente
  y += 9; pdf.setFont('helvetica', 'normal'); pdf.setFontSize(5.5); pdf.text('EMITENTE', M + 4, y);
  y += 8; pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.5); pdf.text(pdf.splitTextToSize(n.emit.nome, L - 8)[0], M + 4, y);
  y += 8; pdf.setFont('helvetica', 'normal'); pdf.setFontSize(6.5);
  pdf.text(`CNPJ ${docFmt(n.emit.doc)}   IE ${n.emit.ie}   ${n.emit.mun}/${n.emit.uf}`, M + 4, y);
  y += 6; pdf.line(M, y, M + L, y);

  // destinatário
  y += 9; pdf.setFontSize(5.5); pdf.text('DESTINATÁRIO', M + 4, y);
  y += 8; pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.5); pdf.text(pdf.splitTextToSize(n.dest.nome, L - 8)[0], M + 4, y);
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(6.5);
  y += 8; pdf.text(`${n.dest.doc.length === 14 ? 'CNPJ' : 'CPF'} ${docFmt(n.dest.doc)}`, M + 4, y);
  y += 8; pdf.text(pdf.splitTextToSize(`${n.dest.lgr}, ${n.dest.nro}${n.dest.cpl ? ' - ' + n.dest.cpl : ''} - ${n.dest.bairro}`, L - 8)[0], M + 4, y);
  y += 8; pdf.text(`${n.dest.mun}/${n.dest.uf}   CEP ${cepFmt(n.dest.cep)}`, M + 4, y);
  y += 6; pdf.line(M, y, M + L, y);

  // itens
  y += 9; pdf.setFontSize(5.5); pdf.text('PRODUTO', M + 4, y); pdf.text('QTD', M + L - 62, y, { align: 'right' }); pdf.text('VALOR', M + L - 4, y, { align: 'right' });
  pdf.setFontSize(6.3);
  const limite = DH - M - 34;
  const itens = n.itens || [];
  for (let i = 0; i < itens.length; i++) {
    if (y + 9 > limite) { y += 9; pdf.text(`+ ${itens.length - i} item(ns)`, M + 4, y); break; }
    const it = itens[i];
    y += 9;
    pdf.text(pdf.splitTextToSize(it.desc, L - 90)[0], M + 4, y);
    pdf.text(String(Number(it.qtd)), M + L - 62, y, { align: 'right' });
    pdf.text(fmt(it.vprod), M + L - 4, y, { align: 'right' });
  }

  // total
  const yt = DH - M - 22;
  pdf.line(M, yt, M + L, yt);
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(9);
  pdf.text('VALOR TOTAL DA NOTA', M + 4, yt + 14); pdf.text(`R$ ${fmt(n.tot.vNF)}`, M + L - 4, yt + 14, { align: 'right' });
  return pdf.output('arraybuffer');
}

async function pdfDaEtiqueta(orderId: string): Promise<ArrayBuffer> {
  const { data } = await supabase.auth.getSession();
  const r = await fetch(`/api/etiqueta?order=${encodeURIComponent(orderId)}`, { headers: { Authorization: `Bearer ${data?.session?.access_token || ''}` } });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `erro ${r.status} ao buscar a etiqueta`); }
  return r.arrayBuffer();
}

// abre numa aba nova o PDF com etiqueta + DANFE simplificado da venda
export async function imprimirEtiquetaComNota(venda: { id: string; shipping_label_url?: string | null }) {
  const orderId = (String(venda.shipping_label_url || '').match(/orders(?:%5B%5D|\[\])=([^&]+)/) || [])[1];
  if (!orderId) throw new Error('esta venda ainda não tem etiqueta do Super Frete');
  const r = await nfeGet({ op: 'venda', id: venda.id });
  const nota = (r?.notas || []).find((x: any) => x.ambiente === 1 && x.status === 'autorizada');
  if (!nota) throw new Error('esta venda não tem nota fiscal autorizada');
  const [j, etiqueta] = await Promise.all([nfeGet({ op: 'xml', id: nota.id }), pdfDaEtiqueta(decodeURIComponent(orderId))]);
  if (!j?.xml) throw new Error(j?.erro || 'XML da nota não encontrado');
  const danfe = await danfeSimplificado(j.xml);
  const { PDFDocument, rgb, LineCapStyle } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const [pEtq] = await doc.embedPdf(etiqueta, [0]);
  const [pDanfe] = await doc.embedPdf(danfe, [0]);
  // a etiqueta do Super Frete já vem posicionada no canto de cima à esquerda da folha A4
  page.drawPage(pEtq, { x: 0, y: 841.89 - pEtq.height, width: pEtq.width, height: pEtq.height });
  const topo = 841.89 - 16; // alinhado com o topo da etiqueta
  page.drawPage(pDanfe, { x: 302, y: topo - DH, width: DW, height: DH });
  // linha de corte entre as duas
  page.drawLine({ start: { x: 298, y: topo + 6 }, end: { x: 298, y: topo - DH - 6 }, thickness: 0.6, color: rgb(0.6, 0.6, 0.6), dashArray: [4, 3], lineCap: LineCapStyle.Round });
  const bytes = await doc.save();
  mostrarPdf(new Blob([bytes as BlobPart], { type: 'application/pdf' }), `etiqueta-nf-${nota.numero || ''}.pdf`);
}

// mostra o PDF numa janela por cima do ERP (sem abrir aba nova: alguns navegadores bloqueiam ou abrem em branco)
function mostrarPdf(blob: Blob, nome: string) {
  const url = URL.createObjectURL(blob);
  const fundo = document.createElement('div');
  fundo.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.7);display:flex;flex-direction:column;padding:16px;gap:10px';
  const barra = document.createElement('div');
  barra.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
  const botao = (txt: string, cor: string, fn: () => void) => {
    const b = document.createElement('button');
    b.textContent = txt; b.onclick = fn;
    b.style.cssText = `background:${cor};color:${cor === '#F5A72C' ? '#111' : '#fff'};border:0;border-radius:10px;padding:10px 18px;font-weight:700;cursor:pointer;font-size:14px`;
    barra.appendChild(b);
  };
  const frame = document.createElement('iframe');
  frame.src = url;
  frame.style.cssText = 'flex:1;width:100%;border:0;border-radius:10px;background:#fff';
  const fechar = () => { fundo.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  botao('🖨️ Imprimir', '#F5A72C', () => { try { frame.contentWindow?.focus(); frame.contentWindow?.print(); } catch { window.open(url, '_blank'); } });
  botao('⬇️ Baixar', '#2563eb', () => { const a = document.createElement('a'); a.href = url; a.download = nome; a.click(); });
  botao('Fechar', '#444', fechar);
  fundo.appendChild(barra); fundo.appendChild(frame);
  fundo.addEventListener('click', (e) => { if (e.target === fundo) fechar(); });
  document.body.appendChild(fundo);
}
