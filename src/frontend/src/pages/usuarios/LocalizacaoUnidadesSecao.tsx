import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, MapPinOff } from 'lucide-react';
import {
  SeletorLocalMapa,
  type PendenciaSeletorLocal,
} from '../../components/mapas/SeletorLocalMapa';
import { Alert, Badge, Button, Card, ConfirmDialog } from '../../components/ui';
import { ApiError } from '../../services/api/http';
import { unidadesApi } from '../../services/api/unidadesApi';
import type { CoordenadaMapa } from '../../types/mapa';
import {
  CODIGO_CONFLITO_VERSAO_LOCALIZACAO,
  LABELS_TIPO_UNIDADE,
  type AtualizarLocalizacaoUnidade,
  type LocalizacaoUnidade,
} from '../../types/unidade';
import { arredondarCoordenada, coordenadasIguais } from '../../utils/localizacaoMapa';
import { usePermissao } from '../../utils/permissoes';

interface Props {
  /** Reaproveita o feedback (sucesso/erro) da página de usuários. */
  onFeedback: (mensagem: string, isError?: boolean) => void;
}

const TAMANHO_MINIMO_ENDERECO = 3;
const TAMANHO_MAXIMO_ENDERECO = 255;

function mensagemDeErro(erro: unknown, padrao: string): string {
  if (erro instanceof ApiError) {
    if (erro.status === 403) return 'Você não tem permissão para alterar a localização das unidades.';
    if (erro.status === 404) return 'Unidade não encontrada.';
    if (erro.status === 400 || erro.status === 422) return `Dados inválidos: ${erro.mensagemCompleta}`;
    return erro.mensagemCompleta;
  }
  return padrao;
}

function coordenadasDe(loc: LocalizacaoUnidade): CoordenadaMapa | null {
  return loc.latitude !== null && loc.longitude !== null
    ? { latitude: loc.latitude, longitude: loc.longitude }
    : null;
}

function coordenadaValida(c: CoordenadaMapa): boolean {
  return (
    Number.isFinite(c.latitude) &&
    Number.isFinite(c.longitude) &&
    Math.abs(c.latitude) <= 90 &&
    Math.abs(c.longitude) <= 180
  );
}

function formatarCoordenadas(c: CoordenadaMapa): string {
  return `${c.latitude.toFixed(6)}, ${c.longitude.toFixed(6)}`;
}

interface EstadoLocalizacao {
  endereco: string | null;
  coordenadas: CoordenadaMapa | null;
}

/** Proposta imutável: é exatamente o que o diálogo mostra e o que o PATCH envia. */
interface PropostaLocalizacao {
  unidadeId: number;
  unidadeNome: string;
  versaoEsperada: number;
  anterior: EstadoLocalizacao;
  proposta: EstadoLocalizacao;
  payload: Omit<AtualizarLocalizacaoUnidade, 'versao_esperada'>;
}

interface Avaliacao {
  houveMudanca: boolean;
  erro: string | null;
  proposta: PropostaLocalizacao | null;
}

/**
 * Compara o rascunho com o registro salvo. Endereço vazio significa "sem endereço" (`null`, remoção
 * explícita); coordenadas sempre em par (ambas ou nenhuma). Só envia o que mudou.
 */
function avaliarRascunho(
  atual: LocalizacaoUnidade,
  enderecoDigitado: string,
  coordenadas: CoordenadaMapa | null,
): Avaliacao {
  const texto = enderecoDigitado.trim();
  const novoEndereco = texto === '' ? null : texto;
  const textoAtual = atual.endereco === null ? '' : atual.endereco.trim();
  const enderecoAtual = textoAtual === '' ? null : textoAtual;
  const coordenadasAtuais = coordenadasDe(atual);

  const mudouEndereco = novoEndereco !== enderecoAtual;
  const mudouCoordenadas = !coordenadasIguais(coordenadas, coordenadasAtuais);
  if (!mudouEndereco && !mudouCoordenadas) return { houveMudanca: false, erro: null, proposta: null };

  let erro: string | null = null;
  if (
    mudouEndereco &&
    novoEndereco !== null &&
    (novoEndereco.length < TAMANHO_MINIMO_ENDERECO || novoEndereco.length > TAMANHO_MAXIMO_ENDERECO)
  ) {
    erro = `O endereço deve ter de ${TAMANHO_MINIMO_ENDERECO} a ${TAMANHO_MAXIMO_ENDERECO} caracteres. Para remover o endereço, deixe o campo vazio.`;
  }
  if (!erro && mudouCoordenadas && coordenadas && !coordenadaValida(coordenadas)) {
    erro = 'Coordenadas inválidas: use latitude entre −90 e 90 e longitude entre −180 e 180.';
  }

  const payload: Omit<AtualizarLocalizacaoUnidade, 'versao_esperada'> = {};
  if (mudouEndereco) payload.endereco = novoEndereco;
  if (mudouCoordenadas) {
    payload.latitude = coordenadas ? arredondarCoordenada(coordenadas.latitude) : null;
    payload.longitude = coordenadas ? arredondarCoordenada(coordenadas.longitude) : null;
  }

  return {
    houveMudanca: true,
    erro,
    proposta: {
      unidadeId: atual.id,
      unidadeNome: atual.nome,
      versaoEsperada: atual.versao_localizacao,
      anterior: { endereco: enderecoAtual, coordenadas: coordenadasAtuais },
      proposta: {
        endereco: novoEndereco,
        coordenadas: coordenadas
          ? {
              latitude: arredondarCoordenada(coordenadas.latitude),
              longitude: arredondarCoordenada(coordenadas.longitude),
            }
          : null,
      },
      payload,
    },
  };
}

const textoEndereco = (e: string | null) => (e === null ? '(sem endereço)' : e);
const textoCoordenadas = (c: CoordenadaMapa | null) => (c === null ? '(sem coordenadas)' : formatarCoordenadas(c));

function ResumoProposta({ proposta }: { proposta: PropostaLocalizacao }) {
  const { payload, anterior, proposta: nova } = proposta;
  const removeEndereco = payload.endereco === null;
  const removeCoordenadas = payload.latitude === null;
  return (
    <div className="grid gap-2">
      <p>
        {`Alterar a localização oficial da unidade "${proposta.unidadeNome}"? `}
        Ela é usada nos atalhos de unidade das solicitações e viagens.
      </p>
      <ul className="grid gap-1 text-[0.8125rem]">
        {payload.endereco !== undefined && (
          <li>
            <strong>Endereço:</strong> {textoEndereco(anterior.endereco)} → {textoEndereco(nova.endereco)}
          </li>
        )}
        {payload.latitude !== undefined && (
          <li>
            <strong>Coordenadas:</strong> {textoCoordenadas(anterior.coordenadas)} →{' '}
            {textoCoordenadas(nova.coordenadas)}
          </li>
        )}
      </ul>
      {removeEndereco && <p className="font-semibold text-rose-700">O endereço atual será removido.</p>}
      {removeCoordenadas && (
        <p className="font-semibold text-rose-700">
          As coordenadas atuais serão removidas, porque nenhum ponto está definido.
        </p>
      )}
    </div>
  );
}

interface CartaoProps {
  localizacao: LocalizacaoUnidade;
  onAtualizada: (nova: LocalizacaoUnidade) => void;
  onFeedback: Props['onFeedback'];
  onAcessoNegado: () => void;
}

function CartaoLocalizacao({ localizacao, onAtualizada, onFeedback, onAcessoNegado }: CartaoProps) {
  const [endereco, setEndereco] = useState(localizacao.endereco ?? '');
  const [coordenadas, setCoordenadas] = useState<CoordenadaMapa | null>(coordenadasDe(localizacao));
  // Muda a cada sincronização com o servidor ou descarte: reinicia o seletor e invalida respostas tardias
  const [revisao, setRevisao] = useState(0);
  const [pendencia, setPendencia] = useState<PendenciaSeletorLocal>({
    processando: false,
    coordenadasPendentes: false,
  });
  const [snapshot, setSnapshot] = useState<PropostaLocalizacao | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [recarregando, setRecarregando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [conflito, setConflito] = useState(false);

  const salvandoRef = useRef(false);
  const recargaEmCursoRef = useRef(false);
  const sequenciaRecargaRef = useRef(0);
  const versaoConhecidaRef = useRef(localizacao.versao_localizacao);

  useEffect(
    () => () => {
      // Desmontagem: qualquer recarga pendente passa a ser obsoleta
      sequenciaRecargaRef.current += 1;
    },
    [],
  );

  const aoMudarPendencia = useCallback((p: PendenciaSeletorLocal) => {
    setPendencia((atual) =>
      atual.processando === p.processando && atual.coordenadasPendentes === p.coordenadasPendentes ? atual : p,
    );
  }, []);

  /** Alinha rascunho e seletor ao registro canônico do servidor (GET ou resposta do PATCH). */
  const aplicarBase = (loc: LocalizacaoUnidade) => {
    versaoConhecidaRef.current = loc.versao_localizacao;
    setEndereco(loc.endereco ?? '');
    setCoordenadas(coordenadasDe(loc));
    setPendencia({ processando: false, coordenadasPendentes: false });
    setRevisao((r) => r + 1);
  };

  const avaliacao = useMemo(
    () => avaliarRascunho(localizacao, endereco, coordenadas),
    [localizacao, endereco, coordenadas],
  );

  // A confirmação aberta perde a validade se a versão salva mudou
  useEffect(() => {
    if (snapshot && snapshot.versaoEsperada !== localizacao.versao_localizacao) setSnapshot(null);
  }, [snapshot, localizacao.versao_localizacao]);

  const ocupado = salvando || recarregando;
  const bloqueadoPeloSeletor = pendencia.processando || pendencia.coordenadasPendentes;
  const seletorDesabilitado = ocupado || conflito || snapshot !== null;
  const podeSalvar =
    avaliacao.houveMudanca &&
    !avaliacao.erro &&
    !bloqueadoPeloSeletor &&
    !ocupado &&
    !conflito &&
    snapshot === null;
  const podeDescartar = (avaliacao.houveMudanca || bloqueadoPeloSeletor) && !ocupado && snapshot === null;
  const semPar = localizacao.latitude === null || localizacao.longitude === null;
  const semEndereco = !localizacao.endereco;
  const avisoCadastro = semPar && semEndereco
    ? 'Localização oficial ainda não cadastrada. Informe o endereço ou marque o ponto no mapa.'
    : semPar
      ? 'Endereço oficial cadastrado, sem coordenadas. Marque o ponto no mapa se quiser.'
      : semEndereco
        ? 'Coordenadas oficiais cadastradas, sem endereço. Informe o endereço se quiser.'
        : null;

  const orientacao = pendencia.processando
    ? 'Consultando o ponto no mapa. Aguarde para salvar.'
    : pendencia.coordenadasPendentes
      ? 'Há coordenadas digitadas que ainda não foram aplicadas. Use "Confirmar coordenadas" ou "Descartar alterações".'
      : '';

  const descartar = () => {
    if (!podeDescartar) return;
    setErro(null);
    aplicarBase(localizacao);
  };

  const removerCoordenadas = () => {
    if (seletorDesabilitado) return;
    setCoordenadas(null);
  };

  const abrirConfirmacao = () => {
    if (!podeSalvar || !avaliacao.proposta) return;
    setErro(null);
    setSnapshot(avaliacao.proposta);
  };

  const fecharConfirmacao = () => {
    if (!salvandoRef.current) setSnapshot(null);
  };

  const recarregarAtual = async () => {
    if (recargaEmCursoRef.current) return;
    recargaEmCursoRef.current = true;
    const sequencia = ++sequenciaRecargaRef.current;
    setRecarregando(true);
    try {
      const atual = await unidadesApi.buscarLocalizacao(localizacao.id);
      if (sequencia !== sequenciaRecargaRef.current) return;
      // Resposta mais antiga que a versão já conhecida nunca sobrescreve a nova
      if (atual.versao_localizacao < versaoConhecidaRef.current) {
        setErro('A localização retornada está desatualizada. Tente recarregar novamente.');
        return;
      }
      aplicarBase(atual);
      setConflito(false);
      setErro(null);
      onAtualizada(atual);
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) { onAcessoNegado(); return; }
      // Mantém o aviso de conflito e o rascunho para nova tentativa
      if (sequencia === sequenciaRecargaRef.current) {
        setErro(mensagemDeErro(e, 'Não foi possível recarregar a localização atual.'));
      }
    } finally {
      if (sequencia === sequenciaRecargaRef.current) setRecarregando(false);
      recargaEmCursoRef.current = false;
    }
  };

  const salvar = async () => {
    const proposta = snapshot;
    if (!proposta || salvandoRef.current) return;
    salvandoRef.current = true;
    setSalvando(true);
    setErro(null);
    try {
      // Envia exatamente a proposta mostrada no diálogo, não o rascunho vigente
      const atualizada = await unidadesApi.atualizarLocalizacao(proposta.unidadeId, {
        ...proposta.payload,
        versao_esperada: proposta.versaoEsperada,
      });
      setConflito(false);
      aplicarBase(atualizada);
      onAtualizada(atualizada);
      onFeedback(`Localização da unidade "${proposta.unidadeNome}" atualizada com sucesso.`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) { onFeedback(mensagemDeErro(e, ''), true); onAcessoNegado(); return; }
      if (e instanceof ApiError && e.status === 409 && e.codigo === CODIGO_CONFLITO_VERSAO_LOCALIZACAO) {
        setConflito(true);
        setErro(null);
      } else {
        const mensagem = mensagemDeErro(e, 'Não foi possível salvar a localização.');
        setErro(mensagem);
        onFeedback(mensagem, true);
      }
    } finally {
      salvandoRef.current = false;
      setSalvando(false);
      setSnapshot(null);
    }
  };

  const idSeletor = `localizacao-unidade-${localizacao.id}`;
  const idOrientacao = `${idSeletor}-orientacao`;
  const removeAlgo =
    snapshot !== null && (snapshot.payload.endereco === null || snapshot.payload.latitude === null);

  return (
    <div
      className="grid gap-3 rounded-md border border-slate-200 px-4 py-3.5"
      aria-busy={ocupado || undefined}
    >
      <div className="flex items-center gap-2">
        <span className="font-bold text-slate-900">{localizacao.nome}</span>
        <Badge tone="neutral">{LABELS_TIPO_UNIDADE[localizacao.tipo] ?? localizacao.tipo}</Badge>
        <span className="ml-auto text-xs text-slate-500">Versão {localizacao.versao_localizacao}</span>
      </div>

      {avisoCadastro && (
        <div className="flex items-center gap-2 text-[0.8125rem] font-semibold text-amber-700">
          <MapPinOff size={16} className="shrink-0" aria-hidden="true" />
          {avisoCadastro}
        </div>
      )}

      {conflito && (
        <Alert tone="warning" title="Esta localização foi alterada por outra pessoa">
          <div className="grid gap-2">
            <span>
              Recarregue a localização atual antes de editar de novo. Suas alterações não salvas serão
              descartadas.
            </span>
            <div>
              <Button size="sm" variant="ghost" disabled={recarregando} onClick={recarregarAtual}>
                {recarregando ? 'Recarregando...' : 'Recarregar localização atual'}
              </Button>
            </div>
          </div>
        </Alert>
      )}

      {erro && <Alert tone="danger">{erro}</Alert>}

      {/* `key` com a revisão local: salvar, recarregar ou descartar reinicia o seletor e invalida respostas tardias */}
      <SeletorLocalMapa
        key={`${localizacao.id}-${revisao}`}
        id={idSeletor}
        label={`Endereço da unidade ${localizacao.nome}`}
        valor={endereco}
        coordenadas={coordenadas}
        onChange={(valor, coords) => {
          setEndereco(valor);
          setCoordenadas(coords);
        }}
        onPendenciaChange={aoMudarPendencia}
        preservarTextoSemEndereco
        preservarLocalizacaoInstitucional
        exibicaoMapa="aberto"
        exibirAtalhosUnidades={false}
        maxLength={TAMANHO_MAXIMO_ENDERECO}
        desabilitado={seletorDesabilitado}
        erro={avaliacao.houveMudanca && avaliacao.erro ? avaliacao.erro : undefined}
        dica={
          coordenadas
            ? `Coordenadas: ${formatarCoordenadas(coordenadas)}`
            : 'Sem coordenadas: o ponto não aparece no mapa até ser marcado.'
        }
      />

      <p
        id={idOrientacao}
        role="status"
        aria-live="polite"
        className={orientacao ? 'text-xs font-semibold text-amber-700' : 'sr-only'}
      >
        {orientacao}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          aria-label={`Salvar localização da unidade ${localizacao.nome}`}
          aria-describedby={orientacao ? idOrientacao : undefined}
          disabled={!podeSalvar}
          onClick={abrirConfirmacao}
        >
          Salvar localização
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Descartar alterações da unidade ${localizacao.nome}`}
          disabled={!podeDescartar}
          onClick={descartar}
        >
          Descartar alterações
        </Button>
        {coordenadas && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Remover coordenadas da unidade ${localizacao.nome}`}
            disabled={seletorDesabilitado}
            onClick={removerCoordenadas}
          >
            Remover coordenadas
          </Button>
        )}
      </div>

      <ConfirmDialog
        isOpen={snapshot !== null}
        title="Confirmar nova localização"
        description={snapshot ? <ResumoProposta proposta={snapshot} /> : ''}
        confirmLabel="Sim, salvar"
        cancelLabel="Cancelar"
        variant={removeAlgo ? 'danger' : 'primary'}
        isLoading={salvando}
        onConfirm={salvar}
        onClose={fecharConfirmacao}
      />
    </div>
  );
}

/**
 * Seção administrativa (SCRUM-279): corrige endereço e coordenadas institucionais das unidades.
 * Consome GET/PATCH /unidades/:id/localizacao (SCRUM-278) e o seletor de mapa (SCRUM-277).
 */
export function LocalizacaoUnidadesSecao({ onFeedback }: Props) {
  const { pode } = usePermissao();
  const permitido = pode('unidades.editarLocalizacao');

  const [localizacoes, setLocalizacoes] = useState<LocalizacaoUnidade[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [errosUnidades, setErrosUnidades] = useState<{ id: number; nome: string; mensagem: string }[]>([]);
  const [tentando, setTentando] = useState<number[]>([]);
  const [acessoNegado, setAcessoNegado] = useState(false);
  const geracao = useRef(0);
  const negarAcesso = useCallback(() => {
    geracao.current += 1;
    setLocalizacoes([]);
    setErrosUnidades([]);
    setAcessoNegado(true);
    setCarregando(false);
  }, []);

  const carregar = useCallback(async () => {
    const atual = ++geracao.current;
    setCarregando(true);
    setErroCarga(null);
    try {
      const unidades = await unidadesApi.listarOpcoes();
      const resultados = await Promise.allSettled(unidades.map((u) => unidadesApi.buscarLocalizacao(u.id)));
      if (atual !== geracao.current) return;
      if (resultados.some((r) => r.status === 'rejected' && r.reason instanceof ApiError && r.reason.status === 403)) {
        negarAcesso();
        return;
      }
      setLocalizacoes(resultados.flatMap((r) => r.status === 'fulfilled' ? [r.value] : []));
      setErrosUnidades(resultados.flatMap((r, i) => r.status === 'rejected' ? [{ id: unidades[i].id, nome: unidades[i].nome, mensagem: mensagemDeErro(r.reason, 'Não foi possível carregar a localização.') }] : []));
    } catch (e) {
      if (atual !== geracao.current) return;
      if (e instanceof ApiError && e.status === 403) { negarAcesso(); return; }
      setErroCarga(mensagemDeErro(e, 'Não foi possível carregar a localização das unidades.'));
    } finally {
      if (atual === geracao.current) setCarregando(false);
    }
  }, [negarAcesso]);

  const tentarUnidade = async (id: number) => {
    if (tentando.includes(id)) return;
    const atual = geracao.current;
    setTentando((lista) => [...lista, id]);
    try {
      const localizacao = await unidadesApi.buscarLocalizacao(id);
      if (atual !== geracao.current) return;
      setLocalizacoes((lista) => [...lista, localizacao]);
      setErrosUnidades((lista) => lista.filter((item) => item.id !== id));
    } catch (e) {
      if (atual !== geracao.current) return;
      if (e instanceof ApiError && e.status === 403) { negarAcesso(); return; }
      setErrosUnidades((lista) => lista.map((item) => item.id === id ? { ...item, mensagem: mensagemDeErro(e, 'Não foi possível carregar a localização.') } : item));
    } finally {
      setTentando((lista) => lista.filter((item) => item !== id));
    }
  };

  useEffect(() => {
    if (permitido) carregar();
    return () => { geracao.current += 1; setLocalizacoes([]); };
  }, [permitido, carregar]);

  if (!permitido) return null;

  // Só aceita a resposta se não for mais antiga que a versão já exibida
  const substituir = (nova: LocalizacaoUnidade) =>
    setLocalizacoes((lista) =>
      lista.map((l) => (l.id === nova.id && nova.versao_localizacao >= l.versao_localizacao ? nova : l)),
    );

  return (
    <Card>
      <div className="border-b border-slate-200 px-5 py-4">
        <div className="text-base font-bold text-slate-900">Localização das unidades</div>
        <div className="mt-1 text-xs text-slate-500">
          Endereço e coordenadas oficiais de cada unidade. Use o mapa ou digite o endereço manualmente.
        </div>
      </div>

      <div className="grid gap-4 px-5 py-4">
        {acessoNegado && <Alert tone="danger">Você não tem permissão para consultar a localização das unidades.</Alert>}
        {carregando && <div className="text-slate-500">Carregando localização das unidades...</div>}

        {!carregando && erroCarga && (
          <div className="flex flex-wrap items-center gap-2 text-rose-700">
            <AlertCircle size={18} className="shrink-0" />
            <span className="text-sm font-semibold">{erroCarga}</span>
            <Button variant="ghost" size="sm" onClick={carregar}>
              Tentar novamente
            </Button>
          </div>
        )}

        {!carregando && !erroCarga && !acessoNegado && errosUnidades.length === 0 && localizacoes.length === 0 && (
          <div className="text-slate-500">Nenhuma unidade cadastrada.</div>
        )}

        {!carregando &&
          !erroCarga &&
          localizacoes.map((l) => (
            <CartaoLocalizacao key={l.id} localizacao={l} onAtualizada={substituir} onFeedback={onFeedback} onAcessoNegado={negarAcesso} />
          ))}
        {!carregando && errosUnidades.map((erro) => (
          <Alert key={erro.id} tone="danger">
            <span>{erro.nome}: {erro.mensagem}</span>{' '}
            <Button variant="ghost" size="sm" disabled={tentando.includes(erro.id)} onClick={() => void tentarUnidade(erro.id)}>Tentar novamente</Button>
          </Alert>
        ))}
      </div>
    </Card>
  );
}
