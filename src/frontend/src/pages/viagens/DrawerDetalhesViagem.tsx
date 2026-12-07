import { useEffect, useState } from 'react';
import { Camera, Download, Flag, MapPin, Play } from 'lucide-react';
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
  const { usuario, versaoSessao } = useAuth();
  const { podeNaFrota } = usePermissao();
  const gestorDaFrota = podeNaFrota('viagens.cancelar', 'ADMINISTRATIVA');
  const gestorSvo = podeNaFrota('viagens.cancelar', 'SVO');
  const [viagemState, setViagemState] = useState<Viagem | null>(viagemProp);
  const [revisaoRoteiro, setRevisaoRoteiro] = useState(0);
  const [baixandoFicha, setBaixandoFicha] = useState(false);
  const [erroFicha, setErroFicha] = useState<string | null>(null);

  useEffect(() => {
    if (viagemProp) {
      setViagemState(viagemProp);
    }
    setErroFicha(null);
  }, [viagemProp]);

  const viagem = viagemProp ?? viagemState;
  if (!viagem) return null;

  // Histórico geográfico (SCRUM-294): nunca na visão de quem só pediu a viagem (Q55)
  const exibirHistorico =
    !somentePropria &&
    viagemTemHistorico(viagem) &&
    (podeNaFrota('historicoGps.consultar', viagem.tipo_operacao) ||
      podeVerHistorico(usuario?.perfil, viagem));

  const kmRodados =
    viagem.km_final !== null && viagem.km_final !== undefined && viagem.km_inicial !== null
      ? viagem.km_final - viagem.km_inicial
      : null;

  const duracao = calcularDuracaoViagem(
    viagem.data_hora_efetiva_saida,
    viagem.data_hora_efetiva_chegada,
  );

  const dataHoraPartida = viagem.data_hora_efetiva_saida ?? viagem.inicio_previsto ?? null;

  const subtitulo = `${
    viagem.tipo_operacao === 'ADMINISTRATIVA' ? 'Frota Administrativa' : 'Serviço SVO'
  } · Solicitação #${viagem.solicitacao_id}`;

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
        ) : (
          <div className="flex items-center justify-between gap-3">
            {viagem.status === 'AGENDADA' && onCancelar && !somentePropria ? (
              <Button
                variant="danger-outline"
                size="sm"
                onClick={() => {
                  onClose();
                  onCancelar(viagem);
                }}
              >
                Cancelar viagem
              </Button>
            ) : (
              <div />
            )}

            <div className="flex flex-wrap items-center justify-end gap-2.5">
              {!somentePropria && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={baixandoFicha}
                  aria-busy={baixandoFicha}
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
                  title="Baixar Ficha da Viagem em PDF"
                >
                  <Download size={13} className="mr-1" /> {baixandoFicha ? 'Gerando…' : 'Baixar Ficha'}
                </Button>
              )}

              {onVerFotos && viagem.status !== 'AGENDADA' && viagem.status !== 'CANCELADA' && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    onClose();
                    onVerFotos(viagem);
                  }}
                >
                  <Camera size={13} className="mr-1" /> Fotos do odômetro
                </Button>
              )}

              {viagem.status === 'AGENDADA' && onIniciar && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    onClose();
                    onIniciar(viagem);
                  }}
                >
                  <Play size={13} className="mr-1" /> Iniciar viagem
                </Button>
              )}

              {!somentePropria &&
                viagem.tipo_operacao === 'SVO' &&
                viagem.status === 'EM_ANDAMENTO' &&
                onRegistrarChegada && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={registrandoChegada}
                    aria-busy={registrandoChegada}
                    onClick={() => void onRegistrarChegada(viagem)}
                  >
                    {registrandoChegada ? 'Registrando chegada…' : 'Cheguei ao local'}
                  </Button>
                )}

              {viagemEmCurso(viagem.status) && onFinalizar && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    onClose();
                    onFinalizar(viagem);
                  }}
                  disabled={registrandoChegada}
                >
                  <Flag size={13} className="mr-1" /> Finalizar viagem
                </Button>
              )}
            </div>
          </div>
        )
      }
    >
      {mensagemSucesso && <Alert tone="success">{mensagemSucesso}</Alert>}
      {mensagemErro && <Alert tone="danger">{mensagemErro}</Alert>}
      {erroFicha && <Alert tone="danger">Ficha não baixada: {erroFicha}</Alert>}
      <div className="flex flex-col gap-6">
        {viagemProp?.tipo_operacao === 'SVO' && acessoRoteiroSvo && (
          <PainelRoteiroSvo key={viagemProp.id} ordem={viagemProp} acesso={acessoRoteiroSvo} />
        )}
        {/* SCRUM-282: roteiro versionado da viagem administrativa; a revisão vale também com a viagem em andamento */}
        {viagemProp?.tipo_operacao === 'ADMINISTRATIVA' &&
          gestorDaFrota &&
          !somentePropria &&
          editorParadasDisponivel() && (
            <SecaoRoteiroAdministrativo
              key={`${usuario?.id}-${viagemProp.solicitacao_id}`}
              solicitacaoId={viagemProp.solicitacao_id}
              podeRevisar={viagemProp.status === 'AGENDADA' || viagemProp.status === 'EM_ANDAMENTO'}
              onRevisado={() => {
                setRevisaoRoteiro((atual) => atual + 1);
                onRoteiroRevisado?.();
              }}
            />
          )}
        {viagemProp &&
          !somentePropria &&
          ((viagemProp.tipo_operacao === 'ADMINISTRATIVA' && gestorDaFrota) ||
            (viagemProp.tipo_operacao === 'SVO' && gestorSvo)) && (
            <SecaoDispensasGpsGestor
              key={`gps-${usuario?.id}-${viagemProp.tipo_operacao}-${viagemProp.id}-${viagemProp.status}`}
              viagem={viagemProp}
              revisaoRoteiro={revisaoRoteiro}
            />
          )}
        {/* 1. Card de Partida e Destino (Fundo suave estilizado) */}
        <div className="rounded-2xl border border-blue-100 bg-[#f4f8fe] p-5">
          <div className="grid grid-cols-2 items-start gap-4">
            <div>
              <span className="text-[0.6875rem] font-bold tracking-wide text-primary">Partida</span>
              <div className="mt-1 font-display text-2xl font-bold tracking-tight text-slate-900">
                {formatarHoraCurta(dataHoraPartida)}
              </div>
              {viagem.origem && (
                <div className="mt-1 flex items-center gap-1 text-xs text-slate-500">
                  <MapPin size={12} className="shrink-0 text-slate-400" />
                  <span className="truncate" title={viagem.origem}>
                    {viagem.origem}
                  </span>
                </div>
              )}
            </div>

            <div className="text-right">
              <span className="text-[0.6875rem] font-bold tracking-wide text-primary">Destino</span>
              <div
                className="mt-1 line-clamp-2 font-display text-base leading-snug font-bold text-slate-900"
                title={viagem.destino ?? '—'}
              >
                {viagem.destino ?? '—'}
              </div>
              {viagem.data_hora_efetiva_chegada && (
                <div className="mt-1 text-xs font-semibold text-emerald-700">
                  Chegada: {formatarHoraCurta(viagem.data_hora_efetiva_chegada)}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 2. Equipe e Veículo */}
        {!somentePropria && (
          <div>
            <h3 className="mb-3 font-display text-xs font-bold tracking-wider text-slate-400 uppercase">
              Equipe e Veículo
            </h3>

            <div className="flex flex-col gap-3.5">
              {/* Motorista */}
              <div className="flex items-center gap-3">
                <Avatar name={viagem.motorista_nome} size={36} />
                <div className="min-w-0">
                  <div className="text-[0.6875rem] leading-none font-medium text-slate-400">
                    Motorista
                  </div>
                  <div className="mt-1 truncate font-display text-sm font-bold text-slate-900">
                    {viagem.motorista_nome}
                  </div>
                </div>
              </div>

              {/* Solicitante */}
              <div className="flex items-center gap-3">
                <Avatar name={viagem.solicitante_nome ?? 'Solicitante'} size={36} />
                <div className="min-w-0">
                  <div className="text-[0.6875rem] leading-none font-medium text-slate-400">
                    Solicitante
                  </div>
                  <div className="mt-1 truncate font-display text-sm font-bold text-slate-900">
                    {viagem.solicitante_nome ?? '—'}
                  </div>
                </div>
              </div>

              {/* Veículo com badge de placa Mercosul estilizada */}
              <div className="flex items-center gap-3">
                <PlacaMercosul placa={viagem.veiculo_placa} />
                <div className="min-w-0">
                  <div className="text-[0.6875rem] leading-none font-medium text-slate-400">
                    Veículo
                  </div>
                  <div className="mt-1 truncate text-sm font-bold text-slate-900">
                    {viagem.veiculo_modelo}{' '}
                    <span className="font-normal text-slate-400">· Frota Institucional</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 3. Finalidade Institucional (se houver) */}
        {viagem.tipo_operacao === 'ADMINISTRATIVA' && viagem.material_sensivel && (
          <p className="text-sm font-semibold text-amber-700">Material sensível</p>
        )}
        {viagem.finalidade && (
          <div className="rounded-xl border border-slate-100 bg-slate-50/80 p-3.5">
            <div className="text-[0.625rem] font-bold tracking-wider text-slate-400 uppercase">
              Finalidade Institucional
            </div>
            <p className="mt-1 text-xs leading-relaxed text-slate-700">{viagem.finalidade}</p>
          </div>
        )}

        {!somentePropria && <div className="h-px w-full bg-slate-100" />}

        {/* 4. Odômetro e Duração */}
        {!somentePropria && (
          <div>
            <h3 className="mb-3 font-display text-xs font-bold tracking-wider text-slate-400 uppercase">
              Odômetro e Duração
            </h3>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <div className="text-xs text-slate-400">Km inicial</div>
                <div className="mt-1 text-sm font-bold text-slate-900">
                  {viagem.km_inicial !== null
                    ? `${viagem.km_inicial.toLocaleString('pt-BR')} km`
                    : 'Aguardando saída'}
                </div>
              </div>

              <div>
                <div className="text-xs text-slate-400">Km final</div>
                <div className="mt-1 text-sm font-bold text-slate-900">
                  {viagem.km_final !== null && viagem.km_final !== undefined
                    ? `${viagem.km_final.toLocaleString('pt-BR')} km`
                    : 'Em aberto'}
                </div>
                {kmRodados !== null && (
                  <span className="text-[0.6875rem] font-bold text-emerald-600">
                    {kmRodados} km rodados
                  </span>
                )}
              </div>

              <div>
                <div className="text-xs text-slate-400">Duração</div>
                <div className="mt-1 text-sm font-bold text-slate-900">
                  {duracao
                    ? duracao
                    : viagem.status === 'NO_LOCAL'
                      ? 'No local da coleta'
                      : viagem.status === 'EM_ANDAMENTO'
                        ? 'Em trânsito'
                        : 'Aguardando partida'}
                </div>
              </div>
            </div>
          </div>
        )}

        {exibirHistorico && (
          <>
            <div className="h-px w-full bg-slate-100" />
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
