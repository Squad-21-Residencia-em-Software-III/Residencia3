import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Fuel,
  Gauge,
  History,
  Pencil,
  Power,
  PowerOff,
  Users,
} from 'lucide-react';
import { Alert, Badge, Button, Drawer, PlacaMercosul, type BadgeTone } from '../../components/ui';
import type { Veiculo } from '../../types/veiculo';
import type { Manutencao } from '../../types/manutencao';
import type { Abastecimento } from '../../types/abastecimento';
import type { Multa } from '../../types/multa';
import { ApiError } from '../../services/api/http';
import { manutencoesApi } from '../../services/api/manutencoesApi';
import { abastecimentosApi } from '../../services/api/abastecimentosApi';
import { multasApi } from '../../services/api/multasApi';
import { cn } from '../../utils/cn';
import { recursoAtivo } from '../../config/recursosBackend';
import { rotuloCapacidade } from '../../utils/capacidadeVeiculo';
import { usePermissao } from '../../utils/permissoes';
import { SecaoDocumentosVeiculo } from './SecaoDocumentosVeiculo';

interface DrawerDetalhesVeiculoProps {
  veiculo: Veiculo | null;
  onClose: () => void;
  onAbrirManutencoes?: (veiculo: Veiculo) => void;
  onNovoAbastecimento?: (veiculo: Veiculo) => void;
  onNovaMulta?: (veiculo: Veiculo) => void;
  onEditar?: (veiculo: Veiculo) => void;
  /** Inativar ou reativar (SCRUM-407); só para quem gerencia a frota do veículo. */
  onAlterarSituacao?: (veiculo: Veiculo) => void;
  onAccessLost?: (erro: unknown) => void;
}

const ROTULO_STATUS: Record<string, string> = {
  DISPONIVEL: 'Disponível',
  RESERVADO: 'Reservado',
  EM_USO: 'Em Uso',
  MANUTENCAO: 'Em Manutenção',
  INATIVO: 'Inativo',
};

function obterBadgeToneStatus(status: string): BadgeTone {
  switch (status) {
    case 'DISPONIVEL':
      return 'success';
    case 'MANUTENCAO':
      return 'danger';
    case 'EM_VIAGEM':
    case 'ALOCADO':
      return 'info';
    case 'RESERVADO':
      return 'warning';
    case 'EM_USO':
      return 'info';
    case 'INATIVO':
    default:
      return 'neutral';
  }
}

export function DrawerDetalhesVeiculo({
  veiculo,
  onClose,
  onNovoAbastecimento,
  onNovaMulta,
  onEditar,
  onAlterarSituacao,
  onAccessLost,
}: DrawerDetalhesVeiculoProps) {
  const navigate = useNavigate();
  const { pode, podeVerDetalhesDaFrota } = usePermissao();
  // Retém o último estado do veículo para saída suave no fechamento (350ms)
  const [veiculoState, setVeiculoState] = useState<Veiculo | null>(veiculo);
  // Gestor só vê km, custos e históricos da própria frota; da outra, só a consulta básica
  const veDetalhes = podeVerDetalhesDaFrota(veiculoState?.tipo_frota);
  // Cada histórico só é consultado por quem tem acesso a ele (a API responde 403 aos demais)
  const veManutencoes = veDetalhes && pode('manutencoes.acessar');
  const veAbastecimentos = veDetalhes && pode('abastecimentos.acessar');
  const veMultas = veDetalhes && pode('multas.acessar');
  const gerenciaDocumentos = veDetalhes && pode('documentos.gerenciar');
  // Lotação da cabine SVO (SCRUM-175/181), separada da capacidade de corpos
  const mostraCabine = veiculoState?.tipo_frota === 'SVO' && recursoAtivo('lotacaoCabine');

  useEffect(() => {
    if (veiculo) {
      setVeiculoState(veiculo);
    }
  }, [veiculo]);

  const [manutencoes, setManutencoes] = useState<Manutencao[]>([]);
  const [abastecimentos, setAbastecimentos] = useState<Abastecimento[]>([]);
  const [multas, setMultas] = useState<Multa[]>([]);
  const [erroManutencoes, setErroManutencoes] = useState<string | null>(null);
  const [erroAbastecimentos, setErroAbastecimentos] = useState<string | null>(null);
  const [erroMultas, setErroMultas] = useState<string | null>(null);

  const requisicaoHistoricoRef = useRef(0);

  const carregarDadosHistorico = useCallback(async () => {
    if (!veiculoState) return;
    const requisicaoId = ++requisicaoHistoricoRef.current;
    const veiculoIdAlvo = veiculoState.id;
    setErroManutencoes(null);
    setErroAbastecimentos(null);
    setErroMultas(null);

    const [mRes, aRes, muRes] = await Promise.allSettled([
      veManutencoes ? manutencoesApi.listarPorVeiculo(veiculoIdAlvo) : Promise.resolve([]),
      veAbastecimentos ? abastecimentosApi.listarPorVeiculo(veiculoIdAlvo) : Promise.resolve([]),
      veMultas ? multasApi.listar() : Promise.resolve([]),
    ]);

    if (requisicaoHistoricoRef.current !== requisicaoId) return;

    const falhaAutorizacao = [mRes, aRes, muRes].find(
      (res): res is PromiseRejectedResult =>
        res.status === 'rejected' &&
        res.reason instanceof ApiError &&
        (res.reason.status === 401 || res.reason.status === 403),
    );
    if (falhaAutorizacao) {
      setManutencoes([]);
      setAbastecimentos([]);
      setMultas([]);
      onAccessLost?.(falhaAutorizacao.reason);
      return;
    }

    if (mRes.status === 'fulfilled') {
      setManutencoes(mRes.value);
    } else {
      setErroManutencoes('Falha ao consultar histórico de manutenções.');
    }

    if (aRes.status === 'fulfilled') {
      setAbastecimentos(aRes.value);
    } else {
      setErroAbastecimentos('Falha ao consultar abastecimentos do veículo.');
    }

    if (muRes.status === 'fulfilled') {
      setMultas(muRes.value.filter((m) => m.veiculo_id === veiculoIdAlvo));
    } else {
      setErroMultas('Falha ao consultar multas do veículo.');
    }
  }, [veiculoState, veManutencoes, veAbastecimentos, veMultas, onAccessLost]);

  useEffect(() => {
    void carregarDadosHistorico();
    return () => {
      requisicaoHistoricoRef.current += 1;
    };
  }, [carregarDadosHistorico]);

  const dadosVeiculo = useMemo(() => {
    if (!veiculoState) return null;

    const totalGastoManutencao = manutencoes.reduce((acc, m) => acc + Number(m.custo || 0), 0);
    const totalGastoCombustivel = abastecimentos.reduce(
      (acc, a) => acc + Number(a.valor_total || 0),
      0,
    );
    // A API devolve do mais recente para o mais antigo (SCRUM-404)
    const ultimasManutencoes = manutencoes.slice(0, 3);
    const ultimosAbastecimentos = abastecimentos.slice(0, 3);
    const multasPendentes = multas.filter((m) => m.status_pagamento === 'PENDENTE');

    return {
      manutencoes,
      abastecimentos,
      multas,
      multasPendentes,
      totalGastoManutencao,
      totalGastoCombustivel,
      ultimasManutencoes,
      ultimosAbastecimentos,
    };
  }, [veiculoState, manutencoes, abastecimentos, multas]);

  if (!veiculoState) return null;
  const inativo = veiculoState.status === 'INATIVO';

  return (
    <Drawer
      telaInteira
      isOpen={Boolean(veiculo)}
      onClose={onClose}
      title={
        <div className="flex items-center gap-3">
          <PlacaMercosul placa={veiculoState.placa} size="md" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base font-bold text-text truncate">
                {veiculoState.modelo}
              </h2>
              <span
                className={cn(
                  'rounded px-2 py-0.5 text-[0.625rem] font-bold tracking-wide uppercase',
                  veiculoState.tipo_frota === 'SVO'
                    ? 'bg-purple-bg text-purple'
                    : 'bg-info-bg text-info',
                )}
              >
                Frota {veiculoState.tipo_frota}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-text-muted">
              <span>Status:</span>
              <Badge tone={obterBadgeToneStatus(veiculoState.status)}>
                {ROTULO_STATUS[veiculoState.status] ?? veiculoState.status}
              </Badge>
            </div>
          </div>
        </div>
      }
      footer={onEditar || onAlterarSituacao ? (
        <div className="flex w-full flex-wrap items-center justify-end gap-3">
          {onAlterarSituacao && (
            <Button
              variant={inativo ? 'outline' : 'danger-outline'}
              size="sm"
              onClick={() => onAlterarSituacao(veiculoState)}
            >
              {inativo ? (
                <><Power size={13} className="mr-1" aria-hidden="true" /> Reativar Veículo</>
              ) : (
                <><PowerOff size={13} className="mr-1" aria-hidden="true" /> Inativar Veículo</>
              )}
            </Button>
          )}
          {onEditar && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              onClose();
              onEditar(veiculoState);
            }}
          >
            <Pencil size={13} className="mr-1" /> Editar Veículo
          </Button>
          )}
        </div>
      ) : undefined}
    >
      <div className="flex flex-col gap-6">
        {inativo && (
          <Alert tone="warning">
            Veículo inativo: fora de circulação, não pode ser agendado, alocado nem abastecido. Manutenções continuam
            permitidas e o histórico está disponível abaixo.
          </Alert>
        )}
        {/* 1. Barra de Ações Rápidas (só as que o perfil pode usar neste veículo) */}
        {(onNovoAbastecimento || onNovaMulta) && (
          <div>
            <div className="mb-2.5 text-[0.6875rem] font-bold tracking-wider text-text-subtle uppercase">
              Ações Rápidas do Veículo
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {onNovoAbastecimento && (
                <Button
                  variant="outline"
                  size="sm"
                  className="justify-center"
                  onClick={() => {
                    onClose();
                    onNovoAbastecimento?.(veiculoState);
                  }}
                >
                  <Fuel size={14} className="mr-1.5 text-primary" /> Registrar Abastecimento
                </Button>
              )}

              {onNovaMulta && (
                <Button
                  variant="outline"
                  size="sm"
                  className="justify-center"
                  onClick={() => {
                    onClose();
                    onNovaMulta?.(veiculoState);
                  }}
                >
                  <AlertTriangle size={14} className="mr-1.5 text-danger" /> Registrar Multa
                </Button>
              )}
            </div>
          </div>
        )}

        {/* 2. Cartões de Resumo Técnico & Quilometragem */}
        <div className={veDetalhes || mostraCabine ? 'grid grid-cols-2 gap-3' : 'grid grid-cols-1 gap-3'}>
          {veDetalhes && (
            <div className="rounded-xl border border-border bg-surface-alt p-3.5">
              <div className="flex items-center gap-1.5 text-xs text-text-muted">
                <Gauge size={14} className="text-primary" />
                <span>Quilometragem Atual</span>
              </div>
              <div className="mt-1 font-display text-lg font-bold text-text">
                {veiculoState.km_atual?.toLocaleString('pt-BR') ?? '0'}{' '}
                <span className="text-xs font-normal text-text-muted">km</span>
              </div>
            </div>
          )}

          <div className="rounded-xl border border-border bg-surface-alt p-3.5">
            <div className="flex items-center gap-1.5 text-xs text-text-muted">
              <Users size={14} className="text-primary" />
              <span>Capacidade Máxima</span>
            </div>
            <div className="mt-1 font-display text-lg font-bold text-text">
              {veiculoState.capacidade_maxima != null ? rotuloCapacidade(veiculoState) : '—'}
            </div>
          </div>

          {/* Cabine SVO em indicador separado: pessoas e corpos não se somam */}
          {mostraCabine && (
            <div
              className={
                veDetalhes
                  ? 'col-span-2 rounded-xl border border-border bg-surface-alt p-3.5'
                  : 'rounded-xl border border-border bg-surface-alt p-3.5'
              }
            >
              <div className="flex items-center gap-1.5 text-xs text-text-muted">
                <Users size={14} className="text-primary" />
                <span>Lotação da Cabine</span>
              </div>
              <div className="mt-1 font-display text-lg font-bold text-text">
                {veiculoState.lotacao_cabine != null ? (
                  <>
                    {veiculoState.lotacao_cabine}{' '}
                    <span className="text-xs font-normal text-text-muted">
                      {veiculoState.lotacao_cabine === 1 ? 'pessoa' : 'pessoas'}, com o motorista
                    </span>
                  </>
                ) : (
                  <span className="text-sm font-normal text-text-muted">Não informada</span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 3. Indicadores de Custo Acumulado */}
        {(veManutencoes || veAbastecimentos) && (
          <div className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
            <div className="mb-3 text-[0.6875rem] font-bold tracking-wider text-text-subtle uppercase">
              Investimento no Veículo
            </div>
            <div className="grid grid-cols-2 gap-4">
              {veManutencoes && (
                <div>
                  <div className="text-xs text-text-muted">Gasto em Manutenção</div>
                  {erroManutencoes ? (
                    <div className="mt-0.5 text-xs text-danger font-medium">{erroManutencoes}</div>
                  ) : (
                    <>
                      <div className="mt-0.5 font-display text-base font-bold text-primary">
                        {dadosVeiculo?.totalGastoManutencao.toLocaleString('pt-BR', {
                          style: 'currency',
                          currency: 'BRL',
                        })}
                      </div>
                      <div className="text-[0.6875rem] text-text-subtle">
                        {dadosVeiculo?.manutencoes.length ?? 0} ordens registradas
                      </div>
                    </>
                  )}
                </div>
              )}

              {veAbastecimentos && (
                <div>
                  <div className="text-xs text-text-muted">Gasto em Combustível</div>
                  {erroAbastecimentos ? (
                    <div className="mt-0.5 text-xs text-danger font-medium">{erroAbastecimentos}</div>
                  ) : (
                    <>
                      <div className="mt-0.5 font-display text-base font-bold text-success">
                        {dadosVeiculo?.totalGastoCombustivel.toLocaleString('pt-BR', {
                          style: 'currency',
                          currency: 'BRL',
                        })}
                      </div>
                      <div className="text-[0.6875rem] text-text-subtle">
                        {dadosVeiculo?.abastecimentos.length ?? 0} abastecimentos
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Documentos e vencimentos (SCRUM-402) */}
        {gerenciaDocumentos && veiculoState && <SecaoDocumentosVeiculo veiculoId={veiculoState.id} />}

        {/* 4. Histórico Recente de Manutenções */}
        {veManutencoes && (
          <div>
            <div className="mb-2.5 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[0.6875rem] font-bold tracking-wider text-text-subtle uppercase">
                <History size={13} /> Últimas Manutenções
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  navigate('/manutencoes');
                }}
                className="cursor-pointer text-xs font-semibold text-primary hover:underline"
              >
                Ver todas na aba de manutenções ({dadosVeiculo?.manutencoes.length ?? 0})
              </button>
            </div>

            {erroManutencoes ? (
              <div className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-center text-xs text-danger">
                <p className="m-0 font-medium">{erroManutencoes}</p>
                <button
                  type="button"
                  onClick={carregarDadosHistorico}
                  className="mt-1 font-semibold underline cursor-pointer"
                >
                  Tentar novamente
                </button>
              </div>
            ) : !dadosVeiculo?.ultimasManutencoes.length ? (
              <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-text-muted">
                Nenhuma manutenção registrada para este veículo.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {dadosVeiculo.ultimasManutencoes.map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-alt p-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-text">
                          {m.tipo_manutencao === 'PREVENTIVA' ? 'Preventiva' : 'Corretiva'}
                        </span>
                        <span className="text-[0.625rem] text-text-subtle">
                          {new Date(m.data_manutencao).toLocaleDateString('pt-BR', {
                            timeZone: 'UTC',
                          })}
                        </span>
                      </div>
                      <div className="truncate text-xs text-text-muted" title={m.descricao}>
                        {m.descricao}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-xs font-bold text-text">
                        {Number(m.custo).toLocaleString('pt-BR', {
                          style: 'currency',
                          currency: 'BRL',
                        })}
                      </div>
                      <span
                        className={cn(
                          'text-[0.625rem] font-semibold',
                          m.status === 'CONCLUIDA'
                            ? 'text-success'
                            : m.status === 'EM_ANDAMENTO'
                              ? 'text-info'
                              : 'text-warning',
                        )}
                      >
                        {m.status === 'CONCLUIDA'
                          ? 'Concluída'
                          : m.status === 'EM_ANDAMENTO'
                            ? 'Em Oficina'
                            : 'Agendada'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 5. Alertas & Multas Pendentes (se houver) */}
        {erroMultas && (
          <div className="rounded-xl border border-danger/30 bg-danger-soft p-3 text-xs text-danger flex items-center justify-between">
            <span>{erroMultas}</span>
            <button
              type="button"
              onClick={carregarDadosHistorico}
              className="font-semibold underline cursor-pointer"
            >
              Tentar novamente
            </button>
          </div>
        )}
        {dadosVeiculo && dadosVeiculo.multasPendentes.length > 0 && (
          <div className="rounded-xl border border-danger/25 bg-danger-soft p-4">
            <div className="flex items-center gap-2 text-danger-strong font-bold text-xs">
              <AlertTriangle size={15} />
              <span>{dadosVeiculo.multasPendentes.length} Multa(s) Pendente(s)</span>
            </div>
            <p className="mt-1 text-xs text-danger-strong">
              Este veículo possui infrações aguardando quitação ou indicação de condutor.
            </p>
          </div>
        )}
      </div>
    </Drawer>
  );
}
