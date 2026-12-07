import { useCallback, useEffect, useRef, useState } from 'react';
import { History, Route } from 'lucide-react';
import { Alert, Badge, Button, Textarea } from '../../components/ui';
import type { BadgeTone } from '../../components/ui';
import { EditorRoteiro } from '../../components/roteiro/EditorRoteiro';
import { VisualizadorRotaMapa } from '../../components/mapas/VisualizadorRotaMapa';
import { recursoAtivo } from '../../config/recursosBackend';
import type { PontoRotaMapa } from '../../types/mapa';
import { formatarDistancia } from '../../hooks/usePreviaRota';
import { ApiError, CODIGO_CANCELADO, mensagemDeErro } from '../../services/api/http';
import {
  CONFLITOS_QUE_EXIGEM_RECARGA,
  MENSAGENS_CONFLITO_ROTEIRO,
  diferencasRoteiro,
  editavelDoRoteiro,
  origemConsolidada,
  paradasDecididasDe,
  periodoParaRevisao,
  roteiroAdministrativoApi,
  type EstadoParadaAdm,
  type RoteiroAdministrativo,
  type VersaoRoteiroAdm,
} from '../../services/api/roteiroAdministrativoApi';
import { validarRoteiro, type ProblemaRoteiro, type RoteiroEditavel } from '../../utils/roteiroAdministrativo';

// SCRUM-282: roteiro versionado da solicitação administrativa (API da SCRUM-281). Mostra a versão vigente,
// o estado de cada parada e, para quem analisa, permite publicar uma nova versão com justificativa.
// Paradas realizadas ou não realizadas não mudam de lugar nem de local (Q17); o servidor confere de novo.
//
// Concorrência: a edição fica presa à versão em que começou (`base`). Se o servidor recusar porque o roteiro
// ou o período mudou, nada é reenviado: a tela recarrega a versão atual, mostra o que mudou e o que a pessoa
// tinha alterado, e só permite salvar de novo depois que ela recomeça a edição sobre a versão atual.

const ROTULO_ESTADO: Record<EstadoParadaAdm, { texto: string; tom: BadgeTone }> = {
  PENDENTE: { texto: 'Pendente', tom: 'neutral' },
  REALIZADA: { texto: 'Realizada', tom: 'success' },
  NAO_REALIZADA: { texto: 'Não realizada', tom: 'warning' },
};

const ROTULO_METODO = {
  OSRM: 'rota calculada',
  HAVERSINE_APROXIMADO: 'estimativa em linha reta × 1,3',
  INDISPONIVEL: 'sem cálculo',
} as const;

const ENCERRADAS = new Set(['RECUSADA', 'CANCELADA', 'CONCLUIDA', 'EXPIRADA']);

/** Pontos da versão salva, na ordem do percurso, para o visualizador. */
function pontosDoRoteiroSalvo(r: RoteiroAdministrativo): PontoRotaMapa[] {
  return [
    { id: 'origem', tipo: 'ORIGEM', rotulo: 'Origem', endereco: r.origem.endereco, coordenadas: r.origem.coordenadas },
    ...r.paradas.map((p, i): PontoRotaMapa => ({
      id: `parada-${p.id}`, tipo: 'PARADA', ordem: i + 1, rotulo: `Parada ${i + 1}`, endereco: p.endereco, coordenadas: p.coordenadas,
    })),
    { id: 'destino', tipo: 'DESTINO', rotulo: 'Destino', endereco: r.destino.endereco, coordenadas: r.destino.coordenadas },
  ];
}
const LIMITE_JUSTIFICATIVA = 500;

function formatarData(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(d);
}

interface Edicao {
  /** Versão do servidor em que a edição começou. Não muda durante a edição. */
  base: RoteiroAdministrativo;
  rascunho: RoteiroEditavel;
}

interface Conflito {
  mensagem: string;
  recarga: 'carregando' | 'pronto' | 'falhou';
  atual: RoteiroAdministrativo | null;
  erroRecarga?: string;
}

interface Props {
  solicitacaoId: number;
  /** Status da solicitação, quando conhecido: encerrada não oferece revisão. */
  statusSolicitacao?: string;
  /** Administrador ou Gestor de Frota. O servidor confere de novo. */
  podeRevisar: boolean;
  /** Avisa quem mostra origem, destino ou distância da solicitação de que há uma versão nova. */
  onRevisado?: (roteiro: RoteiroAdministrativo) => void;
}

const cancelado = (erro: unknown, sinal: AbortSignal) =>
  sinal.aborted || (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO);

export function SecaoRoteiroAdministrativo({ solicitacaoId, statusSolicitacao, podeRevisar, onRevisado }: Props) {
  const [vigente, setVigente] = useState<RoteiroAdministrativo | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [indisponivel, setIndisponivel] = useState(false);
  const [edicao, setEdicao] = useState<Edicao | null>(null);
  const [justificativa, setJustificativa] = useState('');
  const [problemas, setProblemas] = useState<ProblemaRoteiro[]>([]);
  const [erroSalvar, setErroSalvar] = useState<string | null>(null);
  const [conflito, setConflito] = useState<Conflito | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [aviso, setAviso] = useState('');
  const [versoes, setVersoes] = useState<VersaoRoteiroAdm[] | null>(null);
  const [erroVersoes, setErroVersoes] = useState<string | null>(null);
  const travaSalvar = useRef(false);
  const controles = useRef(new Set<AbortController>());
  const geracao = useRef(0);
  const tituloRef = useRef<HTMLHeadingElement>(null);
  const aoRevisar = useRef(onRevisado);
  aoRevisar.current = onRevisado;

  /** Pedido ligado a esta solicitação e a esta montagem; resposta de outra geração é ignorada. */
  const iniciarPedido = () => {
    const controle = new AbortController();
    controles.current.add(controle);
    const minha = geracao.current;
    return {
      controle,
      vale: () => minha === geracao.current && !controle.signal.aborted,
      fim: () => controles.current.delete(controle),
    };
  };

  const carregar = useCallback(async () => {
    const pedido = iniciarPedido();
    setCarregando(true);
    setErroCarga(null);
    try {
      const roteiro = await roteiroAdministrativoApi.consultar(solicitacaoId, pedido.controle.signal);
      if (!pedido.vale() || roteiro.solicitacaoId !== solicitacaoId) return;
      setVigente(roteiro);
      setVersoes(null);
    } catch (erro) {
      if (cancelado(erro, pedido.controle.signal) || !pedido.vale()) return;
      if (erro instanceof ApiError && erro.status === 404 && erro.codigo === 'RECURSO_DESATIVADO') setIndisponivel(true);
      else setErroCarga(mensagemDeErro(erro));
    } finally {
      pedido.fim();
      if (pedido.vale()) setCarregando(false);
    }
  }, [solicitacaoId]);

  useEffect(() => {
    // Nova solicitação (ou nova montagem): tudo da anterior é descartado
    geracao.current += 1;
    setVigente(null);
    setEdicao(null);
    setConflito(null);
    setVersoes(null);
    setAviso('');
    setErroSalvar(null);
    travaSalvar.current = false;
    void carregar();
    const emAndamento = controles.current;
    return () => {
      geracao.current += 1;
      for (const c of emAndamento) c.abort();
      emAndamento.clear();
    };
  }, [carregar]);

  if (indisponivel) return null;

  const encerrada = (statusSolicitacao !== undefined && ENCERRADAS.has(statusSolicitacao)) ||
    (vigente?.viagemStatus !== null && vigente?.viagemStatus !== undefined && ['CONCLUIDA', 'CANCELADA'].includes(vigente.viagemStatus));
  const periodo = vigente ? periodoParaRevisao(vigente) : null;

  function abrirEdicao(base: RoteiroAdministrativo, manterJustificativa = false) {
    setEdicao({ base, rascunho: editavelDoRoteiro(base) });
    if (!manterJustificativa) setJustificativa('');
    setProblemas([]);
    setErroSalvar(null);
    setConflito(null);
    setAviso('');
  }

  function cancelarEdicao() {
    setEdicao(null);
    setErroSalvar(null);
    setConflito(null);
    tituloRef.current?.focus();
  }

  async function recarregarNoConflito() {
    const pedido = iniciarPedido();
    setConflito((c) => c && { ...c, recarga: 'carregando', erroRecarga: undefined });
    try {
      const atual = await roteiroAdministrativoApi.consultar(solicitacaoId, pedido.controle.signal);
      if (!pedido.vale() || atual.solicitacaoId !== solicitacaoId) return;
      setVigente(atual);
      setVersoes(null);
      setConflito((c) => c && { ...c, recarga: 'pronto', atual });
    } catch (erro) {
      if (cancelado(erro, pedido.controle.signal) || !pedido.vale()) return;
      // Sem a versão atual, o rascunho antigo continua bloqueado
      setConflito((c) => c && { ...c, recarga: 'falhou', erroRecarga: mensagemDeErro(erro) });
    } finally {
      pedido.fim();
    }
  }

  async function salvar() {
    if (!edicao || conflito || travaSalvar.current) return;
    const encontrados = validarRoteiro(edicao.rascunho);
    setProblemas(encontrados);
    const motivo = justificativa.trim();
    if (encontrados.length) {
      setErroSalvar('Confira o roteiro: há locais sem endereço ou acima do limite.');
      return;
    }
    if (!motivo) {
      setErroSalvar('Explique o motivo da alteração do roteiro.');
      return;
    }
    const periodoBase = periodoParaRevisao(edicao.base);
    if (!periodoBase) {
      setErroSalvar('O servidor não informou o período da viagem; não é possível revisar o roteiro agora.');
      return;
    }
    travaSalvar.current = true;
    const pedido = iniciarPedido();
    setSalvando(true);
    setErroSalvar(null);
    try {
      const publicado = await roteiroAdministrativoApi.revisar(solicitacaoId, {
        versaoRoteiro: edicao.base.versaoRoteiro,
        justificativa: motivo,
        roteiro: edicao.rascunho,
        ...periodoBase,
      });
      if (!pedido.vale()) return;
      setVigente(publicado);
      setVersoes(null);
      setEdicao(null);
      setAviso(`Roteiro salvo na versão ${publicado.versaoRoteiro}.`);
      aoRevisar.current?.(publicado);
      tituloRef.current?.focus();
    } catch (erro) {
      if (!pedido.vale()) return;
      const codigo = erro instanceof ApiError ? erro.codigo : undefined;
      if (codigo && CONFLITOS_QUE_EXIGEM_RECARGA.has(codigo)) {
        setConflito({ mensagem: MENSAGENS_CONFLITO_ROTEIRO[codigo] ?? mensagemDeErro(erro), recarga: 'carregando', atual: null });
        void recarregarNoConflito();
      } else if (erro instanceof ApiError && (erro.status === 401 || erro.status === 403)) {
        setEdicao(null);
        setAviso('');
        setErroCarga(mensagemDeErro(erro));
      } else {
        setErroSalvar(mensagemDeErro(erro));
      }
    } finally {
      pedido.fim();
      if (pedido.vale()) {
        travaSalvar.current = false;
        setSalvando(false);
      }
    }
  }

  async function verHistorico() {
    const pedido = iniciarPedido();
    setErroVersoes(null);
    try {
      const lista = await roteiroAdministrativoApi.versoes(solicitacaoId, pedido.controle.signal);
      if (pedido.vale()) setVersoes(lista);
    } catch (erro) {
      if (cancelado(erro, pedido.controle.signal) || !pedido.vale()) return;
      setErroVersoes(mensagemDeErro(erro));
    } finally {
      pedido.fim();
    }
  }

  const titulo = `roteiro-adm-${solicitacaoId}`;
  const bloqueado = salvando || conflito !== null;

  return (
    <section aria-labelledby={titulo} className="rounded-md border border-border bg-surface px-4 py-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3
          id={titulo}
          ref={tituloRef}
          tabIndex={-1}
          className="flex items-center gap-1.5 text-[0.6875rem] font-semibold text-text-muted uppercase"
        >
          <Route size={13} className="text-primary" /> Roteiro{vigente ? ` · versão ${vigente.versaoRoteiro}` : ''}
        </h3>
        {vigente && !edicao && podeRevisar && !encerrada && periodo && (
          <Button size="sm" variant="outline" onClick={() => abrirEdicao(vigente)} disabled={carregando}>
            Revisar roteiro
          </Button>
        )}
      </div>

      {aviso && !edicao && <Alert tone="success">{aviso}</Alert>}

      {carregando && !vigente && <p className="text-sm text-text-muted">Carregando o roteiro…</p>}
      {erroCarga && (
        <Alert tone="warning">
          <div>Não foi possível carregar o roteiro: {erroCarga}</div>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void carregar()} disabled={carregando}>
            Tentar novamente
          </Button>
        </Alert>
      )}

      {vigente && !edicao && (
        <>
          <ol className="grid gap-1.5 text-[0.8125rem] text-text">
            <li><span className="text-xs text-text-muted">Origem:</span> <strong className="break-words">{vigente.origem.endereco}</strong></li>
            {vigente.paradas.map((p, i) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-text-muted">Parada {i + 1}:</span>
                <span className="break-words">{p.endereco}</span>
                <Badge tone={ROTULO_ESTADO[p.estado].tom}>{ROTULO_ESTADO[p.estado].texto}</Badge>
                {p.justificativaDecisao && <span className="w-full text-xs text-text-muted">{p.justificativaDecisao}</span>}
              </li>
            ))}
            <li><span className="text-xs text-text-muted">Destino:</span> <strong className="break-words">{vigente.destino.endereco}</strong></li>
          </ol>
          {recursoAtivo('mapasInternos') && (
            <div className="mt-2">
              {/* Rota salva da versão vigente (SCRUM-292): nunca consulta o provedor de novo */}
              <VisualizadorRotaMapa
                key={vigente.versaoRoteiro}
                titulo={`Roteiro da versão ${vigente.versaoRoteiro}`}
                pontos={pontosDoRoteiroSalvo(vigente)}
                rotaPlanejada={{
                  geometria: vigente.geometriaRoteiro,
                  formatoGeometria: vigente.geometriaRoteiro ? 'polyline5' : null,
                  distanciaMetros: vigente.distanciaEstimadaMetros,
                  metodo: vigente.metodoCalculoDistancia ?? 'INDISPONIVEL',
                  aproximada: vigente.metodoCalculoDistancia !== 'OSRM',
                }}
                exibicaoMapa="expansivel"
                alturaMapa="220px"
              />
            </div>
          )}
          <p className="mt-2 text-xs text-text-muted">
            {vigente.retornarOrigem ? 'Retorna à origem no fim.' : 'Não retorna à origem.'}
            {vigente.distanciaEstimadaMetros !== null && vigente.metodoCalculoDistancia && vigente.metodoCalculoDistancia !== 'INDISPONIVEL'
              ? ` Distância: ${formatarDistancia(vigente.distanciaEstimadaMetros)} (${ROTULO_METODO[vigente.metodoCalculoDistancia]}).`
              : ' Distância não calculada.'}
          </p>
          {podeRevisar && (
            <div className="mt-2">
              {versoes === null ? (
                <Button size="sm" variant="ghost" onClick={() => void verHistorico()}>
                  <History size={14} /> Ver histórico de versões
                </Button>
              ) : (
                <ol className="grid gap-1 text-xs text-text-strong" aria-label="Histórico de versões do roteiro">
                  {versoes.map((v) => (
                    <li key={v.versao}>
                      <strong>Versão {v.versao}</strong>
                      {v.criadoEm ? ` · ${formatarData(v.criadoEm)}` : ''} · {v.quantidadeParadas}{' '}
                      {v.quantidadeParadas === 1 ? 'parada' : 'paradas'} · {v.justificativa}
                    </li>
                  ))}
                </ol>
              )}
              {erroVersoes && <Alert tone="warning">Não foi possível carregar o histórico: {erroVersoes}</Alert>}
            </div>
          )}
        </>
      )}

      {edicao && (
        <div className="grid gap-3">
          <p className="m-0 text-xs text-text-muted">
            Editando a partir da versão {edicao.base.versaoRoteiro}. A revisão muda só os locais; horários seguem pela reprogramação da viagem.
          </p>
          {erroSalvar && <Alert tone="danger">{erroSalvar}</Alert>}
          {conflito && (
            <PainelConflito
              conflito={conflito}
              edicao={edicao}
              onRecarregar={() => void recarregarNoConflito()}
              onRecomecar={(atual) => abrirEdicao(atual, true)}
              onDescartar={cancelarEdicao}
            />
          )}
          <EditorRoteiro
            roteiro={edicao.rascunho}
            onChange={(novo) => {
              setEdicao((atual) => (atual ? { ...atual, rascunho: novo } : atual));
              if (problemas.length) setProblemas(validarRoteiro(novo));
            }}
            chaveRegistro={`${solicitacaoId}-${edicao.base.versaoRoteiro}`}
            paradasDecididas={paradasDecididasDe(edicao.base)}
            origemTravada={origemConsolidada(edicao.base)}
            problemas={problemas}
            desabilitado={bloqueado}
          />
          <Textarea
            label="Motivo da alteração *"
            value={justificativa}
            onChange={(e) => setJustificativa(e.target.value)}
            maxLength={LIMITE_JUSTIFICATIVA}
            rows={2}
            disabled={bloqueado}
            descricao="Fica registrado no histórico de versões."
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={cancelarEdicao} disabled={salvando}>
              Cancelar
            </Button>
            <Button onClick={() => void salvar()} disabled={bloqueado}>
              {salvando ? 'Salvando…' : 'Salvar nova versão'}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

function ListaMudancas({ titulo, linhas }: { titulo: string; linhas: string[] }) {
  return (
    <div className="mt-2">
      <p className="m-0 text-xs font-semibold">{titulo}</p>
      {linhas.length === 0 ? (
        <p className="m-0 text-xs">Nenhuma mudança de locais, ordem ou retorno.</p>
      ) : (
        <ul className="m-0 list-disc pl-4 text-xs">
          {linhas.map((l) => <li key={l}>{l}</li>)}
        </ul>
      )}
    </div>
  );
}

function PainelConflito({
  conflito,
  edicao,
  onRecarregar,
  onRecomecar,
  onDescartar,
}: {
  conflito: Conflito;
  edicao: Edicao;
  onRecarregar: () => void;
  onRecomecar: (atual: RoteiroAdministrativo) => void;
  onDescartar: () => void;
}) {
  const atual = conflito.atual;
  return (
    <Alert tone="warning">
      <div className="font-semibold">{conflito.mensagem}</div>
      <div className="text-xs">Nada foi salvo. Sua edição continua aqui, mas só pode ser enviada depois de recomeçar sobre a versão atual.</div>
      {conflito.recarga === 'carregando' && <p className="m-0 mt-2 text-xs" role="status">Carregando a versão atual…</p>}
      {conflito.recarga === 'falhou' && (
        <div className="mt-2">
          <p className="m-0 text-xs">Não foi possível carregar a versão atual: {conflito.erroRecarga}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={onRecarregar}>
            Tentar carregar de novo
          </Button>
        </div>
      )}
      {conflito.recarga === 'pronto' && atual && (
        <>
          <ListaMudancas
            titulo={`O que mudou da versão ${edicao.base.versaoRoteiro} para a versão ${atual.versaoRoteiro}:`}
            linhas={diferencasRoteiro(edicao.base, atual)}
          />
          <ListaMudancas titulo="Suas alterações, que não foram salvas:" linhas={diferencasRoteiro(edicao.base, edicao.rascunho)} />
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => onRecomecar(atual)}>
              Recomeçar a edição sobre a versão {atual.versaoRoteiro}
            </Button>
            <Button size="sm" variant="ghost" onClick={onDescartar}>
              Descartar minha edição
            </Button>
          </div>
        </>
      )}
    </Alert>
  );
}
