import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { IndicadorCnh } from '../../components/IndicadorCnh';
import { Alert, Badge, Button, Checkbox, Input, Modal, Select, Textarea } from '../../components/ui';
import { ApiError, mensagemDeErro } from '../../services/api/http';
import { motoristasApi } from '../../services/api/motoristasApi';
import type {
  ConferenciaCnh,
  FonteConferenciaCnh,
  HistoricoConferenciasCnh,
  ResultadoConferenciaCnh,
} from '../../types/conferenciaCnh';
import type { MotoristaDetalhe } from '../../types/motorista';
import { cn } from '../../utils/cn';
import { dataCivilValida, hojeCivil } from '../../utils/cnh';
import {
  apresentarConferencia,
  AVISO_CONFERENCIA_MANUAL,
  AVISO_DADOS_CONFERENCIA,
  contemSequenciaDeDigitos,
  dataCivilBr,
  FONTES_CONFERENCIA,
  instanteBr,
  RESULTADOS_CONFERENCIA,
  rotuloFonte,
  rotuloResultado,
} from '../../utils/conferenciaCnh';

const TAMANHO_JUSTIFICATIVA = 280;
const DATA_MINIMA = '2000-01-01';
type Campo = 'fonte' | 'resultado' | 'data_conferencia' | 'justificativa' | 'comparado';
type Erros = Partial<Record<Campo | 'geral', string>>;
const CAMPOS: Campo[] = ['fonte', 'resultado', 'data_conferencia', 'justificativa'];
// Erros de regra do servidor que pertencem a um campo do formulário
const CAMPO_DO_CODIGO: Record<string, Campo> = {
  CONFERENCIA_ANTERIOR_A_REVISAO: 'data_conferencia',
  CONFERENCIA_SEM_DADOS_CADASTRAIS: 'resultado',
};

function errosDaApi(erro: unknown): Erros {
  if (!(erro instanceof ApiError)) return { geral: mensagemDeErro(erro) };
  const campoDoCodigo = erro.codigo ? CAMPO_DO_CODIGO[erro.codigo] : undefined;
  if (campoDoCodigo) return { [campoDoCodigo]: erro.message };
  const erros: Erros = {};
  for (const detalhe of erro.detalhes) {
    const campo = CAMPOS.find((c) => c === detalhe.campo);
    if (campo && !erros[campo]) erros[campo] = detalhe.mensagem;
  }
  return Object.keys(erros).length ? erros : { geral: erro.message };
}

/** Erro sem resposta do servidor: o envio pode ter sido gravado, então o retry usa a mesma chave. */
const falhaSemResposta = (erro: unknown) => !(erro instanceof ApiError) || erro.status >= 500;

interface Carga {
  historico: HistoricoConferenciasCnh;
  /** Leitura protegida da 308 com os dados a comparar; null quando indisponível. */
  cadastro: MotoristaDetalhe | null;
}

interface Props {
  motoristaId: number;
  /** Só quem tem competência sobre o motorista vê o formulário; o servidor confere de novo. */
  podeRegistrar: boolean;
  /**
   * O detalhe da 308 (`GET /motoristas/:id`) está ativo. Sem ele não há como comparar número, categoria e
   * validade, e "Confere com o cadastro" não é oferecido (o servidor também recusa).
   */
  leituraCadastral: boolean;
  onClose: () => void;
  onRegistrada: () => void;
}

export function ModalConferenciasCnh({ motoristaId, podeRegistrar, leituraCadastral, onClose, onRegistrada }: Props) {
  const idResultado = useId();
  const montado = useRef(false);
  const envio = useRef(false);
  const chave = useRef<string>(crypto.randomUUID());
  const [carga, setCarga] = useState<'carregando' | 'pronta' | 'falhou'>('carregando');
  const [tentativa, setTentativa] = useState(0);
  const [dados, setDados] = useState<Carga | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [fonte, setFonte] = useState<FonteConferenciaCnh | ''>('');
  const [resultado, setResultado] = useState<ResultadoConferenciaCnh | ''>('');
  const [comparado, setComparado] = useState(false);
  const [data, setData] = useState(hojeCivil());
  const [justificativa, setJustificativa] = useState('');
  const [erros, setErros] = useState<Erros>({});

  useLayoutEffect(() => {
    montado.current = true;
    return () => { montado.current = false; };
  }, []);

  useEffect(() => {
    const consulta = new AbortController();
    const cadastro = leituraCadastral && podeRegistrar
      // Indisponível (404, 403, rede) não impede o histórico: só retira a opção positiva.
      ? motoristasApi.buscar(motoristaId, consulta.signal).catch(() => null)
      : Promise.resolve(null);
    Promise.all([motoristasApi.listarConferencias(motoristaId, consulta.signal), cadastro])
      .then(([historico, detalhe]) => {
        if (consulta.signal.aborted) return;
        if (historico?.motorista?.id !== motoristaId || !Array.isArray(historico.historico)) {
          throw new Error('Não foi possível confirmar o motorista selecionado.');
        }
        const valido = detalhe?.id === motoristaId ? detalhe : null;
        if (valido && valido.versao_cnh !== historico.motorista.versao_cnh) {
          throw new Error('A CNH foi alterada durante a consulta. Tente novamente para comparar os dados atuais.');
        }
        setDados({ historico, cadastro: valido });
        setCarga('pronta');
      })
      .catch((erro) => {
        if (consulta.signal.aborted) return;
        setErros({ geral: mensagemDeErro(erro) });
        setCarga('falhou');
      });
    return () => consulta.abort();
  }, [motoristaId, tentativa, leituraCadastral, podeRegistrar]);

  const recarregar = () => {
    setErros({});
    setCarga('carregando');
    setTentativa((t) => t + 1);
  };

  /** Descarta toda a declaração: nada do que foi escolhido para uma revisão vale para outra. */
  const limparFormulario = () => {
    setFonte('');
    setResultado('');
    setComparado(false);
    setData(hojeCivil());
    setJustificativa('');
    chave.current = crypto.randomUUID();
  };

  const cadastro = dados?.cadastro ?? null;
  const inicioRevisao = dados?.historico.motorista.cnh_revisada_em ?? null;
  const dataMinima = inicioRevisao && inicioRevisao > DATA_MINIMA ? inicioRevisao : DATA_MINIMA;
  const exigeJustificativa = resultado !== '' && resultado !== 'CONFERE';
  const bloqueado = carga !== 'pronta' || salvando;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (envio.current || bloqueado || !dados) return;
    setAviso(null);

    const texto = justificativa.trim();
    const novos: Erros = {};
    if (!fonte) novos.fonte = 'Selecione a fonte consultada.';
    if (!resultado) novos.resultado = 'Selecione o resultado.';
    else if (resultado === 'CONFERE' && !cadastro) novos.resultado = 'Sem os dados do cadastro não é possível confirmar que conferem.';
    else if (resultado === 'CONFERE' && !comparado) novos.comparado = 'Confirme que comparou os dados do cadastro mostrados acima.';
    if (!dataCivilValida(data)) novos.data_conferencia = 'Informe a data da conferência.';
    else if (data > hojeCivil()) novos.data_conferencia = 'A data da conferência não pode estar no futuro.';
    else if (data < DATA_MINIMA) novos.data_conferencia = 'A data deve ser a partir de 01/01/2000.';
    else if (inicioRevisao && data < inicioRevisao) {
      novos.data_conferencia = `A CNH foi alterada em ${dataCivilBr(inicioRevisao)}. Uma observação anterior não vale para os dados atuais.`;
    }
    if (exigeJustificativa && !texto) novos.justificativa = 'Descreva brevemente o motivo quando o resultado não for "confere".';
    else if (texto.length > TAMANHO_JUSTIFICATIVA) novos.justificativa = `Use no máximo ${TAMANHO_JUSTIFICATIVA} caracteres.`;
    else if (contemSequenciaDeDigitos(texto)) novos.justificativa = AVISO_DADOS_CONFERENCIA;
    setErros(novos);
    if (Object.keys(novos).length || !fonte || !resultado) return;

    envio.current = true;
    setSalvando(true);
    try {
      await motoristasApi.registrarConferencia(
        motoristaId,
        { fonte, resultado, data_conferencia: data, ...(texto && { justificativa: texto }) },
        // A versão é a da leitura que o gestor comparou (a mesma do histórico, conferida na carga)
        cadastro?.versao_cnh ?? dados.historico.motorista.versao_cnh,
        chave.current,
      );
    } catch (erro) {
      if (!montado.current) return;
      if (erro instanceof ApiError && erro.codigo === 'CNH_DESATUALIZADA') {
        // A declaração era sobre a revisão anterior: não é reenviada com a nova versão.
        limparFormulario();
        recarregar();
        setAviso('A CNH foi alterada enquanto você conferia. Compare os dados atualizados e escolha o resultado de novo.');
        return;
      }
      if (erro instanceof ApiError && erro.codigo === 'IDEMPOTENCIA_CONFLITO') chave.current = crypto.randomUUID();
      // Sem resposta do servidor a chave é mantida: repetir o envio não duplica o registro.
      setErros(errosDaApi(erro));
      if (falhaSemResposta(erro)) setAviso('Se o problema persistir, tente de novo: o mesmo envio não será gravado duas vezes.');
      return;
    } finally {
      envio.current = false;
      if (montado.current) setSalvando(false);
    }
    if (!montado.current) return;
    limparFormulario();
    setAviso('Conferência registrada.');
    onRegistrada();
    recarregar();
  };

  const fechar = () => {
    if (!envio.current) onClose();
  };

  const historico = dados?.historico;
  const estado = apresentarConferencia(historico?.estado);
  const recortado = historico && historico.total_registros > historico.historico.length;

  return createPortal(
    <Modal title="Conferências da CNH" onClose={fechar} maxWidth="680px" bloquearFechamento={salvando} fecharComEscape={!podeRegistrar}>
      {carga === 'carregando' && <p role="status">Carregando conferências…</p>}
      {erros.geral && <Alert tone="danger" className="mb-3">{erros.geral}</Alert>}
      {aviso && <Alert tone={aviso === 'Conferência registrada.' ? 'success' : 'warning'} className="mb-3">{aviso}</Alert>}
      {carga === 'falhou' && (
        <Button type="button" variant="outline" onClick={recarregar} className="mb-3">Tentar novamente</Button>
      )}

      {historico && (
        <div className="grid gap-4">
          <section aria-label="Situação atual" className="flex flex-wrap items-start gap-4">
            <div>
              <p className="m-0 font-display text-sm font-semibold">{historico.motorista.nome}</p>
              <p className="m-0 text-xs text-text-muted">{historico.motorista.tipo_motorista === 'SVO' ? 'SVO' : 'Frota Administrativa'}</p>
            </div>
            <div className="flex flex-col gap-0.5">
              <span className="text-xs text-text-muted">Cadastro</span>
              <IndicadorCnh indicacao={historico.motorista.situacao_cnh} />
            </div>
            <div className="flex flex-col gap-0.5">
              <span className="text-xs text-text-muted">Conferência</span>
              <Badge tone={estado.tom}>{estado.rotulo}</Badge>
              <span className="text-xs text-text-muted">{estado.detalhe}</span>
            </div>
          </section>
          <p className="m-0 text-xs text-text-muted">{AVISO_CONFERENCIA_MANUAL}</p>

          <section aria-labelledby={`${idResultado}-hist`}>
            <h3 id={`${idResultado}-hist`} className="mb-2 font-display text-sm font-semibold">Histórico</h3>
            <p className="m-0 mb-2 text-xs text-text-muted">
              Ordenado pelo registro. A situação atual vem da observação mais recente feita sobre os dados atuais da CNH;
              no mesmo dia, vale o último registro.
            </p>
            {recortado && (
              <p className="m-0 mb-2 text-xs text-text-muted">
                Exibindo os {historico.historico.length} registros mais recentes de {historico.total_registros}. Os anteriores
                continuam preservados.
              </p>
            )}
            {historico.historico.length === 0 ? (
              <p className="m-0 text-sm text-text-muted">Nenhuma conferência registrada.</p>
            ) : (
              <ol className="m-0 grid list-none gap-2 p-0">
                {historico.historico.map((c) => <ItemHistorico key={c.id} conferencia={c} />)}
              </ol>
            )}
          </section>

          {podeRegistrar && (
            <form onSubmit={handleSubmit} noValidate aria-busy={salvando} className="grid gap-3 border-t border-divider pt-3">
              <h3 className="m-0 font-display text-sm font-semibold">Registrar conferência</h3>

              <section aria-label="Dados do cadastro para comparar" className="rounded-md border border-border p-2.5 text-[0.8125rem]">
                {cadastro ? (
                  <>
                    <p className="m-0 mb-1.5 text-xs text-text-muted">
                      Compare com a fonte exatamente estes dados (revisão {historico.motorista.revisao_cnh}
                      {inicioRevisao ? `, alterada em ${dataCivilBr(inicioRevisao)}` : ''}).
                    </p>
                    <dl className="m-0 grid grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-3">
                      <div><dt className="inline text-text-muted">Número: </dt><dd className="inline m-0 font-mono">{cadastro.numero_cnh}</dd></div>
                      <div><dt className="inline text-text-muted">Categoria: </dt><dd className="inline m-0">{cadastro.categoria_cnh}</dd></div>
                      <div><dt className="inline text-text-muted">Validade: </dt><dd className="inline m-0">{dataCivilBr(cadastro.validade_cnh)}</dd></div>
                    </dl>
                  </>
                ) : (
                  <p className="m-0 text-text-muted">
                    Os dados do cadastro da CNH não estão disponíveis para comparação. Só é possível registrar um resultado
                    não positivo (divergente, inconclusiva ou fonte indisponível).
                  </p>
                )}
              </section>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Select
                  label="Fonte consultada *"
                  value={fonte}
                  onChange={(e: ChangeEvent<HTMLSelectElement>) => setFonte(e.target.value as FonteConferenciaCnh)}
                  erro={erros.fonte}
                  descricao={FONTES_CONFERENCIA.find((f) => f.valor === fonte)?.descricao}
                  disabled={bloqueado}
                  required
                >
                  <option value="">Selecione</option>
                  {FONTES_CONFERENCIA.map((f) => <option key={f.valor} value={f.valor}>{f.rotulo}</option>)}
                </Select>
                <Input
                  label="Data da conferência *"
                  type="date"
                  min={dataMinima}
                  max={hojeCivil()}
                  value={data}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => setData(e.target.value)}
                  erro={erros.data_conferencia}
                  descricao={inicioRevisao
                    ? `Dia em que a fonte foi consultada, a partir de ${dataCivilBr(inicioRevisao)} (última alteração da CNH).`
                    : 'Dia em que a fonte foi consultada.'}
                  disabled={bloqueado}
                  required
                />
              </div>

              <fieldset disabled={bloqueado} className="m-0 border-0 p-0" aria-describedby={erros.resultado ? `${idResultado}-erro` : undefined}>
                <legend className="mb-1.5 font-display text-sm font-semibold text-text-secondary">Resultado *</legend>
                <div className={cn('flex flex-wrap gap-2 rounded-md border-[1.5px] bg-surface p-2', erros.resultado ? 'border-danger' : 'border-border')}>
                  {RESULTADOS_CONFERENCIA.map((r) => (
                    <label key={r.valor} className="flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 text-[0.8125rem]">
                      <input
                        type="radio"
                        name={`${idResultado}-resultado`}
                        value={r.valor}
                        checked={resultado === r.valor}
                        disabled={r.valor === 'CONFERE' && !cadastro}
                        onChange={() => setResultado(r.valor)}
                      />
                      {r.rotulo}
                    </label>
                  ))}
                </div>
                {erros.resultado && <p id={`${idResultado}-erro`} className="m-0 mt-1 text-xs font-semibold text-danger-strong">{erros.resultado}</p>}
              </fieldset>

              {resultado === 'CONFERE' && cadastro && (
                <div>
                  <Checkbox checked={comparado} disabled={bloqueado} onChange={(e) => setComparado(e.target.checked)}>
                    Comparei número, categoria e validade mostrados acima com a fonte consultada, e eles coincidem.
                  </Checkbox>
                  {erros.comparado && <p className="m-0 mt-1 text-xs font-semibold text-danger-strong">{erros.comparado}</p>}
                </div>
              )}

              <Textarea
                label={exigeJustificativa ? 'Justificativa *' : 'Justificativa (opcional)'}
                value={justificativa}
                maxLength={TAMANHO_JUSTIFICATIVA}
                onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setJustificativa(e.target.value)}
                erro={erros.justificativa}
                descricao={`${AVISO_DADOS_CONFERENCIA} (${justificativa.length}/${TAMANHO_JUSTIFICATIVA})`}
                disabled={bloqueado}
                rows={2}
              />

              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="ghost" type="button" onClick={fechar} disabled={salvando}>Fechar</Button>
                <Button variant="primary" type="submit" disabled={bloqueado}>
                  {salvando ? 'Registrando...' : 'Registrar conferência'}
                </Button>
              </div>
            </form>
          )}
        </div>
      )}
    </Modal>,
    document.body,
  );
}

function ItemHistorico({ conferencia: c }: { conferencia: ConferenciaCnh }) {
  const tom = c.resultado === 'CONFERE' ? 'success' : c.resultado === 'DIVERGENTE' ? 'danger' : 'warning';
  return (
    <li className="rounded-md border border-border p-2.5 text-[0.8125rem]">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={c.aplicavel ? tom : 'neutral'}>{rotuloResultado(c.resultado)}</Badge>
        {!c.aplicavel && <Badge tone="neutral">Não aplicável: CNH alterada depois</Badge>}
        {c.prevalente && c.aplicavel && <Badge tone="info">Define a situação atual</Badge>}
        <span className="text-text-muted">Manual</span>
      </div>
      <dl className="m-0 mt-1.5 grid grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-2">
        <div><dt className="inline text-text-muted">Conferida em: </dt><dd className="inline m-0">{dataCivilBr(c.data_conferencia)}</dd></div>
        <div><dt className="inline text-text-muted">Registrada em: </dt><dd className="inline m-0">{instanteBr(c.registrado_em)}</dd></div>
        <div><dt className="inline text-text-muted">Fonte: </dt><dd className="inline m-0">{rotuloFonte(c.fonte)}</dd></div>
        <div><dt className="inline text-text-muted">Responsável: </dt><dd className="inline m-0">{c.autor_nome}</dd></div>
        {c.justificativa && (
          <div className="sm:col-span-2"><dt className="inline text-text-muted">Justificativa: </dt><dd className="inline m-0">{c.justificativa}</dd></div>
        )}
      </dl>
    </li>
  );
}
