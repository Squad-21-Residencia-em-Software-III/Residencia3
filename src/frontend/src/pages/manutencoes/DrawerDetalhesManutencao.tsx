import { useState } from 'react';
import type { ReactNode } from 'react';
import { CalendarDays, CheckCircle2, Pencil, PlayCircle, Trash2, Wrench } from 'lucide-react';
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
          <Button variant="outline" onClick={() => onEditar(registro)}>
            <Pencil size={15} className="mr-1.5" aria-hidden="true" />
            Editar
          </Button>
          {registro.status === 'AGENDADA' && (
            <Button variant="primary" onClick={() => onIniciar(registro.id)}>
              <PlayCircle size={15} className="mr-1.5" aria-hidden="true" />
              Iniciar
            </Button>
          )}
          {registro.status === 'EM_ANDAMENTO' && (
            <Button variant="primary" onClick={() => onConcluir(registro.id)}>
              <CheckCircle2 size={15} className="mr-1.5" aria-hidden="true" />
              Concluir
            </Button>
          )}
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

  return (
    <Drawer
      telaInteira
      isOpen={manutencao !== null}
      onClose={onClose}
      width="max-w-[460px]"
      title={
        <div className="flex items-center gap-2.5">
          <span>Manutenção</span>
          <IdBadge id={`#${registro.id}`} />
        </div>
      }
      subtitle={`${registro.veiculo_tipo_frota === 'SVO' ? 'Frota SVO' : 'Frota Administrativa'} · ${formatarData(registro.data_manutencao)}`}
      footer={rodape}
    >
      <div className="grid gap-4">
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-lg border border-border bg-surface-alt px-4 py-3">
            <div className="text-[0.6875rem] font-semibold text-text-muted uppercase">Status</div>
            <div className="mt-1.5">
              <Badge tone={status.tone}>{status.label}</Badge>
            </div>
          </div>
          <div className="rounded-lg border border-border bg-surface-alt px-4 py-3">
            <div className="text-[0.6875rem] font-semibold text-text-muted uppercase">Custo</div>
            <div className="mt-1 font-display text-xl font-bold text-text">
              {moeda(Number(registro.custo || 0))}
            </div>
          </div>
        </div>

        <dl className="divide-y divide-divider rounded-lg border border-border px-4">
          {linha(
            'Veículo',
            <span className="inline-flex flex-col items-end gap-1">
              <PlacaMercosul placa={registro.veiculo_placa || 'IAI-0000'} size="sm" />
              {registro.veiculo_modelo && (
                <span className="text-xs font-normal text-text-muted">{registro.veiculo_modelo}</span>
              )}
            </span>,
          )}
          {linha('Tipo', <Badge tone={tipo.tone}>{tipo.label}</Badge>)}
          {linha(
            'Data',
            <span className="inline-flex items-center gap-1.5">
              <CalendarDays size={13} aria-hidden="true" /> {formatarData(registro.data_manutencao)}
            </span>,
          )}
          {linha(
            'Oficina',
            <span className="inline-flex items-center gap-1.5">
              <Wrench size={13} aria-hidden="true" /> {registro.fornecedor_nome ?? '—'}
            </span>,
          )}
        </dl>

        <div className="rounded-lg border border-border px-4 py-3">
          <div className="text-xs text-text-muted">Descrição do serviço</div>
          <p className="mt-1 text-[0.8125rem] whitespace-pre-wrap break-words text-text">
            {registro.descricao || '—'}
          </p>
        </div>

        {!podeGerenciar && (
          <p className="text-xs text-text-muted">
            Apenas os gestores da frota deste veículo podem alterar esta manutenção.
          </p>
        )}
      </div>
    </Drawer>
  );
}
