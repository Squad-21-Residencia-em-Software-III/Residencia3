import { useEffect, useState } from 'react';
import { Calendar, Camera, Download, Flag, MapPin, Play } from 'lucide-react';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Drawer,
  PlacaMercosul,
  type BadgeTone,
} from '../../components/ui';
import {
  chaveViagem,
  rotuloStatusViagem,
  viagemEmCurso,
  type StatusViagem,
  type Viagem,
} from '../../types/viagem';
import {
  HistoricoGeograficoViagem,
  podeVerHistorico,
  viagemTemHistorico,
} from './HistoricoGeograficoViagem';

import { PainelRoteiroSvo, type AcessoRoteiroSvo } from './PainelRoteiroSvo';
import { editorParadasDisponivel } from '../../components/roteiro/EditorRoteiro';
import { useAuth } from '../../contexts/AuthContext';
import { usePermissao } from '../../utils/permissoes';
import { viagensApi } from '../../services/api/viagensApi';
import { SecaoRoteiroAdministrativo } from '../solicitacoes/SecaoRoteiroAdministrativo';
import { SecaoDispensasGpsGestor } from './SecaoDispensasGpsGestor';

interface DrawerDetalhesViagemProps {
  viagem: Viagem | null;
  acessoRoteiroSvo?: AcessoRoteiroSvo;
  somentePropria?: boolean;
  /** Motorista no celular: rodapé com voltar e a ação do momento, em botões grandes. */
  compacto?: boolean;
  onClose: () => void;
  onIniciar?: (viagem: Viagem) => void;
  onRegistrarChegada?: (viagem: Viagem) => Promise<void>;
  registrandoChegada?: boolean;
  mensagemSucesso?: string | null;
  mensagemErro?: string | null;
  onFinalizar?: (viagem: Viagem) => void;
  onCancelar?: (viagem: Viagem) => void;
  /** Fotos do odômetro (SCRUM-203); só é passado a quem pode vê-las na operação da viagem. */
  onVerFotos?: (viagem: Viagem) => void;
  /** Nova versão do roteiro publicada: a lista atrás da gaveta recarrega origem, destino e distância. */
  onRoteiroRevisado?: () => void;
}

function obterBadgeToneStatus(status: StatusViagem): BadgeTone {
  switch (status) {
    case 'EM_ANDAMENTO':
      return 'info';
    case 'NO_LOCAL':
      return 'warning';
    case 'AGENDADA':
      return 'purple';
    case 'CONCLUIDA':
      return 'success';
    case 'CANCELADA':
    default:
      return 'neutral';
  }
}

function formatarHoraCurta(isoString?: string | null): string {
  if (!isoString) return '—';
  const data = new Date(isoString);
  if (isNaN(data.getTime())) return '—';
  const dia = String(data.getDate()).padStart(2, '0');
  const mes = String(data.getMonth() + 1).padStart(2, '0');
  const horas = String(data.getHours()).padStart(2, '0');
  const minutos = String(data.getMinutes()).padStart(2, '0');
  return `${dia}/${mes} · ${horas}:${minutos}`;
}

function calcularDuracaoViagem(saida?: string | null, chegada?: string | null): string | null {
  if (!saida || !chegada) return null;
  const dSaida = new Date(saida);
  const dChegada = new Date(chegada);
  const diffMs = dChegada.getTime() - dSaida.getTime();
  if (isNaN(diffMs) || diffMs <= 0) return null;
  const totalMinutos = Math.floor(diffMs / (1000 * 60));
  const horas = Math.floor(totalMinutos / 60);
  const minutos = totalMinutos % 60;
  if (horas === 0) return `${minutos}min`;
  if (minutos === 0) return `${horas}h`;
  return `${horas}h ${minutos}min`;
}

export function DrawerDetalhesViagem({
  viagem: viagemProp,
  acessoRoteiroSvo,
  onClose,
  onIniciar,
  onRegistrarChegada,
  registrandoChegada = false,
  mensagemSucesso,
  mensagemErro,
  onFinalizar,
  onCancelar,
  onVerFotos,
  somentePropria = false,
  compacto = false,
  onRoteiroRevisado,
}: DrawerDetalhesViagemProps) {
  const { usuario, autorizacao, versaoSessao } = useAuth();
  const { podeNaFrota } = usePermissao();
  const gestorDaFrota = podeNaFrota('viagens.cancelar', 'ADMINISTRATIVA');
  const gestorSvo = podeNaFrota('viagens.cancelar', 'SVO');
  const [viagemState, setViagemState] = useState<Viagem | null>(viagemProp);
  const [revisaoRoteiro, setRevisaoRoteiro] = useState(0);
  const [roteiroIndisponivel, setRoteiroIndisponivel] = useState(false);
  const [finalidadeExpandida, setFinalidadeExpandida] = useState(false);
  const [baixandoFicha, setBaixandoFicha] = useState(false);
  const [erroFicha, setErroFicha] = useState<string | null>(null);

  useEffect(() => {
    if (viagemProp) {
      setViagemState(viagemProp);
    }
    setRoteiroIndisponivel(false);
    setFinalidadeExpandida(false);
    setErroFicha(null);
  }, [viagemProp]);

  const viagem = viagemProp ?? viagemState;
  if (!viagem) return null;

  // Histórico geográfico (SCRUM-294): nunca na visão de quem só pediu a viagem (Q55)
  const exibirHistorico =
    !somentePropria &&
    viagemTemHistorico(viagem) &&
    podeVerHistorico(usuario?.perfil, viagem, autorizacao);

  const kmRodados =
    viagem.km_final !== null && viagem.km_final !== undefined && viagem.km_inicial !== null
      ? viagem.km_final - viagem.km_inicial
      : null;

  const duracao = calcularDuracaoViagem(
    viagem.data_hora_efetiva_saida,
    viagem.data_hora_efetiva_chegada,
  );

  const dataHoraPartida = viagem.data_hora_efetiva_saida ?? viagem.inicio_previsto ?? null;
  const rotuloSaida = viagem.data_hora_efetiva_saida ? 'Saída' : 'Saída prevista';
  const textoSaida = dataHoraPartida
    ? `${rotuloSaida}: ${formatarHoraCurta(dataHoraPartida).replace(' · ', ' às ')}`
    : null;
  const exibirRoteiroAdministrativo = Boolean(
    viagem.tipo_operacao === 'ADMINISTRATIVA' &&
      gestorDaFrota &&
      !somentePropria &&
      editorParadasDisponivel() &&
      !roteiroIndisponivel,
  );

  const subtitulo = `${
    viagem.tipo_operacao === 'ADMINISTRATIVA' ? 'Frota Administrativa' : 'Serviço SVO'
  } · Solicitação #${viagem.solicitacao_id}`;

  const temCancelar = viagem.status === 'AGENDADA' && Boolean(onCancelar) && !somentePropria;
  const temVerFotos =
    Boolean(onVerFotos) && viagem.status !== 'AGENDADA' && viagem.status !== 'CANCELADA';
  const temIniciar = viagem.status === 'AGENDADA' && Boolean(onIniciar);
  const temRegistrarChegada =
    !somentePropria &&
    viagem.tipo_operacao === 'SVO' &&
    viagem.status === 'EM_ANDAMENTO' &&
    Boolean(onRegistrarChegada);
  const temFinalizar = viagemEmCurso(viagem.status) && Boolean(onFinalizar);
  const temAcoesRodape =
    temCancelar || temVerFotos || temIniciar || temRegistrarChegada || temFinalizar;

  return (
    <Drawer
      telaInteira
      isOpen={Boolean(viagemProp)}
      onClose={onClose}
      width="max-w-[460px]"
      title={
        <div className="flex items-center gap-2.5">
          <span>Viagem #{viagem.id}</span>
          <Badge tone={obterBadgeToneStatus(viagem.status)}>{rotuloStatusViagem(viagem)}</Badge>
        </div>
      }
      subtitle={subtitulo}
      headerActions={
        !somentePropria && !compacto ? (
          <button
            type="button"
            disabled={baixandoFicha}
            aria-busy={baixandoFicha}
            aria-label={baixandoFicha ? 'Gerando ficha da viagem' : 'Baixar Ficha'}
            title="Baixar ficha da viagem em PDF"
            onClick={async () => {
              setErroFicha(null);
              setBaixandoFicha(true);
              try {
                await viagensApi.baixarFicha(viagem);
              } catch (erro) {
                setErroFicha(erro instanceof Error ? erro.message : 'Não foi possível baixar a ficha.');
              } finally {
                setBaixandoFicha(false);
              }
            }}
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border bg-surface text-text-subtle transition-colors hover:bg-surface-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Download size={15} aria-hidden="true" />
          </button>
        ) : undefined
      }
      footer={
        compacto ? (
          <div className="flex gap-2 [&>button]:min-h-13 [&>button]:px-4 [&>button:last-child]:flex-1">
            <Button variant="outline" onClick={onClose}>
              Voltar
            </Button>
            {viagem.status === 'AGENDADA' && onIniciar && (
              <Button onClick={() => onIniciar(viagem)}>
                <Play size={18} aria-hidden="true" /> Iniciar
              </Button>
            )}
            {viagem.tipo_operacao === 'SVO' &&
            viagem.status === 'EM_ANDAMENTO' &&
            onRegistrarChegada ? (
              <Button disabled={registrandoChegada} onClick={() => void onRegistrarChegada(viagem)}>
                <MapPin size={18} aria-hidden="true" /> Cheguei ao local
              </Button>
            ) : (
              viagemEmCurso(viagem.status) &&
              onFinalizar && (
                <Button disabled={registrandoChegada} onClick={() => onFinalizar(viagem)}>
                  <Flag size={18} aria-hidden="true" /> Finalizar
                </Button>
              )
            )}
          </div>
        ) : temAcoesRodape ? (
          <div className="flex flex-wrap items-center gap-3 [&>button]:h-11 [&>button]:px-5 [&>button]:text-sm [&>button]:font-semibold">
            {viagem.status === 'AGENDADA' && onCancelar && !somentePropria && (
              <Button
                variant="danger-outline"
                className="shrink-0"
                onClick={() => {
                  onClose();
                  onCancelar(viagem);
                }}
              >
                Cancelar viagem
              </Button>
            )}

            {onVerFotos && viagem.status !== 'AGENDADA' && viagem.status !== 'CANCELADA' && (
              <Button
                variant="outline"
                className="shrink-0"
                onClick={() => {
                  onClose();
                  onVerFotos(viagem);
                }}
              >
                <Camera size={15} className="mr-1.5" /> Fotos do odômetro
              </Button>
            )}

            {!somentePropria &&
              viagem.tipo_operacao === 'SVO' &&
              viagem.status === 'EM_ANDAMENTO' &&
              onRegistrarChegada && (
                <Button
                  variant="outline"
                  className="shrink-0"
                  disabled={registrandoChegada}
                  aria-busy={registrandoChegada}
                  onClick={() => void onRegistrarChegada(viagem)}
                >
                  {registrandoChegada ? 'Registrando chegada…' : 'Cheguei ao local'}
                </Button>
              )}

            {viagem.status === 'AGENDADA' && onIniciar && (
              <Button
                variant="primary"
                className="flex-1 justify-center"
                onClick={() => {
                  onClose();
                  onIniciar(viagem);
                }}
              >
                <Play size={15} className="mr-1.5" /> Iniciar viagem
              </Button>
            )}

            {viagemEmCurso(viagem.status) && onFinalizar && (
              <Button
                variant="primary"
                className="flex-1 justify-center"
                onClick={() => {
                  onClose();
                  onFinalizar(viagem);
                }}
                disabled={registrandoChegada}
              >
                <Flag size={15} className="mr-1.5" /> Finalizar viagem
              </Button>
            )}
          </div>
        ) : undefined
      }
    >
      {mensagemSucesso && <Alert tone="success">{mensagemSucesso}</Alert>}
      {mensagemErro && <Alert tone="danger">{mensagemErro}</Alert>}
      {erroFicha && <Alert tone="danger">Ficha não baixada: {erroFicha}</Alert>}
      <div className="flex flex-col gap-4.5">
        {/* 1. Roteiro + Saída Prevista (no topo, conectado ao cabeçalho) */}
        {viagemProp && viagem.tipo_operacao === 'SVO' && acessoRoteiroSvo && (
          <PainelRoteiroSvo key={viagem.id} ordem={viagem} acesso={acessoRoteiroSvo} />
        )}
        {/* SCRUM-282: roteiro versionado unificado com partida/destino */}
        {viagemProp && exibirRoteiroAdministrativo && (
          <SecaoRoteiroAdministrativo
            key={`${usuario?.id}-${viagem.solicitacao_id}`}
            solicitacaoId={viagem.solicitacao_id}
            podeRevisar={viagem.status === 'AGENDADA' || viagem.status === 'EM_ANDAMENTO'}
            modoUnificado
            origemInicial={viagem.origem}
            destinoInicial={viagem.destino}
            horarioPartida={textoSaida}
            horarioChegada={
              viagem.data_hora_efetiva_chegada
                ? `Chegada: ${formatarHoraCurta(viagem.data_hora_efetiva_chegada).replace(' · ', ' às ')}`
                : null
            }
            onIndisponivel={() => setRoteiroIndisponivel(true)}
            onRevisado={() => {
              setRevisaoRoteiro((atual) => atual + 1);
              onRoteiroRevisado?.();
            }}
          />
        )}
        {viagemProp &&
          !somentePropria &&
          ((viagem.tipo_operacao === 'ADMINISTRATIVA' && gestorDaFrota) ||
            (viagem.tipo_operacao === 'SVO' && gestorSvo)) && (
            <SecaoDispensasGpsGestor
              key={`gps-${usuario?.id}-${viagem.tipo_operacao}-${viagem.id}-${viagem.status}`}
              viagem={viagem}
              revisaoRoteiro={revisaoRoteiro}
            />
          )}
        {/* Card de Trajeto e Horário (quando o roteiro versionado não está ativo) */}
        {!exibirRoteiroAdministrativo && (
          <div className="rounded-2xl border border-primary/20 bg-primary-soft/45 p-4">
            <ol className="relative space-y-3 pl-5">
              <span
                aria-hidden="true"
                className="absolute top-2 bottom-2 left-[5px] w-px bg-primary/25"
              />
              <li className="relative">
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 -left-5 h-2.5 w-2.5 rounded-full border-2 border-primary bg-surface"
                />
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <span className="text-[0.6875rem] font-semibold text-text-subtle">Origem</span>
                </div>
                <div className="mt-0.5 text-sm leading-snug font-semibold break-words text-text">
                  {viagem.origem ?? '—'}
                </div>
              </li>

              <li className="relative">
                <MapPin
                  size={13}
                  aria-hidden="true"
                  className="absolute top-1 -left-[22px] text-primary"
                />
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <span className="text-[0.6875rem] font-semibold text-text-subtle">Destino</span>
                  {viagem.data_hora_efetiva_chegada && (
                    <span className="text-xs font-semibold text-success">
                      Chegada: {formatarHoraCurta(viagem.data_hora_efetiva_chegada)}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 text-sm leading-snug font-semibold break-words text-text">
                  {viagem.destino ?? '—'}
                </div>
              </li>
            </ol>
            {textoSaida && (
              <div className="mt-3 flex items-center gap-1.5 border-t border-primary/15 pt-2.5 text-xs font-medium text-text-strong">
                <Calendar size={13} aria-hidden="true" className="shrink-0 text-primary" />
                <span>{textoSaida}</span>
              </div>
            )}
          </div>
        )}

        {/* 2. Card de Execução (Motorista + Veículo em container sutil) */}
        {!somentePropria && (
          <div className="grid grid-cols-[minmax(0,44%)_minmax(0,56%)] items-center gap-2.5 rounded-xl border border-divider bg-surface p-3.5">
            {/* Motorista */}
            <div className="flex min-w-0 items-center gap-2">
              <Avatar name={viagem.motorista_nome} size={36} />
              <div className="min-w-0">
                <div className="text-[0.6875rem] leading-none font-medium text-text-subtle">
                  Motorista
                </div>
                <div className="mt-1 truncate font-display text-sm font-bold text-text">
                  {viagem.motorista_nome}
                </div>
              </div>
            </div>

            {/* Veículo / Placa */}
            <div className="flex min-w-0 items-center gap-2">
              <PlacaMercosul placa={viagem.veiculo_placa} />
              <div className="min-w-0">
                <div className="text-[0.6875rem] leading-none font-medium text-text-subtle">
                  Veículo
                </div>
                <div
                  className="mt-1 truncate text-sm font-bold text-text"
                  title={`${viagem.veiculo_modelo} · Frota Institucional`}
                >
                  {viagem.veiculo_modelo}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 3. Linha de Metadados Administrativos (Finalidade ~67% + Solicitante ~33%) */}
        {viagem.tipo_operacao === 'ADMINISTRATIVA' && viagem.material_sensivel && (
          <p className="text-sm font-semibold text-warning">Material sensível</p>
        )}
        {!somentePropria ? (
          <div className="grid grid-cols-3 gap-2.5">
            <div className="col-span-2 rounded-xl border border-divider bg-surface-alt/80 p-3">
              <div className="text-[0.625rem] font-bold tracking-wider text-text-subtle uppercase">
                Finalidade Institucional
              </div>
              <p
                className={`mt-1 text-xs leading-relaxed font-semibold break-words text-text ${
                  finalidadeExpandida
                    ? 'max-h-40 overflow-y-auto pr-1'
                    : (viagem.finalidade?.length ?? 0) > 120
                      ? 'line-clamp-3'
                      : ''
                }`}
              >
                {viagem.finalidade ?? '—'}
              </p>
              {(viagem.finalidade?.length ?? 0) > 120 && (
                <button
                  type="button"
                  onClick={() => setFinalidadeExpandida((atual) => !atual)}
                  className="mt-1 text-[0.6875rem] font-semibold text-primary hover:underline"
                >
                  {finalidadeExpandida ? 'Ver menos' : 'Ver mais'}
                </button>
              )}
            </div>

            <div className="col-span-1 rounded-xl border border-divider bg-surface-alt/80 p-3">
              <div className="text-[0.625rem] font-bold tracking-wider text-text-subtle uppercase">
                Solicitante
              </div>
              <div
                className="mt-1 truncate text-sm font-semibold text-text"
                title={viagem.solicitante_nome ?? '—'}
              >
                {viagem.solicitante_nome ?? '—'}
              </div>
            </div>
          </div>
        ) : (
          viagem.finalidade && (
            <div className="rounded-xl border border-divider bg-surface-alt/80 p-3">
              <div className="text-[0.625rem] font-bold tracking-wider text-text-subtle uppercase">
                Finalidade Institucional
              </div>
              <p
                className={`mt-1 text-xs leading-relaxed font-semibold break-words text-text ${
                  finalidadeExpandida
                    ? 'max-h-40 overflow-y-auto pr-1'
                    : viagem.finalidade.length > 120
                      ? 'line-clamp-3'
                      : ''
                }`}
              >
                {viagem.finalidade}
              </p>
              {viagem.finalidade.length > 120 && (
                <button
                  type="button"
                  onClick={() => setFinalidadeExpandida((atual) => !atual)}
                  className="mt-1 text-[0.6875rem] font-semibold text-primary hover:underline"
                >
                  {finalidadeExpandida ? 'Ver menos' : 'Ver mais'}
                </button>
              )}
            </div>
          )
        )}

        {/* 4. Odômetro e Duração (1 card único com 3 colunas) */}
        {!somentePropria && (
          <div className="grid grid-cols-3 divide-x divide-divider/70 rounded-xl border border-divider bg-surface-alt/60 py-2.5">
            <div className="px-3">
              <div className="text-[0.6875rem] text-text-subtle">Km inicial</div>
              <div className="mt-0.5 text-sm font-bold whitespace-nowrap text-text">
                {viagem.km_inicial !== null
                  ? `${viagem.km_inicial.toLocaleString('pt-BR')} km`
                  : 'Aguardando'}
              </div>
            </div>

            <div className="px-3">
              <div className="text-[0.6875rem] text-text-subtle">Km final</div>
              <div className="mt-0.5 text-sm font-bold whitespace-nowrap text-text">
                {viagem.km_final !== null && viagem.km_final !== undefined
                  ? `${viagem.km_final.toLocaleString('pt-BR')} km`
                  : 'Em aberto'}
              </div>
              {kmRodados !== null && (
                <span className="text-[0.6875rem] font-bold text-success">
                  {kmRodados} km rodados
                </span>
              )}
            </div>

            <div className="px-3">
              <div className="text-[0.6875rem] text-text-subtle">Duração</div>
              <div className="mt-0.5 text-sm font-bold whitespace-nowrap text-text">
                {duracao
                  ? duracao
                  : viagem.status === 'NO_LOCAL'
                    ? 'No local da coleta'
                    : viagem.status === 'EM_ANDAMENTO'
                      ? 'Em trânsito'
                      : 'Não iniciada'}
              </div>
            </div>
          </div>
        )}

        {viagemProp && exibirHistorico && (
          <>
            <div className="h-px w-full bg-neutral-bg" />
            {/* A chave zera o histórico ao trocar a autorização ou a viagem */}
            <HistoricoGeograficoViagem
              key={`${usuario?.id}:${usuario?.perfil}:${versaoSessao}:${viagem.tipo_operacao}:${chaveViagem(viagem)}`}
              viagem={viagem}
            />
          </>
        )}
      </div>
    </Drawer>
  );
}
