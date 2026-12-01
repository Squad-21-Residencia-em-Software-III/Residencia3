import { useCallback, useEffect, useRef, useState } from 'react';
import { History, Route } from 'lucide-react';
import { Alert, Badge, Button, Textarea } from '../../components/ui';
import type { BadgeTone } from '../../components/ui';
import { EditorRoteiro } from '../../components/roteiro/EditorRoteiro';
import { formatarDistancia } from '../../hooks/usePreviaRota';
import { ApiError, mensagemDeErro } from '../../services/api/http';
import {
  MENSAGENS_CONFLITO_ROTEIRO,
  editavelDoRoteiro,
  fimPrevistoDaSolicitacao,
  paradasDecididasDe,
  roteiroAdministrativoApi,
  type EstadoParadaAdm,
  type RoteiroAdministrativo,
  type VersaoRoteiroAdm,
} from '../../services/api/roteiroAdministrativoApi';
import type { SolicitacaoViagem } from '../../types/solicitacao';
import { validarRoteiro, type ProblemaRoteiro, type RoteiroEditavel } from '../../utils/roteiroAdministrativo';

// SCRUM-282: roteiro versionado da solicitação administrativa (API da SCRUM-281). Mostra a versão vigente,
// o estado de cada parada e, para quem analisa, permite publicar uma nova versão com justificativa.
// Paradas realizadas ou não realizadas não mudam de lugar nem de local (Q17); o servidor confere de novo.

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
const LIMITE_JUSTIFICATIVA = 500;

function formatarData(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(d);
}

interface Props {
  solicitacao: SolicitacaoViagem;
  /** Administrador ou Gestor de Frota. O servidor confere de novo. */
  podeRevisar: boolean;
}

export function SecaoRoteiroAdministrativo({ solicitacao, podeRevisar }: Props) {
  const [vigente, setVigente] = useState<RoteiroAdministrativo | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [indisponivel, setIndisponivel] = useState(false);
  const [rascunho, setRascunho] = useState<RoteiroEditavel | null>(null);
  const [justificativa, setJustificativa] = useState('');
  const [problemas, setProblemas] = useState<ProblemaRoteiro[]>([]);
  const [erroSalvar, setErroSalvar] = useState<string | null>(null);
  const [conflitoVersao, setConflitoVersao] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [aviso, setAviso] = useState('');
  const [versoes, setVersoes] = useState<VersaoRoteiroAdm[] | null>(null);
  const [erroVersoes, setErroVersoes] = useState<string | null>(null);
  const travaSalvar = useRef(false);
  const controleCarga = useRef<AbortController | null>(null);
  const tituloRef = useRef<HTMLHeadingElement>(null);

  const carregar = useCallback(async (manterRascunho: boolean) => {
    controleCarga.current?.abort();
    const controle = new AbortController();
    controleCarga.current = controle;
    setCarregando(true);
    setErroCarga(null);
    try {
      const roteiro = await roteiroAdministrativoApi.consultar(solicitacao.id, controle.signal);
      if (controle.signal.aborted) return;
      setVigente(roteiro);
      setVersoes(null);
      if (!manterRascunho) setRascunho(null);
    } catch (erro) {
      if (controle.signal.aborted) return;
      if (erro instanceof ApiError && erro.status === 404 && erro.codigo === 'RECURSO_DESATIVADO') setIndisponivel(true);
      else setErroCarga(mensagemDeErro(erro));
    } finally {
      if (!controle.signal.aborted) setCarregando(false);
    }
  }, [solicitacao.id]);

  useEffect(() => {
    void carregar(false);
    return () => controleCarga.current?.abort();
  }, [carregar]);

  if (indisponivel) return null;

  const encerrada = ENCERRADAS.has(solicitacao.status) ||
    (vigente?.viagemStatus !== null && vigente?.viagemStatus !== undefined && ['CONCLUIDA', 'CANCELADA'].includes(vigente.viagemStatus));
  const decididas = vigente ? paradasDecididasDe(vigente) : new Set<number>();

  function abrirEdicao() {
    if (!vigente) return;
    setRascunho(editavelDoRoteiro(vigente));
    setJustificativa('');
    setProblemas([]);
    setErroSalvar(null);
    setConflitoVersao(false);
    setAviso('');
  }

  function cancelarEdicao() {
    setRascunho(null);
    setErroSalvar(null);
    setConflitoVersao(false);
    tituloRef.current?.focus();
  }

  async function salvar() {
    if (!vigente || !rascunho || travaSalvar.current) return;
    const encontrados = validarRoteiro(rascunho);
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
    travaSalvar.current = true;
    setSalvando(true);
    setErroSalvar(null);
    setConflitoVersao(false);
    try {
      const publicado = await roteiroAdministrativoApi.revisar(solicitacao.id, {
        versaoRoteiro: vigente.versaoRoteiro,
        justificativa: motivo,
        roteiro: rascunho,
        inicioPrevisto: solicitacao.data_saida_desejada,
        fimPrevisto: fimPrevistoDaSolicitacao(solicitacao.data_saida_desejada, solicitacao.data_chegada_desejada),
      });
      setVigente(publicado);
      setVersoes(null);
      setRascunho(null);
      setAviso(`Roteiro salvo na versão ${publicado.versaoRoteiro}.`);
      tituloRef.current?.focus();
    } catch (erro) {
      const conflito = erro instanceof ApiError && erro.codigo ? MENSAGENS_CONFLITO_ROTEIRO[erro.codigo] : undefined;
      setConflitoVersao(erro instanceof ApiError && (erro.codigo === 'ROTEIRO_DESATUALIZADO' || erro.codigo === 'ROTEIRO_PARADA_INDEVIDA'));
      setErroSalvar(conflito ?? mensagemDeErro(erro));
    } finally {
      travaSalvar.current = false;
      setSalvando(false);
    }
  }

  async function verHistorico() {
    setErroVersoes(null);
    try {
      setVersoes(await roteiroAdministrativoApi.versoes(solicitacao.id));
    } catch (erro) {
      setErroVersoes(mensagemDeErro(erro));
    }
  }

  return (
    <section aria-labelledby={`roteiro-adm-${solicitacao.id}`} className="rounded-md border border-slate-200 bg-white px-4 py-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3
          id={`roteiro-adm-${solicitacao.id}`}
          ref={tituloRef}
          tabIndex={-1}
          className="flex items-center gap-1.5 text-[0.6875rem] font-semibold text-slate-500 uppercase"
        >
          <Route size={13} className="text-primary" /> Roteiro{vigente ? ` · versão ${vigente.versaoRoteiro}` : ''}
        </h3>
        {vigente && !rascunho && podeRevisar && !encerrada && (
          <Button size="sm" variant="outline" onClick={abrirEdicao}>
            Revisar roteiro
          </Button>
        )}
      </div>

      {aviso && !rascunho && <Alert tone="success">{aviso}</Alert>}

      {carregando && !vigente && <p className="text-sm text-slate-500">Carregando o roteiro…</p>}
      {erroCarga && (
        <Alert tone="warning">
          <div>Não foi possível carregar o roteiro: {erroCarga}</div>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void carregar(Boolean(rascunho))}>
            Tentar novamente
          </Button>
        </Alert>
      )}

      {vigente && !rascunho && (
        <>
          <ol className="grid gap-1.5 text-[0.8125rem] text-slate-900">
            <li><span className="text-xs text-slate-500">Origem:</span> <strong className="break-words">{vigente.origem.endereco}</strong></li>
            {vigente.paradas.map((p, i) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-500">Parada {i + 1}:</span>
                <span className="break-words">{p.endereco}</span>
                <Badge tone={ROTULO_ESTADO[p.estado].tom}>{ROTULO_ESTADO[p.estado].texto}</Badge>
                {p.justificativaDecisao && <span className="w-full text-xs text-slate-500">{p.justificativaDecisao}</span>}
              </li>
            ))}
            <li><span className="text-xs text-slate-500">Destino:</span> <strong className="break-words">{vigente.destino.endereco}</strong></li>
          </ol>
          <p className="mt-2 text-xs text-slate-500">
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
                <ol className="grid gap-1 text-xs text-slate-700" aria-label="Histórico de versões do roteiro">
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

      {vigente && rascunho && (
        <div className="grid gap-3">
          {erroSalvar && (
            <Alert tone="danger">
              <div>{erroSalvar}</div>
              {conflitoVersao && (
                <Button size="sm" variant="outline" className="mt-2" onClick={() => void carregar(true)} disabled={carregando}>
                  Recarregar versão atual
                </Button>
              )}
            </Alert>
          )}
          <EditorRoteiro
            roteiro={rascunho}
            onChange={(novo) => {
              setRascunho(novo);
              if (problemas.length) setProblemas(validarRoteiro(novo));
            }}
            chaveRegistro={`${solicitacao.id}-${vigente.versaoRoteiro}`}
            paradasDecididas={decididas}
            problemas={problemas}
            desabilitado={salvando}
          />
          <Textarea
            label="Motivo da alteração *"
            value={justificativa}
            onChange={(e) => setJustificativa(e.target.value)}
            maxLength={LIMITE_JUSTIFICATIVA}
            rows={2}
            disabled={salvando}
            descricao="Fica registrado no histórico de versões."
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={cancelarEdicao} disabled={salvando}>
              Cancelar
            </Button>
            <Button onClick={() => void salvar()} disabled={salvando}>
              {salvando ? 'Salvando…' : 'Salvar nova versão'}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
