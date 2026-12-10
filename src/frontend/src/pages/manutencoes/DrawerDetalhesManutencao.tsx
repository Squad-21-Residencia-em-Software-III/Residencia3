import { useState } from 'react';
import { CalendarDays, Car, CheckCircle2, Pencil, PlayCircle, Trash2, Wrench } from 'lucide-react';
import { Badge, Button, Drawer, IdBadge, PlacaMercosul, type BadgeTone } from '../../components/ui';
import type { Manutencao, StatusManutencao, TipoManutencao } from '../../types/manutencao';

interface DrawerDetalhesManutencaoProps {
  /** Registro exibido; null fecha o painel. */
  manutencao: Manutencao | null;
  /** Quem consulta pode gerenciar (iniciar, concluir, editar, excluir) esta manutenção. */
  podeGerenciar: boolean;
  statusMap: Record<StatusManutencao, { label: string; tone: BadgeTone }>;
  tipoMap: Record<TipoManutencao, { label: string; tone: BadgeTone }>;
  onClose: () => void;
  onIniciar: (id: number) => void;
  onConcluir: (id: number) => void;
  onEditar: (manutencao: Manutencao) => void;
  onExcluir: (manutencao: Manutencao) => void;
}

function formatarData(valor: string): string {
  const data = new Date(valor);
  return isNaN(data.getTime()) ? valor : data.toLocaleDateString('pt-BR');
}

const moeda = (valor: number) => valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/**
 * Detalhes de uma ordem de manutenção em painel lateral. As ações aparecem só para quem pode gerenciar
 * manutenções na frota do veículo; a regra é revalidada no servidor.
 */
export function DrawerDetalhesManutencao({
  manutencao,
  podeGerenciar,
  statusMap,
  tipoMap,
  onClose,
  onIniciar,
  onConcluir,
  onEditar,
  onExcluir,
}: DrawerDetalhesManutencaoProps) {
  // Mantém o último registro enquanto o painel anima o fechamento
  const [ultimo, setUltimo] = useState<Manutencao | null>(manutencao);
  if (manutencao && manutencao !== ultimo) setUltimo(manutencao);

  const registro = manutencao ?? ultimo;
  if (!registro) return null;

  const status = statusMap[registro.status];
  const tipo = tipoMap[registro.tipo_manutencao];

  const rodape = podeGerenciar ? (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="danger-outline"
        className="h-11 flex-1 justify-center"
        onClick={() => onExcluir(registro)}
      >
        <Trash2 size={15} className="mr-1.5" aria-hidden="true" />
        Excluir
      </Button>
      <Button
        variant="outline"
        className="h-11 flex-1 justify-center"
        onClick={() => onEditar(registro)}
      >
        <Pencil size={15} className="mr-1.5" aria-hidden="true" />
        Editar
      </Button>
      {registro.status === 'AGENDADA' && (
        <Button
          variant="primary"
          className="h-11 w-full justify-center sm:w-auto sm:flex-1"
          onClick={() => onIniciar(registro.id)}
        >
          <PlayCircle size={15} className="mr-1.5" aria-hidden="true" />
          Iniciar
        </Button>
      )}
      {registro.status === 'EM_ANDAMENTO' && (
        <Button
          variant="primary"
          className="h-11 w-full justify-center sm:w-auto sm:flex-1"
          onClick={() => onConcluir(registro.id)}
        >
          <CheckCircle2 size={15} className="mr-1.5" aria-hidden="true" />
          Concluir
        </Button>
      )}
    </div>
  ) : undefined;

  return (
    <Drawer
      telaInteira
      isOpen={manutencao !== null}
      onClose={onClose}
      width="max-w-[500px]"
      title={
        <div className="flex items-center gap-2.5">
          <span>Manutenção</span>
          <IdBadge id={`#${registro.id}`} />
        </div>
      }
      subtitle={`${registro.veiculo_tipo_frota === 'SVO' ? 'Frota SVO' : 'Frota Administrativa'} · ${formatarData(registro.data_manutencao)}`}
      footer={rodape}
    >
      <div className="grid gap-5">
        {/* Bloco 1: RESUMO DA ORDEM */}
        <section className="space-y-2">
          <h3 className="text-[0.6875rem] font-semibold tracking-wider text-text-muted uppercase">
            Resumo da Ordem
          </h3>
          <div className="grid grid-cols-3 gap-3 rounded-xl border border-border bg-surface-alt p-4">
            <div>
              <div className="text-[0.6875rem] font-medium text-text-muted">Custo</div>
              <div className="mt-1 font-display text-lg font-bold text-primary">
                {moeda(Number(registro.custo || 0))}
              </div>
            </div>
            <div>
              <div className="text-[0.6875rem] font-medium text-text-muted">Status</div>
              <div className="mt-1.5">
                <Badge tone={status.tone}>{status.label}</Badge>
              </div>
            </div>
            <div>
              <div className="text-[0.6875rem] font-medium text-text-muted">Tipo</div>
              <div className="mt-1.5">
                <Badge tone={tipo.tone}>{tipo.label}</Badge>
              </div>
            </div>
          </div>
        </section>

        {/* Bloco 2: VEÍCULO E OFICINA */}
        <section className="space-y-2">
          <h3 className="text-[0.6875rem] font-semibold tracking-wider text-text-muted uppercase">
            Veículo e Oficina
          </h3>
          <div className="divide-y divide-divider rounded-xl border border-border bg-surface">
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2 text-sm font-semibold text-text">
                <Car size={15} className="shrink-0 text-text-muted" aria-hidden="true" />
                <span className="truncate">{registro.veiculo_modelo ?? 'N/D'}</span>
              </div>
              <PlacaMercosul placa={registro.veiculo_placa || 'IAI-0000'} size="sm" />
            </div>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2 text-sm font-medium text-text">
                <Wrench size={14} className="shrink-0 text-text-muted" aria-hidden="true" />
                <span className="truncate">{registro.fornecedor_nome ?? 'Oficina não informada'}</span>
              </div>
              <div className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-text-muted">
                <CalendarDays size={13} aria-hidden="true" />
                <span>{formatarData(registro.data_manutencao)}</span>
              </div>
            </div>
          </div>
        </section>

        {/* Bloco 3: DESCRIÇÃO DO SERVIÇO */}
        <section className="space-y-2">
          <h3 className="text-[0.6875rem] font-semibold tracking-wider text-text-muted uppercase">
            Descrição do Serviço
          </h3>
          <div className="rounded-xl border border-border bg-surface px-4 py-3.5">
            <p className="text-[0.8125rem] leading-relaxed whitespace-pre-wrap break-words text-text">
              {registro.descricao || '—'}
            </p>
          </div>
        </section>

        {!podeGerenciar && (
          <p className="text-xs text-text-muted">
            Apenas os gestores da frota deste veículo podem alterar esta manutenção.
          </p>
        )}
      </div>
    </Drawer>
  );
}
