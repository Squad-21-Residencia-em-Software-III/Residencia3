import { useState } from 'react';
import { Building2, CalendarClock, Car, Pencil, ShieldCheck, Trash2, User } from 'lucide-react';
import { Badge, Button, Drawer, IdBadge, PlacaMercosul } from '../../components/ui';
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

  const rodape = podeGerenciar ? (
    <div className="flex items-center gap-2.5">
      <Button
        variant="danger-outline"
        className="h-11 flex-1 justify-center"
        onClick={() => onExcluir(registro)}
      >
        <Trash2 size={15} className="mr-1.5" aria-hidden="true" />
        Excluir
      </Button>
      <Button
        variant="primary"
        className="h-11 flex-1 justify-center"
        onClick={() => onEditar(registro)}
      >
        <Pencil size={15} className="mr-1.5" aria-hidden="true" />
        Editar
      </Button>
    </div>
  ) : undefined;

  const condutor = registro.somente_leitura ? (
    <Badge tone="neutral">Vínculo restrito</Badge>
  ) : registro.motorista_nome ? (
    <span className="truncate text-sm font-medium text-text">{registro.motorista_nome}</span>
  ) : (
    <Badge tone="danger">Não identificado</Badge>
  );

  return (
    <Drawer
      telaInteira
      isOpen={multa !== null}
      onClose={onClose}
      width="max-w-[500px]"
      title={
        <div className="flex items-center gap-2.5">
          <span>Multa</span>
          <IdBadge id={`#${registro.id}`} />
        </div>
      }
      subtitle={`Infração em ${formatarDataHoraMulta(registro.data_infracao)}`}
      footer={rodape}
    >
      <div className="grid gap-5">
        {/* Bloco 1: RESUMO DA AUTUAÇÃO */}
        <section className="space-y-2">
          <h3 className="text-[0.6875rem] font-semibold tracking-wider text-text-muted uppercase">
            Resumo da Autuação
          </h3>
          <div className="grid grid-cols-3 gap-3 rounded-xl border border-border bg-surface-alt p-4">
            <div>
              <div className="text-[0.6875rem] font-medium text-text-muted">Valor</div>
              <div className="mt-1 font-display text-lg font-bold text-primary">
                {moeda(Number(registro.valor))}
              </div>
            </div>
            <div>
              <div className="text-[0.6875rem] font-medium text-text-muted">Pontuação</div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <span className="font-display text-lg font-bold text-text">{registro.pontos} pts</span>
                {NATUREZA_POR_PONTOS[registro.pontos] && (
                  <Badge tone={tomPontos(registro.pontos)}>{NATUREZA_POR_PONTOS[registro.pontos]}</Badge>
                )}
              </div>
            </div>
            <div>
              <div className="text-[0.6875rem] font-medium text-text-muted">Situação</div>
              <div className="mt-1.5">
                <Badge tone={tomStatus(registro)}>{LABELS_STATUS_MULTA[registro.status_pagamento]}</Badge>
              </div>
            </div>
          </div>
        </section>

        {/* Bloco 2: VEÍCULO E CONDUTOR */}
        <section className="space-y-2">
          <h3 className="text-[0.6875rem] font-semibold tracking-wider text-text-muted uppercase">
            Veículo e Condutor
          </h3>
          <div className="divide-y divide-divider rounded-xl border border-border bg-surface">
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-semibold text-text">
                  <Car size={15} className="shrink-0 text-text-muted" aria-hidden="true" />
                  <span className="truncate">{registro.veiculo_modelo ?? 'Veículo não informado'}</span>
                </div>
                {registro.veiculo_placa && registro.veiculo_placa !== registro.placa_veiculo && (
                  <div className="mt-0.5 text-xs text-text-muted">
                    Cadastro atual: {registro.veiculo_placa}
                  </div>
                )}
              </div>
              {registro.placa_veiculo ? (
                <PlacaMercosul placa={registro.placa_veiculo} size="sm" />
              ) : (
                <span className="text-xs font-medium text-text-muted">Sem placa histórica</span>
              )}
            </div>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <User size={15} className="shrink-0 text-text-muted" aria-hidden="true" />
                {condutor}
              </div>
              <span className="shrink-0 text-xs text-text-muted">Condutor</span>
            </div>
          </div>
        </section>

        {/* Bloco 3: AUTO E VERIFICAÇÃO */}
        <section className="space-y-2">
          <h3 className="text-[0.6875rem] font-semibold tracking-wider text-text-muted uppercase">
            Auto e Verificação
          </h3>
          <dl className="divide-y divide-divider rounded-xl border border-border bg-surface px-4">
            <div className="flex items-center justify-between gap-4 py-3">
              <dt className="text-xs text-text-muted">Auto de infração</dt>
              <dd className="text-right text-[0.8125rem] font-semibold text-text">
                {registro.id_infracao ?? '—'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-3">
              <dt className="text-xs text-text-muted">Órgão autuador</dt>
              <dd className="inline-flex items-center gap-1.5 text-right text-[0.8125rem] font-semibold text-text">
                <Building2 size={13} className="shrink-0 text-text-muted" aria-hidden="true" />
                <span>{registro.orgao_autuador ?? '—'}</span>
              </dd>
            </div>
            <div className="flex items-start justify-between gap-4 py-3">
              <dt className="text-xs text-text-muted">Vencimento</dt>
              <dd className="inline-flex flex-col items-end gap-1 text-right text-[0.8125rem] font-semibold text-text">
                <span className="inline-flex items-center gap-1.5">
                  <CalendarClock size={13} className="text-text-muted" aria-hidden="true" />
                  {registro.data_vencimento ? formatarDataCivilMulta(registro.data_vencimento) : 'Sem vencimento'}
                </span>
                {registro.situacao_vencimento && registro.situacao_vencimento !== 'ENCERRADA' && (
                  <Badge tone={TOM_SITUACAO_VENCIMENTO[registro.situacao_vencimento]}>
                    {LABELS_SITUACAO_VENCIMENTO[registro.situacao_vencimento]}
                  </Badge>
                )}
              </dd>
            </div>
            {verificacao && (
              <div className="flex items-start justify-between gap-4 py-3">
                <dt className="text-xs text-text-muted">Verificação</dt>
                <dd className="inline-flex flex-col items-end gap-1 text-right text-[0.8125rem] font-semibold text-text">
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
                </dd>
              </div>
            )}
          </dl>
        </section>

        {/* Descrição */}
        <section className="space-y-2">
          <h3 className="text-[0.6875rem] font-semibold tracking-wider text-text-muted uppercase">
            Descrição
          </h3>
          <div className="rounded-xl border border-border bg-surface px-4 py-3.5">
            <p className="text-[0.8125rem] leading-relaxed whitespace-pre-wrap break-words text-text">
              {registro.descricao || '—'}
            </p>
          </div>
        </section>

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
