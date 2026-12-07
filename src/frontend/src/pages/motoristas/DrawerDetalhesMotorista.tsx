import { useState } from 'react';
import type { ReactNode } from 'react';
import { IdCard, Pencil, ShieldCheck } from 'lucide-react';
import { Avatar, Badge, Button, Drawer, IdBadge, type BadgeTone } from '../../components/ui';
import { IndicadorCnh } from '../../components/IndicadorCnh';
import { IndicadorConferenciaCnh } from '../../components/IndicadorConferenciaCnh';
import type { Motorista, StatusMotorista, UsuarioElegivel } from '../../types/motorista';
import { dataCivilValida, mascararCnh } from '../../utils/cnh';
import { AVISO_FONTE_CNH } from '../../utils/situacaoCnh';

/** Item exibido: motorista com CNH cadastrada ou usuário motorista ainda sem CNH (SCRUM-314). */
export type ItemEquipe =
  | { tipo: 'motorista'; motorista: Motorista }
  | { tipo: 'pendente'; usuario: UsuarioElegivel };

interface DrawerDetalhesMotoristaProps {
  /** Item exibido; null fecha o painel. */
  item: ItemEquipe | null;
  statusMap: Record<StatusMotorista, { label: string; tone: BadgeTone }>;
  /** Mostra a conferência da CNH (recurso ativo e motorista dentro da operação de quem consulta). */
  mostrarConferencia: boolean;
  podeEditar: boolean;
  podeConferir: boolean;
  onClose: () => void;
  onEditar: (motorista: Motorista) => void;
  onConferencias: (motorista: Motorista) => void;
  onCadastrarCnh: (usuario: UsuarioElegivel) => void;
}

function formatarData(iso: string) {
  if (!dataCivilValida(iso)) return '—';
  const [ano, mes, dia] = iso.split('-');
  return `${dia}/${mes}/${ano}`;
}

/**
 * Detalhes de um integrante da equipe em painel lateral. A CNH aparece mascarada (só os 4 dígitos
 * finais, SCRUM-308); as ações seguem as mesmas permissões dos botões da tabela.
 */
export function DrawerDetalhesMotorista({
  item,
  statusMap,
  mostrarConferencia,
  podeEditar,
  podeConferir,
  onClose,
  onEditar,
  onConferencias,
  onCadastrarCnh,
}: DrawerDetalhesMotoristaProps) {
  // Mantém o último item enquanto o painel anima o fechamento
  const [ultimo, setUltimo] = useState<ItemEquipe | null>(item);
  if (item && item !== ultimo) setUltimo(item);

  const atual = item ?? ultimo;
  if (!atual) return null;

  const nome = atual.tipo === 'motorista' ? atual.motorista.nome : atual.usuario.nome;
  const tipo =
    atual.tipo === 'motorista' ? atual.motorista.tipo_motorista : atual.usuario.perfil === 'MOTORISTA_SVO' ? 'SVO' : 'FROTA';

  const linha = (rotulo: string, valor: ReactNode) => (
    <div className="flex items-start justify-between gap-4 py-2">
      <dt className="text-xs text-text-muted">{rotulo}</dt>
      <dd className="text-right text-[0.8125rem] font-semibold text-text">{valor}</dd>
    </div>
  );

  let conteudo: ReactNode;
  let acoes: ReactNode = null;

  if (atual.tipo === 'pendente') {
    const usuario = atual.usuario;
    conteudo = (
      <>
        <dl className="divide-y divide-divider rounded-lg border border-border px-4">
          {linha('Status', <Badge tone="warning">CNH pendente</Badge>)}
          {linha('CNH', <span className="font-normal text-text-muted">Não cadastrada</span>)}
        </dl>
        <p className="text-xs text-text-muted">
          O usuário tem perfil de motorista, mas só entra na escala e nos seletores de viagem depois que a CNH for
          cadastrada.
        </p>
      </>
    );
    if (podeEditar) {
      acoes = (
        <Button variant="primary" onClick={() => onCadastrarCnh(usuario)}>
          <IdCard size={15} className="mr-1.5" aria-hidden="true" />
          Cadastrar CNH
        </Button>
      );
    }
  } else {
    const motorista = atual.motorista;
    const status = statusMap[motorista.status] ?? { label: motorista.status, tone: 'neutral' as BadgeTone };
    conteudo = (
      <>
        <dl className="divide-y divide-divider rounded-lg border border-border px-4">
          {linha('Status', <Badge tone={status.tone}>{status.label}</Badge>)}
          {linha('Número da CNH', <IdBadge id={mascararCnh(motorista.cnh_final)} />)}
          {linha('Categoria', motorista.categoria_cnh)}
          {linha('Validade da CNH', formatarData(motorista.validade_cnh))}
          {linha(
            'Situação da CNH',
            <span className="inline-flex justify-end text-left">
              <IndicadorCnh indicacao={motorista.situacao_cnh} mostrarDetalhe />
            </span>,
          )}
          {motorista.impedimento_cnh_no_periodo &&
            linha('Impedimento no período', <span className="font-normal">{motorista.impedimento_cnh_no_periodo}</span>)}
          {mostrarConferencia &&
            linha(
              'Conferência',
              <span className="inline-flex justify-end text-left">
                <IndicadorConferenciaCnh resumo={motorista.conferencia_cnh} />
              </span>,
            )}
        </dl>
        <p className="text-xs text-text-muted">{AVISO_FONTE_CNH}</p>
      </>
    );
    acoes = (
      <>
        {podeConferir && motorista.conferencia_cnh && (
          <Button variant="outline" onClick={() => onConferencias(motorista)}>
            <ShieldCheck size={15} className="mr-1.5" aria-hidden="true" />
            Conferências
          </Button>
        )}
        {podeEditar && (
          <Button variant="primary" onClick={() => onEditar(motorista)}>
            <Pencil size={15} className="mr-1.5" aria-hidden="true" />
            Editar CNH
          </Button>
        )}
      </>
    );
  }

  return (
    <Drawer
      telaInteira
      isOpen={item !== null}
      onClose={onClose}
      width="max-w-[440px]"
      title={
        <div className="flex items-center gap-2.5">
          <Avatar name={nome} />
          <span>{nome}</span>
        </div>
      }
      subtitle={`Motorista ${tipo === 'SVO' ? 'SVO' : 'Frota'}`}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Fechar
          </Button>
          {acoes}
        </div>
      }
    >
      <div className="grid gap-4">
        <div>
          <Badge tone={tipo === 'SVO' ? 'purple' : 'neutral'}>{tipo}</Badge>
        </div>
        {conteudo}
      </div>
    </Drawer>
  );
}
