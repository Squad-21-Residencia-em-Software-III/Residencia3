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
  ResultadoConferencia,
  SituacaoFonte,
  VerificacaoMulta,
} from '../../types/multa';
import { multasApi } from '../../services/api/multasApi';
import { ApiError, mensagemDeErro } from '../../services/api/http';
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

/**
 * Conferência manual da multa em fonte oficial autorizada, por órgão. Dimensão separada do pagamento:
 * registrar uma conferência nunca altera o status de pagamento interno, e vice-versa.
 */
export function ConferenciaMulta({ multa, identificacaoEditada, onRegistrada, onRecarregar }: ConferenciaMultaProps) {
  const base = useId();
  const agora = useMemo(() => dataHoraLocalMulta(new Date()), []);
  const infracaoLocal = dataHoraLocalMulta(multa.data_infracao);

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
  const enviandoRef = useRef(false);
  const [recarregarObrigatorio, setRecarregarObrigatorio] = useState(false);

  const [historicoAberto, setHistoricoAberto] = useState(false);
  const [historico, setHistorico] = useState<Conferencia[] | null>(null);
  const [erroHistorico, setErroHistorico] = useState('');
  const [versaoHistorico, setVersaoHistorico] = useState(0);

  useEffect(() => {
    let ativo = true;
    multasApi
      .fontesConferencia()
      .then((lista) => ativo && setFontes(lista))
      .catch((e) => ativo && setErroFontes(mensagemDeErro(e)));
    return () => {
      ativo = false;
    };
  }, []);

  useEffect(() => {
    if (!historicoAberto) return;
    let ativo = true;
    multasApi
      .conferencias(multa.id)
      .then((lista) => {
        if (ativo) {
          setHistorico(lista);
          setErroHistorico('');
        }
      })
      .catch((e) => ativo && setErroHistorico(mensagemDeErro(e)));
    return () => {
      ativo = false;
    };
  }, [historicoAberto, multa.id, versaoHistorico]);

  const habilitadas = fontes.filter((f) => f.habilitada && f.canal === 'MANUAL');
  const naoHabilitadas = fontes.filter((f) => !f.habilitada);
  const fonteSelecionada = habilitadas.find((f) => f.codigo === fonte);
  const localizado = resultado !== '' && RESULTADOS_LOCALIZADOS.includes(resultado);
  const bloqueada = identificacaoEditada || recarregarObrigatorio;
  const ultima = verificacao.ultima_conferencia;

  const registrar = async () => {
    if (enviandoRef.current || bloqueada) return;
    if (!fonte) return setErro('Selecione a fonte consultada.');
    if (!resultado) return setErro('Informe o resultado da consulta.');
    const dados = {
      fonte,
      resultado,
      situacao_fonte: localizado ? (situacaoFonte || null) : null,
      consultado_em: consultadoEm,
      referencia,
      observacao,
    };
    const problema = validarConferencia(dados, dataHoraLocalMulta(new Date()), infracaoLocal);
    if (problema) return setErro(problema);

    enviandoRef.current = true;
    setEnviando(true);
    setErro('');
    setAviso('');
    try {
      const resposta = await multasApi.registrarConferencia(multa.id, {
        ...dados,
        versao_identificacao: versaoIdentificacao,
      });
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
      if (e instanceof ApiError && e.codigo === 'IDENTIFICACAO_DESATUALIZADA') {
        setRecarregarObrigatorio(true);
        setErro('A identificação da multa foi alterada por outra pessoa. Recarregue os dados e confira novamente.');
      } else {
        setErro(mensagemDeErro(e));
      }
    } finally {
      enviandoRef.current = false;
      setEnviando(false);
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
        A conferência não altera o status de pagamento. Ausência de resultado ou fonte indisponível não prova que
        não existam multas.
      </p>

      {identificacaoEditada && (
        <Alert tone="warning" className="mt-2">
          Salve as alterações de veículo, órgão ou auto antes de registrar a conferência.
        </Alert>
      )}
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
          disabled={bloqueada}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => setFonte(e.target.value as FonteConferencia | '')}
          descricao={
            fonteSelecionada
              ? `${fonteSelecionada.competencia} ${fonteSelecionada.encaminhamento ?? ''}`.trim()
              : 'Use apenas fontes oficiais autorizadas.'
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
          disabled={bloqueada}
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
            disabled={bloqueada}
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
          min={infracaoLocal}
          max={agora}
          disabled={bloqueada}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setConsultadoEm(e.target.value)}
        />

        <Input
          label="Referência da consulta"
          value={referencia}
          maxLength={REFERENCIA_MAXIMA}
          disabled={bloqueada}
          descricao="Protocolo ou código da consulta. Não informe CPF, CNH ou Renavam."
          onChange={(e: ChangeEvent<HTMLInputElement>) => setReferencia(e.target.value)}
        />
      </div>

      <Textarea
        label={resultado === 'DIVERGENTE' ? 'Observação *' : 'Observação'}
        value={observacao}
        maxLength={OBSERVACAO_MAXIMA}
        disabled={bloqueada}
        descricao="Descreva divergências ou o encaminhamento ao órgão autuador, sem documentos pessoais."
        onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setObservacao(e.target.value)}
      />

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" disabled={bloqueada || enviando} onClick={registrar}>
          {enviando ? 'Registrando…' : 'Registrar conferência'}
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

      <details className="mt-3 text-sm" onToggle={(e) => setHistoricoAberto((e.currentTarget as HTMLDetailsElement).open)}>
        <summary className="cursor-pointer font-semibold text-text-secondary">Histórico de conferências</summary>
        <div aria-live="polite" className="mt-2">
          {erroHistorico && <p className="text-rose-700">Não foi possível carregar o histórico: {erroHistorico}</p>}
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
                  </p>
                  {!c.identificacao_vigente && (
                    <p className="text-xs text-purple">Feita sobre identificação anterior (versão {c.versao_identificacao}).</p>
                  )}
                  {c.referencia && <p className="mt-1">Referência: {c.referencia}</p>}
                  {c.observacao && <p className="mt-1">Observação: {c.observacao}</p>}
                </li>
              ))}
            </ol>
          )}
        </div>
      </details>
    </section>
  );
}
