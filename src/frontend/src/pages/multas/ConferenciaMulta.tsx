import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { Alert, Badge, Button, Input, Select, Textarea } from '../../components/ui';
import {
  LABELS_RESULTADO_CONFERENCIA,
  LABELS_SITUACAO_FONTE,
  LABELS_SITUACAO_VERIFICACAO,
  RESULTADOS_CONFERENCIA,
  RESULTADOS_LOCALIZADOS,
  SITUACOES_FONTE,
} from '../../types/multa';
import type {
  ConferenciaMulta as Conferencia,
  FonteConferencia,
  FonteConferenciaInfo,
  Multa,
  NovaConferenciaInput,
  ResultadoConferencia,
  SituacaoFonte,
  VerificacaoMulta,
} from '../../types/multa';
import { multasApi } from '../../services/api/multasApi';
import { ApiError, mensagemDeErro, tokenStorage } from '../../services/api/http';
import { dataHoraLocalMulta, FUSO_MULTAS } from '../../utils/dataMulta';
import {
  OBSERVACAO_MAXIMA,
  REFERENCIA_MAXIMA,
  TOM_SITUACAO_VERIFICACAO,
  validarConferencia,
} from '../../utils/conferenciaMulta';

interface ConferenciaMultaProps {
  /** Multa já salva: a conferência vale para os identificadores persistidos. */
  multa: Multa;
  /** Órgão, auto ou veículo editados e ainda não salvos: a conferência fica bloqueada. */
  identificacaoEditada: boolean;
  /** Chamado após registrar, para atualizar a listagem. */
  onRegistrada?: () => void;
  onRecarregar?: () => void;
}

const quando = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', {
    timeZone: FUSO_MULTAS,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

const VERIFICACAO_INICIAL: VerificacaoMulta = {
  situacao: 'NAO_VERIFICADA',
  origem: 'REGISTRO_INTERNO',
  versao_identificacao: 1,
  ultima_conferencia: null,
};

const tentativasIncertas = new Map<string, NovaConferenciaInput>();
const removerOuvinteSessao = tokenStorage.aoMudar(() => tentativasIncertas.clear());
if (import.meta.hot) import.meta.hot.dispose(() => { tentativasIncertas.clear(); removerOuvinteSessao(); });

/**
 * Conferência manual da multa em fonte oficial autorizada, por órgão. Dimensão separada do pagamento:
 * registrar uma conferência nunca altera o status de pagamento interno, e vice-versa.
 */
export function ConferenciaMulta({ multa, identificacaoEditada, onRegistrada, onRecarregar }: ConferenciaMultaProps) {
  const base = useId();
  const agora = useMemo(() => dataHoraLocalMulta(new Date()), []);
  const infracaoLocal = dataHoraLocalMulta(multa.data_infracao);
  const minimoConsulta = multa.precisao_data_infracao === 'INSTANTE' ? infracaoLocal : `${infracaoLocal.slice(0, 10)}T00:00`;

  const [fontes, setFontes] = useState<FonteConferenciaInfo[]>([]);
  const [erroFontes, setErroFontes] = useState('');
  const [verificacao, setVerificacao] = useState<VerificacaoMulta>(
    multa.verificacao ?? { ...VERIFICACAO_INICIAL, versao_identificacao: multa.versao_identificacao ?? 1 },
  );
  const versaoIdentificacao = multa.versao_identificacao ?? verificacao.versao_identificacao;

  const [fonte, setFonte] = useState<FonteConferencia | ''>('');
  const [resultado, setResultado] = useState<ResultadoConferencia | ''>('');
  const [situacaoFonte, setSituacaoFonte] = useState<SituacaoFonte | ''>('');
  const [consultadoEm, setConsultadoEm] = useState(agora);
  const [referencia, setReferencia] = useState('');
  const [observacao, setObservacao] = useState('');
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');
  const [enviando, setEnviando] = useState(false);
  const contexto = `${multa.id}:${versaoIdentificacao}:${tokenStorage.revisao()}`;
  const [tentativa, setTentativa] = useState<NovaConferenciaInput | null>(() => tentativasIncertas.get(contexto) ?? null);
  const enviandoRef = useRef(false);
  const envioAbort = useRef<AbortController | null>(null);
  const [recarregarObrigatorio, setRecarregarObrigatorio] = useState(false);

  const [historicoAberto, setHistoricoAberto] = useState(false);
  const [historico, setHistorico] = useState<Conferencia[] | null>(null);
  const [erroHistorico, setErroHistorico] = useState('');
  const [versaoHistorico, setVersaoHistorico] = useState(0);
  const [maisHistorico, setMaisHistorico] = useState(false);
  const [carregandoMais, setCarregandoMais] = useState(false);

  const contextoRef = useRef(contexto);
  contextoRef.current = contexto;
  const ativa = useRef(true);
  const [acessoRevogado, setAcessoRevogado] = useState(false);
  const acessoRevogadoRef = useRef(false);
  const requisicaoHistorico = useRef(0);
  const cursorAbort = useRef<AbortController | null>(null);
  const valido = (capturado: string, revisao: number) => !acessoRevogadoRef.current && ativa.current && contextoRef.current === capturado && tokenStorage.revisao() === revisao;
  const revogar = () => {
    tentativasIncertas.delete(contexto);
    acessoRevogadoRef.current = true; setAcessoRevogado(true); setHistorico(null); setFontes([]); setTentativa(null);
    setReferencia(''); setObservacao(''); setAviso('');
    setVerificacao({ ...VERIFICACAO_INICIAL, versao_identificacao: versaoIdentificacao });
  };
  useEffect(() => {
    ativa.current = true; acessoRevogadoRef.current = false;
    setAcessoRevogado(false); setHistorico(null); setFontes([]); setTentativa(tentativasIncertas.get(contexto) ?? null);
    setVerificacao(multa.verificacao ?? { ...VERIFICACAO_INICIAL, versao_identificacao: multa.versao_identificacao ?? 1 });
    setReferencia(''); setObservacao(''); setAviso(''); setErro('');
    enviandoRef.current = false; setEnviando(false);
    return () => { ativa.current = false; envioAbort.current?.abort(); cursorAbort.current?.abort(); };
  }, [contexto]);

  useEffect(() => {
    const controller = new AbortController();
    const revisao = tokenStorage.revisao();
    multasApi.fontesConferencia(controller.signal)
      .then((lista) => { if (valido(contexto, revisao)) setFontes(lista); })
      .catch((e) => {
        if (!valido(contexto, revisao) || controller.signal.aborted) return;
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) revogar();
        else setErroFontes(mensagemDeErro(e));
      });
    return () => controller.abort();
  }, [contexto]);

  useEffect(() => {
    if (!historicoAberto || acessoRevogado) return;
    const controller = new AbortController();
    const revisao = tokenStorage.revisao();
    const requisicao = ++requisicaoHistorico.current;
    setCarregandoMais(false);
    multasApi.conferencias(multa.id, controller.signal)
      .then((lista) => {
        if (valido(contexto, revisao) && requisicaoHistorico.current === requisicao) { setHistorico(lista); setMaisHistorico(lista.length === 200); setErroHistorico(''); }
      })
      .catch((e) => {
        if (!valido(contexto, revisao) || controller.signal.aborted || requisicaoHistorico.current !== requisicao) return;
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) revogar();
        else { setHistorico(null); setErroHistorico(mensagemDeErro(e)); }
      });
    return () => { requisicaoHistorico.current += 1; controller.abort(); cursorAbort.current?.abort(); };
  }, [historicoAberto, multa.id, versaoHistorico, contexto, acessoRevogado]);

  const carregarAnteriores = async () => {
    const ultimo = historico?.at(-1);
    if (!ultimo || carregandoMais || acessoRevogado) return;
    const revisao = tokenStorage.revisao();
    const requisicao = requisicaoHistorico.current;
    const controller = new AbortController();
    cursorAbort.current = controller;
    setCarregandoMais(true); setErroHistorico('');
    try {
      const lista = await multasApi.conferencias(multa.id, controller.signal, { antes_em: ultimo.consultado_em, antes_id: String(ultimo.id) });
      if (!valido(contexto, revisao) || requisicaoHistorico.current !== requisicao) return;
      setHistorico((atual) => {
        const ids = new Set((atual ?? []).map((c) => c.id));
        return [...(atual ?? []), ...lista.filter((c) => !ids.has(c.id))];
      });
      setMaisHistorico(lista.length === 200);
    } catch (e) {
      if (!valido(contexto, revisao) || requisicaoHistorico.current !== requisicao || controller.signal.aborted) return;
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) revogar();
      else setErroHistorico(mensagemDeErro(e));
    } finally { if (valido(contexto, revisao) && requisicaoHistorico.current === requisicao) setCarregandoMais(false); }
  };

  const habilitadas = fontes.filter((f) => f.habilitada && f.canal === 'MANUAL');
  const naoHabilitadas = fontes.filter((f) => !f.habilitada);
  const fonteSelecionada = habilitadas.find((f) => f.codigo === fonte);
  const localizado = resultado !== '' && RESULTADOS_LOCALIZADOS.includes(resultado);
  const bloqueada = identificacaoEditada || recarregarObrigatorio || acessoRevogado;
  const ultima = verificacao.ultima_conferencia;

  const registrar = async () => {
    if (enviandoRef.current || bloqueada) return;
    if (!tentativa && !fonte) return setErro('Selecione a fonte consultada.');
    if (!tentativa && !resultado) return setErro('Informe o resultado da consulta.');
    const dados = tentativa ?? {
      fonte: fonte as FonteConferencia,
      resultado: resultado as ResultadoConferencia,
      situacao_fonte: localizado ? (situacaoFonte || null) : null,
      consultado_em: consultadoEm,
      referencia,
      observacao,
    };
    const problema = tentativa ? null : validarConferencia(dados, dataHoraLocalMulta(new Date()), minimoConsulta);
    if (problema) return setErro(problema);
    const revisao = tokenStorage.revisao();
    const contextoEnvio = contexto;
    if (!valido(contextoEnvio, revisao)) return;
    const envio: NovaConferenciaInput = tentativa ?? {
      ...dados, versao_identificacao: versaoIdentificacao, chave_idempotencia: crypto.randomUUID(),
    };
    tentativasIncertas.set(contexto, envio);
    setTentativa(envio);
    const controller = new AbortController();
    envioAbort.current = controller;
    enviandoRef.current = true;
    setEnviando(true);
    setErro('');
    setAviso('');
    try {
      const resposta = await multasApi.registrarConferencia(multa.id, envio, controller.signal);
      if (!valido(contextoEnvio, revisao)) return;
      const recibo = resposta?.conferencia;
      if (!Number.isInteger(recibo?.id) || recibo.id <= 0 || recibo.multa_id !== multa.id ||
          recibo.fonte !== envio.fonte || recibo.resultado !== envio.resultado ||
          recibo.versao_identificacao !== envio.versao_identificacao ||
          !resposta.verificacao || !(resposta.verificacao.situacao in LABELS_SITUACAO_VERIFICACAO)) {
        throw new Error('Resposta incoerente');
      }
      tentativasIncertas.delete(contextoEnvio);
      setTentativa(null);
      setVerificacao(resposta.verificacao);
      setFonte('');
      setResultado('');
      setSituacaoFonte('');
      setReferencia('');
      setObservacao('');
      setVersaoHistorico((v) => v + 1);
      setAviso('Conferência registrada.');
      onRegistrada?.();
    } catch (e) {
      if (!valido(contextoEnvio, revisao)) return;
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        revogar(); setErro('Acesso revogado. Revalide sua sessão para continuar.'); return;
      }
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) {
        tentativasIncertas.delete(contextoEnvio);
        setTentativa(null);
      }
      if (e instanceof ApiError && e.codigo === 'IDENTIFICACAO_DESATUALIZADA') {
        setRecarregarObrigatorio(true);
        setErro('A identificação da multa foi alterada por outra pessoa. Recarregue os dados e confira novamente.');
      } else {
        setErro(e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429
          ? mensagemDeErro(e) : 'Resultado incerto. Reenvie a mesma tentativa para confirmar o registro. Ao recarregar a página, consulte o histórico antes de iniciar outra tentativa.');
      }
    } finally {
      if (valido(contextoEnvio, revisao)) { enviandoRef.current = false; setEnviando(false); }
    }
  };

  return (
    <section aria-labelledby={`${base}-titulo`} className="mt-4 rounded-md border border-border p-3">
      <h3 id={`${base}-titulo`} className="font-semibold text-text-secondary">
        Conferência por órgão
      </h3>

      <div role="status" className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <span>Situação da verificação:</span>
        <Badge tone={TOM_SITUACAO_VERIFICACAO[verificacao.situacao]}>
          {LABELS_SITUACAO_VERIFICACAO[verificacao.situacao]}
        </Badge>
        {ultima && (
          <span className="text-xs text-text-muted">
            Última consulta em {quando(ultima.consultado_em)} · {LABELS_RESULTADO_CONFERENCIA[ultima.resultado]}
            {ultima.situacao_fonte ? ` · ${LABELS_SITUACAO_FONTE[ultima.situacao_fonte]}` : ''}
          </span>
        )}
      </div>

      <p className="mt-2 text-xs text-text-muted">
        {multa.precisao_data_infracao === 'LEGADO_DESCONHECIDO' && 'A infração legada não tem horário comprovado; a comparação usa apenas o dia civil. '}
        A conferência não altera o status de pagamento. Ausência de resultado ou fonte indisponível não prova que
        não existam multas.
      </p>

      {identificacaoEditada && (
        <Alert tone="warning" className="mt-2">
          Salve as alterações de veículo, órgão ou auto e da data da infração antes de registrar a conferência.
        </Alert>
      )}
      {acessoRevogado && <Alert tone="danger" className="mt-2">Acesso revogado. Revalide sua sessão para continuar.</Alert>}
      {erroFontes && (
        <Alert tone="danger" className="mt-2">
          Não foi possível carregar as fontes de conferência: {erroFontes}
        </Alert>
      )}
      {erro && (
        <Alert tone="danger" className="mt-2">
          {erro}
        </Alert>
      )}

      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Select
          label="Fonte consultada *"
          value={fonte}
          disabled={bloqueada || !!tentativa || enviando}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => setFonte(e.target.value as FonteConferencia | '')}
          descricao={
            fonteSelecionada
              ? `${fonteSelecionada.competencia} ${fonteSelecionada.encaminhamento ?? ''}`.trim()
              : 'Procedimento manual disponível; confirme autorização institucional e cobertura.'
          }
        >
          <option value="">Selecione a fonte</option>
          {habilitadas.map((f) => (
            <option key={f.codigo} value={f.codigo}>
              {f.nome}
            </option>
          ))}
        </Select>

        <Select
          label="Resultado *"
          value={resultado}
          disabled={bloqueada || !!tentativa || enviando}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => {
            const novo = e.target.value as ResultadoConferencia | '';
            setResultado(novo);
            if (novo === '' || !RESULTADOS_LOCALIZADOS.includes(novo)) setSituacaoFonte('');
          }}
        >
          <option value="">Selecione o resultado</option>
          {RESULTADOS_CONFERENCIA.map((r) => (
            <option key={r} value={r}>
              {LABELS_RESULTADO_CONFERENCIA[r]}
            </option>
          ))}
        </Select>

        {localizado && (
          <Select
            label="Situação exibida pela fonte *"
            value={situacaoFonte}
            disabled={bloqueada || !!tentativa || enviando}
            onChange={(e: ChangeEvent<HTMLSelectElement>) => setSituacaoFonte(e.target.value as SituacaoFonte | '')}
          >
            <option value="">Selecione a situação</option>
            {SITUACOES_FONTE.map((s) => (
              <option key={s} value={s}>
                {LABELS_SITUACAO_FONTE[s]}
              </option>
            ))}
          </Select>
        )}

        <Input
          label="Data e hora da consulta *"
          type="datetime-local"
          value={consultadoEm}
          min={minimoConsulta}
          step="0.000001"
          descricao="Para infração com horário conhecido, a conferência é comparada ao instante exato, incluindo segundos e frações."
          max={`${dataHoraLocalMulta(new Date())}:59.999999`}
          disabled={bloqueada || !!tentativa || enviando}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setConsultadoEm(e.target.value)}
        />

        <Input
          label="Referência da consulta"
          value={referencia}
          maxLength={REFERENCIA_MAXIMA}
          disabled={bloqueada || !!tentativa || enviando}
          descricao="Protocolo ou código da consulta. Não informe CPF, CNH ou Renavam."
          onChange={(e: ChangeEvent<HTMLInputElement>) => setReferencia(e.target.value)}
        />
      </div>

      <Textarea
        label={resultado === 'DIVERGENTE' ? 'Observação *' : 'Observação'}
        value={observacao}
        maxLength={OBSERVACAO_MAXIMA}
        disabled={bloqueada || !!tentativa || enviando}
        descricao="Descreva divergências ou o encaminhamento ao órgão autuador, sem documentos pessoais."
        onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setObservacao(e.target.value)}
      />

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" disabled={bloqueada || enviando} onClick={registrar}>
          {enviando ? 'Registrando…' : tentativa ? 'Reenviar tentativa' : 'Registrar conferência'}
        </Button>
        <span role="status" className="text-sm text-text-muted">
          {aviso}
        </span>
        {recarregarObrigatorio && onRecarregar && (
          <Button type="button" variant="outline" onClick={onRecarregar}>
            Recarregar multas
          </Button>
        )}
      </div>

      {naoHabilitadas.length > 0 && (
        <p className="mt-2 text-xs text-text-muted">
          Não habilitadas: {naoHabilitadas.map((f) => `${f.nome} (${f.pendencias.join(' ')})`).join('; ')}
        </p>
      )}

      {!acessoRevogado && <details className="mt-3 text-sm" onToggle={(e) => setHistoricoAberto((e.currentTarget as HTMLDetailsElement).open)}>
        <summary className="cursor-pointer font-semibold text-text-secondary">Histórico de conferências</summary>
        <div aria-live="polite" className="mt-2">
          {erroHistorico && <p className="text-danger-strong">Não foi possível carregar o histórico: {erroHistorico}</p>}
          {!erroHistorico && historico === null && <p className="text-text-muted">Carregando…</p>}
          {historico?.length === 0 && <p className="text-text-muted">Nenhuma conferência registrada.</p>}
          {historico && historico.length > 0 && (
            <ol className="grid gap-2">
              {historico.map((c) => (
                <li key={c.id} className="rounded-md border border-border p-2.5">
                  <p>
                    <strong>{LABELS_RESULTADO_CONFERENCIA[c.resultado]}</strong>
                    {c.situacao_fonte ? ` · ${LABELS_SITUACAO_FONTE[c.situacao_fonte]}` : ''}
                    {' · '}
                    {fontes.find((f) => f.codigo === c.fonte)?.nome ?? c.fonte}
                  </p>
                  <p className="text-xs text-text-muted">
                    Consulta em {quando(c.consultado_em)} · registrada em {quando(c.registrado_em)} por{' '}
                    {c.autor_nome ?? `usuário ${c.autor_id}`}
                    {c.orgao_autuador_conferido ? ` · órgão: ${c.orgao_autuador_conferido}` : ''}
                    {c.auto_conferido ? ` · auto: ${c.auto_conferido}` : ''}
                    {c.placa_conferida ? ` · placa: ${c.placa_conferida}` : ''}
                    {c.veiculo_conferido_id ? ` · veículo: ${c.veiculo_conferido_id}` : ''}
                  </p>
                  {c.auto_conferido == null && c.placa_conferida == null && c.veiculo_conferido_id == null && (
                    <p className="text-xs text-text-muted">Identificação histórica incompleta: o registro foi feito antes da gravação dos dados de referência.</p>
                  )}
                  {!c.identificacao_vigente && (
                    <p className="text-xs text-purple">Feita sobre identificação anterior (versão {c.versao_identificacao}).</p>
                  )}
                  {c.referencia && <p className="mt-1">Referência: {c.referencia}</p>}
                  {c.observacao && <p className="mt-1">Observação: {c.observacao}</p>}
                </li>
              ))}
            </ol>
          )}
          {maisHistorico && <Button type="button" variant="outline" disabled={carregandoMais} onClick={carregarAnteriores}>Carregar conferências anteriores</Button>}
        </div>
      </details>}
    </section>
  );
}
