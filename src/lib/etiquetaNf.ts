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

// tamanho do DANFE simplificado (pt): faixa horizontal que vai embaixo da etiqueta
const DW = 500, DH = 215;

export async function danfeSimplificado(xml: string): Promise<ArrayBuffer> {
  const { jsPDF } = await import('jspdf');
  const n = lerNota(xml);
  const pdf: any = new jsPDF({ unit: 'pt', format: [DW, DH], orientation: 'landscape' });
  const M = 6, L = DW - 2 * M, CX = 262; // CX: divisão entre as duas colunas
  pdf.setLineWidth(0.6);
  pdf.rect(M, M, L, DH - 2 * M);
  pdf.line(CX, M, CX, DH - M);
  // ── coluna da esquerda: título, código de barras, chave, protocolo, número ──
  const lx = M + 8, lw = CX - M - 16;
  let y = M + 13;
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10); pdf.text('DANFE SIMPLIFICADO - ETIQUETA', lx, y);
  y += 8; pdf.setFont('helvetica', 'normal'); pdf.setFontSize(5.8); pdf.text('Documento Auxiliar da Nota Fiscal Eletrônica', lx, y);
  if (n.tpAmb === '2') { pdf.setFont('helvetica', 'bold'); pdf.setTextColor(200, 0, 0); pdf.text('HOMOLOGAÇÃO - SEM VALOR FISCAL', lx + lw, y, { align: 'right' }); pdf.setTextColor(0, 0, 0); }
  const barras = code128c(n.chave);
  const mod = lw / barras.split('').reduce((a, c) => a + Number(c), 0);
  let x = lx; pdf.setFillColor(0, 0, 0);
  barras.split('').forEach((w, i) => { const larg = Number(w) * mod; if (i % 2 === 0) pdf.rect(x, y + 6, larg, 44, 'F'); x += larg; });
  y += 60; pdf.setFont('helvetica', 'normal'); pdf.setFontSize(5.5); pdf.text('CHAVE DE ACESSO', lx, y);
  y += 9; pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.3); pdf.text(chaveFmt(n.chave), lx, y);
  y += 12; pdf.setFont('helvetica', 'normal'); pdf.setFontSize(5.5); pdf.text('PROTOCOLO DE AUTORIZAÇÃO DE USO', lx, y);
  y += 9; pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.3); pdf.text(`${n.protocolo}  -  ${dataFmt(n.dhRecbto)}`, lx, y);
  y += 8; pdf.line(M, y, CX, y);
  y += 13; pdf.setFontSize(9.5); pdf.text(`NF-e Nº ${nnf(n.numero)}   SÉRIE ${String(n.serie).padStart(3, '0')}`, lx, y);
  y += 11; pdf.setFont('helvetica', 'normal'); pdf.setFontSize(6.8);
  pdf.text(`${n.tpNF === '0' ? '0 - ENTRADA' : '1 - SAÍDA'}   ·   Emissão: ${dataFmt(n.dhEmi).slice(0, 10)}`, lx, y);
  // ── coluna da direita: emitente, destinatário, itens, total ──
  const rx = CX + 8, rw = DW - M - 8 - rx;
  y = M + 11;
  pdf.setFontSize(5.5); pdf.text('EMITENTE', rx, y);
  y += 8; pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.3); pdf.text(pdf.splitTextToSize(n.emit.nome, rw)[0], rx, y);
  y += 8; pdf.setFont('helvetica', 'normal'); pdf.setFontSize(6.2); pdf.text(`CNPJ ${docFmt(n.emit.doc)}  IE ${n.emit.ie}  ${n.emit.mun}/${n.emit.uf}`, rx, y);
  y += 6; pdf.line(CX, y, DW - M, y);
  y += 9; pdf.setFontSize(5.5); pdf.text('DESTINATÁRIO', rx, y);
  y += 8; pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.3); pdf.text(pdf.splitTextToSize(n.dest.nome, rw)[0], rx, y);
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(6.2);
  y += 8; pdf.text(`${n.dest.doc.length === 14 ? 'CNPJ' : 'CPF'} ${docFmt(n.dest.doc)}`, rx, y);
  y += 8; pdf.text(pdf.splitTextToSize(`${n.dest.lgr}, ${n.dest.nro}${n.dest.cpl ? ' - ' + n.dest.cpl : ''}`, rw)[0], rx, y);
  y += 8; pdf.text(pdf.splitTextToSize(`${n.dest.bairro} - ${n.dest.mun}/${n.dest.uf}  CEP ${cepFmt(n.dest.cep)}`, rw)[0], rx, y);
  y += 6; pdf.line(CX, y, DW - M, y);
  y += 9; pdf.setFontSize(5.5); pdf.text('PRODUTO', rx, y); pdf.text('QTD', rx + rw - 50, y, { align: 'right' }); pdf.text('VALOR', rx + rw, y, { align: 'right' });
  pdf.setFontSize(6.2);
  const limite = DH - M - 26;
  const itens = n.itens || [];
  for (let i = 0; i < itens.length; i++) {
    if (y + 8 > limite) { y += 8; pdf.text(`+ ${itens.length - i} item(ns)`, rx, y); break; }
    const it = itens[i];
    y += 8;
    pdf.text(pdf.splitTextToSize(it.desc, rw - 75)[0], rx, y);
    pdf.text(String(Number(it.qtd)), rx + rw - 50, y, { align: 'right' });
    pdf.text(fmt(it.vprod), rx + rw, y, { align: 'right' });
  }
  const yt = DH - M - 20;
  pdf.line(CX, yt, DW - M, yt);
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8.5);
  pdf.text('VALOR TOTAL DA NOTA', rx, yt + 13); pdf.text(`R$ ${fmt(n.tot.vNF)}`, rx + rw, yt + 13, { align: 'right' });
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
  // só a área da etiqueta do Super Frete (no PDF deles ela fica no canto de cima à esquerda da folha A4)
  const src = await PDFDocument.load(etiqueta);
  const caixa = { left: 10, right: 312, bottom: 841.89 - 400, top: 841.89 - 10 };
  const pEtq = await doc.embedPage(src.getPage(0), caixa);
  const ew = caixa.right - caixa.left, eh = caixa.top - caixa.bottom;
  const ex = (595.28 - ew) / 2, ey = 841.89 - 20 - eh;
  page.drawPage(pEtq, { x: ex, y: ey, width: ew, height: eh });
  // linha de corte e o DANFE simplificado embaixo, centralizado
  const corte = ey - 16;
  page.drawLine({ start: { x: 30, y: corte }, end: { x: 565, y: corte }, thickness: 0.6, color: rgb(0.6, 0.6, 0.6), dashArray: [4, 3], lineCap: LineCapStyle.Round });
  const [pDanfe] = await doc.embedPdf(danfe, [0]);
  page.drawPage(pDanfe, { x: (595.28 - DW) / 2, y: corte - 16 - DH, width: DW, height: DH });
  const cliente = (lerNota(j.xml).dest.nome || '').replace(/[\\/:*?"<>|]/g, '').trim();
  const titulo = `Etiqueta de Envio - ${cliente || 'NF ' + (nota.numero || '')}`;
  doc.setTitle(titulo);
  const bytes = await doc.save();
  mostrarPdf(new Blob([bytes as BlobPart], { type: 'application/pdf' }), titulo);
}

// mostra o PDF numa janela por cima do ERP (sem abrir aba nova: alguns navegadores bloqueiam ou abrem em branco)
function mostrarPdf(blob: Blob, titulo: string) {
  const nome = `${titulo}.pdf`;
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
  const tituloOriginal = document.title;
  document.title = titulo;
  const fechar = () => { document.title = tituloOriginal; fundo.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  botao('🖨️ Imprimir', '#F5A72C', () => {
    // o "Salvar como PDF" do Chrome usa o título da página como nome do arquivo
    const antes = document.title; document.title = titulo;
    setTimeout(() => { document.title = antes; }, 60000);
    try { frame.contentWindow?.focus(); frame.contentWindow?.print(); } catch { window.open(url, '_blank'); }
  });
  botao('⬇️ Baixar', '#2563eb', () => { const a = document.createElement('a'); a.href = url; a.download = nome; a.click(); });
  botao('Fechar', '#444', fechar);
  fundo.appendChild(barra); fundo.appendChild(frame);
  fundo.addEventListener('click', (e) => { if (e.target === fundo) fechar(); });
  document.body.appendChild(fundo);
}
