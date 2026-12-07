import { useState } from 'react';
import type { ReactNode } from 'react';
import { Building2, CalendarClock, Pencil, ShieldCheck, Trash2, User } from 'lucide-react';
import { Badge, Button, Drawer, IdBadge } from '../../components/ui';
import {
  LABELS_ORIGEM_VERIFICACAO,
  LABELS_RESULTADO_CONFERENCIA,
  LABELS_SITUACAO_VENCIMENTO,
  LABELS_SITUACAO_VERIFICACAO,
  LABELS_STATUS_MULTA,
  type Multa,
} from '../../types/multa';
import { TOM_SITUACAO_VENCIMENTO, TOM_SITUACAO_VERIFICACAO } from '../../utils/conferenciaMulta';
import { formatarDataCivilMulta, formatarDataHoraMulta } from '../../utils/dataMulta';

interface DrawerDetalhesMultaProps {
  /** Registro exibido; null fecha o painel. */
  multa: Multa | null;
  /** Quem consulta pode gerenciar (editar, conferir, excluir) esta multa. */
  podeGerenciar: boolean;
  onClose: () => void;
  onEditar: (multa: Multa) => void;
  onExcluir: (multa: Multa) => void;
}

const codigoMulta = (id: number) => `MLT-${String(id).padStart(4, '0')}`;

const moeda = (valor: number) => valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const tomStatus = (m: Multa) =>
  m.status_pagamento === 'PAGO' ? 'success' : m.status_pagamento === 'CANCELADO' ? 'neutral' : 'warning';

const tomPontos = (pontos: number) => (pontos >= 7 ? 'danger' : pontos >= 4 ? 'warning' : 'neutral');

// Natureza da infração pela pontuação do CTB (art. 259); outros valores não são classificados.
const NATUREZA_POR_PONTOS: Record<number, string> = { 3: 'Leve', 4: 'Média', 5: 'Grave', 7: 'Gravíssima' };

/**
 * Detalhes de uma multa em painel lateral. Editar (que também dá acesso à conferência e ao vínculo do
 * condutor) e Excluir aparecem só para quem pode gerenciar a multa; a regra é revalidada no servidor.
 */
export function DrawerDetalhesMulta({ multa, podeGerenciar, onClose, onEditar, onExcluir }: DrawerDetalhesMultaProps) {
  // Mantém o último registro enquanto o painel anima o fechamento
  const [ultimo, setUltimo] = useState<Multa | null>(multa);
  if (multa && multa !== ultimo) setUltimo(multa);

  const registro = multa ?? ultimo;
  if (!registro) return null;

  const verificacao = registro.verificacao;
  const conferencia = verificacao?.ultima_conferencia;

  const rodape = (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="ghost" onClick={onClose}>
        Fechar
      </Button>
      {podeGerenciar && (
        <>
          <Button variant="danger-outline" onClick={() => onExcluir(registro)}>
            <Trash2 size={15} className="mr-1.5" aria-hidden="true" />
            Excluir
          </Button>
          <Button variant="primary" onClick={() => onEditar(registro)}>
            <Pencil size={15} className="mr-1.5" aria-hidden="true" />
            Editar
          </Button>
        </>
      )}
    </div>
  );

  const linha = (rotulo: string, valor: ReactNode) => (
    <div className="flex items-start justify-between gap-4 py-2">
      <dt className="text-xs text-text-muted">{rotulo}</dt>
      <dd className="text-right text-[0.8125rem] font-semibold text-text">{valor}</dd>
    </div>
  );

  const condutor = registro.somente_leitura ? (
    <Badge tone="neutral">Vínculo restrito</Badge>
  ) : registro.motorista_nome ? (
    <span className="inline-flex items-center gap-1.5">
      <User size={13} aria-hidden="true" /> {registro.motorista_nome}
    </span>
  ) : (
    <Badge tone="danger">Não identificado</Badge>
  );

  return (
    <Drawer
      telaInteira
      isOpen={multa !== null}
      onClose={onClose}
      width="max-w-[460px]"
      title={
        <div className="flex items-center gap-2.5">
          <span>Multa</span>
          <IdBadge id={codigoMulta(registro.id)} />
        </div>
      }
      subtitle={`Infração em ${formatarDataHoraMulta(registro.data_infracao)}`}
      footer={rodape}
    >
      <div className="grid gap-4">
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-lg border border-border bg-surface-alt px-4 py-3">
            <div className="text-[0.6875rem] font-semibold text-text-muted uppercase">Valor</div>
            <div className="mt-1 font-display text-xl font-bold text-text">{moeda(Number(registro.valor))}</div>
            <div className="mt-1">
              <Badge tone={tomStatus(registro)}>{LABELS_STATUS_MULTA[registro.status_pagamento]}</Badge>
            </div>
          </div>
          <div className="rounded-lg border border-border bg-surface-alt px-4 py-3">
            <div className="text-[0.6875rem] font-semibold text-text-muted uppercase">Pontuação</div>
            <div className="mt-1 font-display text-xl font-bold text-text">{registro.pontos} pts</div>
            {NATUREZA_POR_PONTOS[registro.pontos] && (
              <div className="mt-1">
                <Badge tone={tomPontos(registro.pontos)}>{NATUREZA_POR_PONTOS[registro.pontos]}</Badge>
              </div>
            )}
          </div>
        </div>

        <dl className="divide-y divide-divider rounded-lg border border-border px-4">
          {linha(
            'Veículo',
            <>
              {registro.placa_veiculo ?? 'Sem placa histórica'}
              {registro.veiculo_placa && registro.veiculo_placa !== registro.placa_veiculo && (
                <span className="block text-xs font-normal text-text-muted">
                  Cadastro atual: {registro.veiculo_placa}
                </span>
              )}
              {registro.veiculo_modelo && (
                <span className="block text-xs font-normal text-text-muted">{registro.veiculo_modelo}</span>
              )}
            </>,
          )}
          {linha('Condutor', condutor)}
          {linha('Auto de infração', registro.id_infracao ?? '—')}
          {linha(
            'Órgão autuador',
            <span className="inline-flex items-center gap-1.5">
              <Building2 size={13} aria-hidden="true" /> {registro.orgao_autuador ?? '—'}
            </span>,
          )}
          {linha(
            'Vencimento',
            <span className="inline-flex flex-col items-end gap-1">
              <span className="inline-flex items-center gap-1.5">
                <CalendarClock size={13} aria-hidden="true" />
                {registro.data_vencimento ? formatarDataCivilMulta(registro.data_vencimento) : 'Sem vencimento'}
              </span>
              {registro.situacao_vencimento && registro.situacao_vencimento !== 'ENCERRADA' && (
                <Badge tone={TOM_SITUACAO_VENCIMENTO[registro.situacao_vencimento]}>
                  {LABELS_SITUACAO_VENCIMENTO[registro.situacao_vencimento]}
                </Badge>
              )}
            </span>,
          )}
          {verificacao &&
            linha(
              'Verificação',
              <span className="inline-flex flex-col items-end gap-1">
                <Badge tone={TOM_SITUACAO_VERIFICACAO[verificacao.situacao]}>
                  {LABELS_SITUACAO_VERIFICACAO[verificacao.situacao]}
                </Badge>
                <span className="inline-flex items-center gap-1 text-xs font-normal text-text-muted">
                  <ShieldCheck size={12} aria-hidden="true" /> {LABELS_ORIGEM_VERIFICACAO[verificacao.origem]}
                </span>
                {conferencia && (
                  <span className="text-xs font-normal text-text-muted">
                    {LABELS_RESULTADO_CONFERENCIA[conferencia.resultado]} em{' '}
                    {formatarDataHoraMulta(conferencia.consultado_em)}
                  </span>
                )}
              </span>,
            )}
        </dl>

        <div className="rounded-lg border border-border px-4 py-3">
          <div className="text-xs text-text-muted">Descrição</div>
          <p className="mt-1 text-[0.8125rem] whitespace-pre-wrap break-words text-text">
            {registro.descricao || '—'}
          </p>
        </div>

        {!podeGerenciar && (
          <p className="text-xs text-text-muted">
            {registro.somente_leitura
              ? 'O condutor desta multa está fora da sua competência; o registro fica somente para consulta.'
              : 'Apenas os gestores da frota deste veículo podem alterar esta multa.'}
          </p>
        )}
      </div>
    </Drawer>
  );
}
