import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { FileText, Plus, RefreshCw } from 'lucide-react';
import { Alert, Badge, Button, Input, type BadgeTone } from '../../components/ui';
import { useAuthOpcional } from '../../contexts/AuthContext';
import { documentosApi, type DocumentoVeiculo } from '../../services/api/documentosApi';
import { mensagemDeErro } from '../../services/api/http';
import { autorizacaoTemCapacidade, perfilPode } from '../../utils/permissoes';

// SCRUM-402: documentos do veículo (cadastro, consulta e renovação do vencimento).
// Sem exclusão: a renovação troca o vencimento e o servidor guarda o anterior na auditoria.

const TIPOS_SUGERIDOS = ['CRLV', 'Seguro obrigatório', 'Seguro do veículo', 'Licenciamento', 'Inspeção veicular'];

const SITUACAO: Record<DocumentoVeiculo['status_vencimento'], { rotulo: string; tom: BadgeTone }> = {
  VENCIDO: { rotulo: 'Vencido', tom: 'danger' },
  PROXIMO_VENCIMENTO: { rotulo: 'Vence em breve', tom: 'warning' },
  VALIDO: { rotulo: 'Em dia', tom: 'success' },
};

const dataBr = (iso: string) => iso.split('-').reverse().join('/');

function prazo(dias: number): string {
  if (dias === 0) return 'vence hoje';
  if (dias < 0) return `vencido há ${-dias} dia(s)`;
  return `vence em ${dias} dia(s)`;
}

interface Props {
  veiculoId: number;
  /** Avisa a tela para recarregar alertas de vencimento depois de gravar. */
  onAlterado?: () => void;
}

export function SecaoDocumentosVeiculo({ veiculoId, onAlterado }: Props) {
  const auth = useAuthOpcional();
  const autorizacao = auth?.autorizacao;
  const podeCriarDoc = autorizacao
    ? autorizacaoTemCapacidade(autorizacao, 'documentos.criar_veiculo')
    : auth?.usuario
      ? perfilPode(auth.usuario.perfil, 'documentos.gerenciar')
      : true;
  const podeRenovarDoc = autorizacao
    ? autorizacaoTemCapacidade(autorizacao, 'documentos.renovar_veiculo')
    : auth?.usuario
      ? perfilPode(auth.usuario.perfil, 'documentos.gerenciar')
      : true;
  const [documentos, setDocumentos] = useState<DocumentoVeiculo[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [mensagem, setMensagem] = useState<string | null>(null);

  const [novoAberto, setNovoAberto] = useState(false);
  const [tipo, setTipo] = useState('');
  const [vencimento, setVencimento] = useState('');
  const [renovandoId, setRenovandoId] = useState<number | null>(null);
  const [novoVencimento, setNovoVencimento] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erroForm, setErroForm] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErroCarga(null);
    try {
      setDocumentos(await documentosApi.listarDoVeiculo(veiculoId));
    } catch (e) {
      setErroCarga(mensagemDeErro(e));
    } finally {
      setCarregando(false);
    }
  }, [veiculoId]);

  useEffect(() => {
    setNovoAberto(false);
    setRenovandoId(null);
    setMensagem(null);
    void carregar();
  }, [carregar]);

  const aposGravar = async (texto: string) => {
    setMensagem(texto);
    setErroForm(null);
    await carregar();
    onAlterado?.();
  };

  const cadastrar = async (e: FormEvent) => {
    e.preventDefault();
    if (salvando) return;
    setSalvando(true);
    setErroForm(null);
    try {
      const criado = await documentosApi.cadastrar(veiculoId, { tipo, data_vencimento: vencimento });
      setNovoAberto(false);
      setTipo('');
      setVencimento('');
      await aposGravar(`Documento "${criado.tipo}" cadastrado com vencimento em ${dataBr(criado.data_vencimento)}.`);
    } catch (err) {
      setErroForm(mensagemDeErro(err));
    } finally {
      setSalvando(false);
    }
  };

  const renovar = async (e: FormEvent, doc: DocumentoVeiculo) => {
    e.preventDefault();
    if (salvando) return;
    setSalvando(true);
    setErroForm(null);
    try {
      const renovado = await documentosApi.renovar(veiculoId, doc.id, novoVencimento);
      setRenovandoId(null);
      await aposGravar(`"${renovado.tipo}" renovado: novo vencimento em ${dataBr(renovado.data_vencimento)}.`);
    } catch (err) {
      setErroForm(mensagemDeErro(err));
    } finally {
      setSalvando(false);
    }
  };

  return (
    <section aria-labelledby={`documentos-veiculo-${veiculoId}`}>
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h3
          id={`documentos-veiculo-${veiculoId}`}
          className="m-0 flex items-center gap-1.5 text-[0.6875rem] font-bold tracking-wider text-text-subtle uppercase"
        >
          <FileText size={13} aria-hidden="true" /> Documentos
        </h3>
        {podeCriarDoc && !novoAberto && !erroCarga && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setNovoAberto(true);
              setRenovandoId(null);
              setErroForm(null);
              setMensagem(null);
            }}
          >
            <Plus size={13} className="mr-1" aria-hidden="true" /> Novo documento
          </Button>
        )}
      </div>

      {mensagem && <Alert tone="success">{mensagem}</Alert>}

      {podeCriarDoc && novoAberto && (
        <form onSubmit={cadastrar} className="mb-3 rounded-lg border border-border bg-surface-alt p-3" aria-label="Novo documento">
          <Input
            label="Tipo do documento"
            value={tipo}
            onChange={(e) => setTipo(e.target.value)}
            list={`tipos-documento-${veiculoId}`}
            maxLength={100}
            required
            placeholder="Ex.: CRLV"
          />
          <datalist id={`tipos-documento-${veiculoId}`}>
            {TIPOS_SUGERIDOS.map((t) => <option key={t} value={t} />)}
          </datalist>
          <Input
            label="Vencimento"
            type="date"
            value={vencimento}
            onChange={(e) => setVencimento(e.target.value)}
            min="2000-01-01"
            max="2100-12-31"
            required
          />
          {erroForm && <Alert tone="danger">{erroForm}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => { setNovoAberto(false); setErroForm(null); }}>
              Cancelar
            </Button>
            <Button type="submit" size="sm" disabled={salvando}>
              {salvando ? 'Salvando…' : 'Cadastrar'}
            </Button>
          </div>
        </form>
      )}

      {carregando ? (
        <p className="m-0 text-xs text-text-muted" role="status">Carregando documentos…</p>
      ) : erroCarga ? (
        <Alert tone="danger">
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span>Não foi possível carregar os documentos: {erroCarga}</span>
            <Button variant="outline" size="sm" onClick={() => void carregar()}>
              Tentar novamente
            </Button>
          </span>
        </Alert>
      ) : documentos.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-text-muted">
          Nenhum documento cadastrado para este veículo.
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {documentos.map((doc) => {
            const situacao = SITUACAO[doc.status_vencimento];
            return (
              <li key={doc.id} className="rounded-lg border border-border bg-surface-alt p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate text-xs font-bold text-text" title={doc.tipo}>{doc.tipo}</div>
                    <div className="text-[0.6875rem] text-text-muted">
                      Vencimento {dataBr(doc.data_vencimento)} · {prazo(doc.dias_para_vencimento)}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <Badge tone={situacao.tom}>{situacao.rotulo}</Badge>
                    {podeRenovarDoc && renovandoId !== doc.id && (
                      <button
                        type="button"
                        className="cursor-pointer text-xs font-semibold text-primary hover:underline"
                        aria-label={`Renovar ${doc.tipo}`}
                        onClick={() => {
                          setRenovandoId(doc.id);
                          setNovoVencimento('');
                          setNovoAberto(false);
                          setErroForm(null);
                          setMensagem(null);
                        }}
                      >
                        <RefreshCw size={11} className="mr-1 inline" aria-hidden="true" />Renovar
                      </button>
                    )}
                  </div>
                </div>
                {podeRenovarDoc && renovandoId === doc.id && (
                  <form onSubmit={(e) => void renovar(e, doc)} className="mt-2.5" aria-label={`Renovar ${doc.tipo}`}>
                    <Input
                      label="Novo vencimento"
                      type="date"
                      value={novoVencimento}
                      onChange={(e) => setNovoVencimento(e.target.value)}
                      min="2000-01-01"
                      max="2100-12-31"
                      required
                    />
                    {erroForm && <Alert tone="danger">{erroForm}</Alert>}
                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={() => { setRenovandoId(null); setErroForm(null); }}>
                        Cancelar
                      </Button>
                      <Button type="submit" size="sm" disabled={salvando}>
                        {salvando ? 'Salvando…' : 'Salvar renovação'}
                      </Button>
                    </div>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
