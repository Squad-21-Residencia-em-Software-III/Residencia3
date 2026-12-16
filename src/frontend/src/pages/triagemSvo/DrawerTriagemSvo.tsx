import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, CheckCircle2, Copy, KeyRound } from 'lucide-react';
import { Alert, Badge, Button, ConfirmDialog, Drawer, IdBadge, Textarea } from '../../components/ui';
import { recursoAtivo } from '../../config/recursosBackend';
import { SeletorLocalMapa, type PendenciaSeletorLocal } from '../../components/mapas/SeletorLocalMapa';
import type { CoordenadaMapa } from '../../types/mapa';
import { useAuth } from '../../contexts/AuthContext';
import {
  solicitacoesSvoApi,
  type CanalVerificacaoRecuperacaoSvo,
  type ComponentesLocalTriagem,
  type DetalhesExternosTriagem,
  type DocumentoSolicitanteMascarado,
  type DocumentoSolicitanteRevelado,
  type EmissaoRecuperacaoAcessoResposta,
  type FinalidadeRevelacaoTriagem,
  type RespostaRevelacaoDocumentos,
  type RespostaRevelacaoInformacoesMedicas,
} from '../../services/api/solicitacoesSvoApi';
import { ApiError, mensagemDeErro } from '../../services/api/http';
import type { SolicitacaoSvoDetalhada } from '../../types/solicitacaoSvo';
import {
  canalDaSolicitacaoSvo,
  LABELS_STATUS_ORDEM_SVO,
  LABELS_STATUS_SOLICITACAO_SVO,
} from '../../types/solicitacaoSvo';
import { erroDaJustificativa, MAX_JUSTIFICATIVA_RECUSA_SVO } from '../../utils/justificativaRecusa';
import { usePermissao } from '../../utils/permissoes';
import { formatarDataHora, toneStatusOrdem, toneStatusSolicitacao } from './formatacao';
import { SecaoChamadoExternoSvo } from './SecaoChamadoExternoSvo';
import { SeloCanalSvo } from './SeloCanalSvo';

interface DrawerTriagemSvoProps {
  /** Solicitação a analisar; `null` fecha o painel. */
  solicitacaoId: number | null;
  onClose: () => void;
  /** Avisado depois que a API confirma ou recusa, para a lista ser atualizada. */
  onAtualizada: () => void;
  /** Avisado após exclusão lógica bem-sucedida para exibir retorno na tela. */
  onExcluida?: (id: number) => void;
}

function Campo({ rotulo, children, className }: { rotulo: string; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <dt className="text-xs font-semibold tracking-wide text-text-muted uppercase">{rotulo}</dt>
      <dd className="mt-1 text-sm break-words whitespace-pre-line text-text">{children}</dd>
    </div>
  );
}

const usuario = (id?: number | null) => (id ? `Usuário #${id}` : 'Não informado');

function rotuloTipoSolicitante(tipo: string): string {
  if (tipo === 'PESSOA_FISICA') return 'Pessoa Física';
  if (tipo === 'INSTITUICAO') return 'Instituição';
  return tipo;
}

function rotuloDocumentoSolicitante(
  doc: Pick<DocumentoSolicitanteMascarado | DocumentoSolicitanteRevelado, 'tipo' | 'titular'> | null | undefined,
): string {
  if (!doc) return 'Documento do solicitante';
  if (doc.tipo === 'CNPJ') return 'CNPJ da instituição';
  return doc.titular === 'REPRESENTANTE_INSTITUICAO' ? 'CPF do representante' : 'CPF do solicitante';
}

function formatarCoordenadas(lat: number | null, lng: number | null): string | null {
  if (lat == null || lng == null) return null;
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

/** Análise, confirmação e recusa justificada de uma solicitação SVO (BL27 / RF20, RF21). */
export function DrawerTriagemSvo({ solicitacaoId, onClose, onAtualizada, onExcluida }: DrawerTriagemSvoProps) {
  const { pode } = usePermissao();
  const { usuario: usuarioAtual, versaoSessao } = useAuth();
  const podeConsultar = pode('triagemSvo.acessar');
  const podeAnalisar = pode('triagemSvo.analisar');
  const podeExcluirPermissao = pode('triagemSvo.excluir');
  // Recusa SVO depende do endpoint da SCRUM-178
  const podeRecusar = podeAnalisar && recursoAtivo('recusaSvo');
  const podeAgendarColeta = pode('viagens.alocarSvo');
  const [detalhe, setDetalhe] = useState<SolicitacaoSvoDetalhada | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [dialogoAberto, setDialogoAberto] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erroConfirmacao, setErroConfirmacao] = useState<string | null>(null);
  const [confirmadaAgora, setConfirmadaAgora] = useState(false);
  const [modoRecusa, setModoRecusa] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [motivoPublico, setMotivoPublico] = useState('');
  const [erroMotivoPublico, setErroMotivoPublico] = useState<string | null>(null);
  const [confirmarRecusa, setConfirmarRecusa] = useState(false);
  const [erroMotivo, setErroMotivo] = useState<string | null>(null);
  const [erroRecusa, setErroRecusa] = useState<string | null>(null);
  const [recusadaAgora, setRecusadaAgora] = useState(false);
  const [modoExclusao, setModoExclusao] = useState(false);
  const [motivoExclusao, setMotivoExclusao] = useState('');
  const [erroMotivoExclusao, setErroMotivoExclusao] = useState<string | null>(null);
  const [confirmarExclusao, setConfirmarExclusao] = useState(false);
  const [erroExclusao, setErroExclusao] = useState<string | null>(null);
  const [iniciandoAnalise, setIniciandoAnalise] = useState(false);
  const [erroAnalise, setErroAnalise] = useState<string | null>(null);
  const [acessoNegado, setAcessoNegado] = useState(false);
  const [decisaoCancelamento, setDecisaoCancelamento] = useState<'ACEITO' | 'NEGADO' | null>(null);
  const [justificativaCancelamento, setJustificativaCancelamento] = useState('');
  const [mensagemCancelamento, setMensagemCancelamento] = useState('');
  const [erroCancelamento, setErroCancelamento] = useState<string | null>(null);
  const [dadosExternos, setDadosExternos] = useState<DetalhesExternosTriagem | null>(null);
  const [documentosRevelados, setDocumentosRevelados] = useState<RespostaRevelacaoDocumentos | null>(null);
  const [informacoesMedicasReveladas, setInformacoesMedicasReveladas] = useState<{
    carregado: true;
    texto: string | null;
  } | null>(null);
  const [revelacaoPendente, setRevelacaoPendente] = useState<{
    escopo: 'DOCUMENTOS' | 'INFORMACOES_MEDICAS';
    finalidade: FinalidadeRevelacaoTriagem;
  } | null>(null);
  const [erroExterno, setErroExterno] = useState<string | null>(null);
  const [edicao, setEdicao] = useState<(ComponentesLocalTriagem & { versao: number }) | null>(null);
  const [local, setLocal] = useState('');
  const [coordenadas, setCoordenadas] = useState<CoordenadaMapa | null>(null);
  const [pendenciaMapa, setPendenciaMapa] = useState<PendenciaSeletorLocal>({ processando: false, coordenadasPendentes: false });
  const [confirmacaoExterna, setConfirmacaoExterna] = useState<'LOCAL' | 'AUTENTICIDADE' | null>(null);
  const [modoRecuperacao, setModoRecuperacao] = useState(false);
  const [canalRecuperacao, setCanalRecuperacao] = useState<CanalVerificacaoRecuperacaoSvo>('TELEFONE_CADASTRADO');
  const [identidadeVerificada, setIdentidadeVerificada] = useState(false);
  const [motivoRecuperacao, setMotivoRecuperacao] = useState('');
  const [erroRecuperacao, setErroRecuperacao] = useState<string | null>(null);
  const [confirmarRecuperacao, setConfirmarRecuperacao] = useState(false);
  const [codigoRecuperacaoEmitido, setCodigoRecuperacaoEmitido] = useState<EmissaoRecuperacaoAcessoResposta | null>(null);
  const [codigoCopiado, setCodigoCopiado] = useState(false);


  // Só a resposta da solicitação aberta por último é aplicada
  const ultimaConsulta = useRef(0);
  const ultimaAcao = useRef(0);
  const acaoAtiva = useRef(false);

  const limparDadosExternos = useCallback(() => {
    ++ultimaAcao.current;
    acaoAtiva.current = false;
    setEnviando(false);
    setIniciandoAnalise(false);
    setDadosExternos(null);
    setDocumentosRevelados(null);
    setInformacoesMedicasReveladas(null);
    setRevelacaoPendente(null);
    setEdicao(null);
    setLocal('');
    setCoordenadas(null);
    setPendenciaMapa({ processando: false, coordenadasPendentes: false });
    setConfirmacaoExterna(null);
    setDialogoAberto(false);
    setConfirmarRecusa(false);
    setConfirmarExclusao(false);
    setErroExterno(null);
    setModoRecuperacao(false);
    setCanalRecuperacao('TELEFONE_CADASTRADO');
    setIdentidadeVerificada(false);
    setMotivoRecuperacao('');
    setErroRecuperacao(null);
    setConfirmarRecuperacao(false);
    setCodigoRecuperacaoEmitido(null);
    setCodigoCopiado(false);
  }, []);

  const invalidarAcesso = useCallback((error: unknown) => {
    if (!(error instanceof ApiError) || ![401, 403].includes(error.status)) return false;
    ++ultimaConsulta.current;
    limparDadosExternos();
    setDetalhe(null);

    setMotivo('');
    setMotivoPublico('');
    setJustificativaCancelamento('');
    setMensagemCancelamento('');
    setModoRecusa(false);
    setModoExclusao(false);
    setConfirmarExclusao(false);
    setMotivoExclusao('');
    setErroMotivoExclusao(null);
    setErroExclusao(null);
    setDecisaoCancelamento(null);
    setCarregando(false);
    setAcessoNegado(true);
    setErroCarga(mensagemDeErro(error));
    return true;
  }, [limparDadosExternos]);

  const carregar = useCallback(async (id: number) => {
    const consulta = ++ultimaConsulta.current;
    setCarregando(true);
    setErroCarga(null);
    try {
      const resposta = await solicitacoesSvoApi.buscarPorId(id);
      if (consulta !== ultimaConsulta.current) return false;
      setDetalhe(resposta);
      return true;
    } catch (error) {
      if (consulta !== ultimaConsulta.current || invalidarAcesso(error)) return false;
      if (error instanceof ApiError && error.status === 404) limparDadosExternos();
      setDetalhe(null);
      setErroCarga(mensagemDeErro(error));
      return false;
    } finally {
      if (consulta === ultimaConsulta.current) setCarregando(false);
    }
  }, [invalidarAcesso, limparDadosExternos]);

  useLayoutEffect(() => {
    limparDadosExternos();
    setErroAnalise(null);
    setAcessoNegado(false);
    setDecisaoCancelamento(null);
    setJustificativaCancelamento('');
    setMensagemCancelamento('');
    setErroCancelamento(null);
    setDetalhe(null);
    setErroCarga(null);
    setErroConfirmacao(null);
    setConfirmadaAgora(false);
    setModoRecusa(false);
    setMotivo('');
    setMotivoPublico('');
    setErroMotivoPublico(null);
    setErroMotivo(null);
    setErroRecusa(null);
    setRecusadaAgora(false);
    setModoExclusao(false);
    setConfirmarExclusao(false);
    setMotivoExclusao('');
    setErroMotivoExclusao(null);
    setErroExclusao(null);
    if (solicitacaoId !== null && podeConsultar) void carregar(solicitacaoId);
    return () => {
      ++ultimaConsulta.current;
      ++ultimaAcao.current;
    };
  }, [solicitacaoId, carregar, limparDadosExternos, podeConsultar, usuarioAtual?.id, usuarioAtual?.perfil, versaoSessao]);

  async function confirmar() {
    if (!detalhe || detalhe.id !== solicitacaoId || !podeConfirmar || acaoAtiva.current) return;

    const id = detalhe.id;
    acaoAtiva.current = true;
    const confirmacao = ++ultimaAcao.current;
    setEnviando(true);
    setErroConfirmacao(null);

    try {
      const { solicitacao, ordem } = await solicitacoesSvoApi.confirmar(id);
      if (confirmacao !== ultimaAcao.current) return;

      // A ordem exibida é sempre a devolvida pela API
      setDetalhe({ ...detalhe, ...solicitacao, ordem });
      setConfirmadaAgora(true);
      setErroAnalise(null);
      onAtualizada();
    } catch (error) {
      if (confirmacao !== ultimaAcao.current) return;

      if (invalidarAcesso(error)) return;
      const snapshotInvalidado = invalidarSnapshotExterno(error, id);
      setErroConfirmacao(mensagemDeErro(error));
      if (error instanceof ApiError && error.status === 409 && !snapshotInvalidado) {
        void carregar(id);
      }
    } finally {
      if (confirmacao === ultimaAcao.current) {
        acaoAtiva.current = false;
        setEnviando(false);
        setDialogoAberto(false);
      }
    }
  }

  // Marco verificável de início da análise de chamado externo (SCRUM-266); repetir é seguro
  async function iniciarAnalise() {
    if (!detalhe || detalhe.id !== solicitacaoId || !podeConfirmar || !chamadoExterno ||
        detalhe.analise_iniciada_em || acaoAtiva.current || modoRecusa || dialogoAberto) return;
    acaoAtiva.current = true;

    const id = detalhe.id;
    const acao = ++ultimaAcao.current;
    setIniciandoAnalise(true);
    setErroAnalise(null);

    try {
      const resposta = await solicitacoesSvoApi.iniciarAnalise(id);
      if (acao !== ultimaAcao.current) return;
      if (!resposta.analise_iniciada_em) {
        setErroAnalise('O servidor não registrou o início da análise desta solicitação.');
        void carregar(id);
        return;
      }
      setDetalhe({ ...detalhe, analise_iniciada_em: resposta.analise_iniciada_em });
    } catch (error) {
      if (acao !== ultimaAcao.current) return;
      if (invalidarAcesso(error)) return;
      const snapshotInvalidado = invalidarSnapshotExterno(error, id);
      setErroAnalise(mensagemDeErro(error));
      if (error instanceof ApiError && error.status === 409 && !snapshotInvalidado) void carregar(id);
    } finally {
      if (acao === ultimaAcao.current) {
        acaoAtiva.current = false;
        setIniciandoAnalise(false);
      }
    }
  }

  function prepararRecusa() {
    const erro = erroDaJustificativa(motivo, MAX_JUSTIFICATIVA_RECUSA_SVO);
    if (erro) {
      setErroMotivo(erro);
      document.getElementById('motivo-recusa-svo')?.focus();
      return;
    }
    if (chamadoExterno) {
      const publico = motivoPublico.trim();
      const comparar = (valor: string) => valor.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
      const erroPublico = publico.length < 5 || publico.length > 500
        ? 'Informe uma justificativa pública entre 5 e 500 caracteres.'
        : /[\u0000-\u001f\u007f]/.test(publico)
          ? 'A justificativa pública contém caracteres inválidos.'
          : comparar(publico) === comparar(motivo)
            ? 'A justificativa pública deve ser diferente da interna.' : null;
      if (erroPublico) {
        setErroMotivoPublico(erroPublico);
        document.getElementById('motivo-recusa-publico-svo')?.focus();
        return;
      }
    }
    setConfirmarRecusa(true);
  }

  function prepararEmissaoRecuperacao() {
    if (!identidadeVerificada) {
      setErroRecuperacao('Confirme que a identidade do titular foi verificada pelos canais institucionais.');
      return;
    }
    const limpo = motivoRecuperacao.trim();
    if (limpo.length < 5 || limpo.length > 200) {
      setErroRecuperacao('Informe um motivo entre 5 e 200 caracteres.');
      document.getElementById('motivo-recuperacao-svo')?.focus();
      return;
    }
    if (/[\u0000-\u001f\u007f]/.test(limpo)) {
      setErroRecuperacao('O motivo contém caracteres inválidos.');
      document.getElementById('motivo-recuperacao-svo')?.focus();
      return;
    }
    setErroRecuperacao(null);
    setConfirmarRecuperacao(true);
  }

  async function emitirCodigoRecuperacao() {
    if (
      !detalhe ||
      detalhe.id !== solicitacaoId ||
      !podeAnalisar ||
      !chamadoExterno ||
      detalhe.credencial_externa_revogada ||
      acaoAtiva.current
    ) {
      return;
    }
    const limpo = motivoRecuperacao.trim();
    if (!identidadeVerificada || limpo.length < 5 || limpo.length > 200 || /[\u0000-\u001f\u007f]/.test(limpo)) {
      setConfirmarRecuperacao(false);
      return;
    }

    const id = detalhe.id;
    acaoAtiva.current = true;
    const acao = ++ultimaAcao.current;
    setEnviando(true);
    setErroRecuperacao(null);
    setCodigoRecuperacaoEmitido(null);

    try {
      const resposta = await solicitacoesSvoApi.emitirRecuperacaoAcesso(id, {
        canal_verificacao: canalRecuperacao,
        identidade_verificada: true,
        motivo: limpo,
      });
      if (acao !== ultimaAcao.current) return;
      if (resposta.solicitacao_id !== id || !resposta.codigo_recuperacao || !resposta.protocolo) {
        throw new Error('Resposta inesperada ao emitir o código de recuperação.');
      }
      setCodigoRecuperacaoEmitido(resposta);
      setModoRecuperacao(false);
      setIdentidadeVerificada(false);
      setMotivoRecuperacao('');
      setCodigoCopiado(false);
    } catch (error) {
      if (acao !== ultimaAcao.current) return;
      if (invalidarAcesso(error)) return;
      const snapshotInvalidado = invalidarSnapshotExterno(error, id);
      if (error instanceof ApiError && error.status === 409) {
        setModoRecuperacao(false);
        if (!snapshotInvalidado) void carregar(id);
      }
      setErroRecuperacao(mensagemDeErro(error));
    } finally {
      if (acao === ultimaAcao.current) {
        acaoAtiva.current = false;
        setEnviando(false);
        setConfirmarRecuperacao(false);
      }
    }
  }

  async function copiarCodigoRecuperacao() {
    if (!codigoRecuperacaoEmitido) return;
    try {
      await navigator.clipboard?.writeText(codigoRecuperacaoEmitido.codigo_recuperacao);
      setCodigoCopiado(true);
      setTimeout(() => setCodigoCopiado(false), 2000);
    } catch {
      // Clipboard opcional
    }
  }

  async function recusar() {
    if (!detalhe || detalhe.id !== solicitacaoId || !podeConfirmar || acaoAtiva.current) return;
    const erroJustificativa = erroDaJustificativa(motivo, MAX_JUSTIFICATIVA_RECUSA_SVO);
    if (erroJustificativa) {
      setErroMotivo(erroJustificativa);
      return;
    }

    const id = detalhe.id;
    acaoAtiva.current = true;
    const acao = ++ultimaAcao.current;
    setEnviando(true);
    setErroMotivo(null);
    setErroRecusa(null);

    try {
      if (chamadoExterno) await solicitacoesSvoApi.recusar(id, motivo.trim(), motivoPublico.trim());
      else await solicitacoesSvoApi.recusar(id, motivo.trim());
      if (acao !== ultimaAcao.current) return;
      // Status e motivo exibidos são os gravados pelo servidor
      setModoRecusa(false);
      setMotivo('');
      setMotivoPublico('');
      setRecusadaAgora(true);
      setErroAnalise(null);
      onAtualizada();
      void carregar(id);
    } catch (error) {
      if (acao !== ultimaAcao.current) return;
      if (invalidarAcesso(error)) return;
      const snapshotInvalidado = invalidarSnapshotExterno(error, id);
      setErroRecusa(mensagemDeErro(error));
      if (error instanceof ApiError && error.status === 409 && !snapshotInvalidado) void carregar(id);
    } finally {
      if (acao === ultimaAcao.current) {
        acaoAtiva.current = false;
        setEnviando(false);
        setConfirmarRecusa(false);
      }
    }
  }

  function iniciarEdicao(snapshot: NonNullable<typeof dadosExternos>) {
    const { versao_dados, local_ocorrencia, local_lat, local_lng,
      numero_imovel, sem_numero_imovel, complemento_ocorrencia, ponto_referencia } = snapshot;
    setLocal(local_ocorrencia);
    setCoordenadas(local_lat != null && local_lng != null ? { latitude: local_lat, longitude: local_lng } : null);
    setEdicao({ versao: versao_dados, numero_imovel, sem_numero_imovel, complemento_ocorrencia, ponto_referencia });
    setErroExterno(null);
  }

  async function recarregarDadosMascarados(id: number) {
    const consulta = ++ultimaAcao.current;
    acaoAtiva.current = true;
    setEnviando(true);
    try {
      const atualizado = await solicitacoesSvoApi.detalhesExternos(id);
      if (consulta === ultimaAcao.current) {
        setDadosExternos(atualizado);
        setErroExterno('Dados atualizados. Confira a versão atual antes de decidir novamente.');
      }
    } catch (error) {
      if (consulta !== ultimaAcao.current || invalidarAcesso(error)) return;
      if (error instanceof ApiError && error.status === 404) limparDadosExternos();
      setErroExterno(mensagemDeErro(error));
    } finally {
      if (consulta === ultimaAcao.current) {
        acaoAtiva.current = false;
        setEnviando(false);
      }
    }
  }

  async function recarregarEstadoEProjecaoMascarada(id: number) {
    const acao = ++ultimaAcao.current;
    acaoAtiva.current = true;
    setEnviando(true);
    try {
      if (await carregar(id) && acao === ultimaAcao.current) {
        await recarregarDadosMascarados(id);
      }
    } finally {
      if (acao === ultimaAcao.current) {
        acaoAtiva.current = false;
        setEnviando(false);
      }
    }
  }

  function invalidarSnapshotExterno(error: unknown, id: number, conflitoOperacional = false): boolean {
    if (!(error instanceof ApiError)) return false;
    const indisponivel = error.status === 404;
    const desatualizado = error.status === 409 &&
      (error.codigo === 'VERSAO_DESATUALIZADA' || conflitoOperacional);
    if (!indisponivel && !desatualizado) return false;

    limparDadosExternos();
    if (desatualizado) {
      void recarregarEstadoEProjecaoMascarada(id);
    } else {
      setErroExterno(mensagemDeErro(error));
    }
    return true;
  }

  async function executarExterno(tipo: 'DETALHES' | 'LOCAL' | 'AUTENTICIDADE') {
    if (!detalhe || detalhe.id !== solicitacaoId || !podeAnalisar || !chamadoExterno || acaoAtiva.current) return;
    if (tipo !== 'DETALHES' && (!podeConfirmar || !dadosExternos)) return;
    if (tipo === 'LOCAL' && (!edicao || !local.trim() || pendenciaMapa.processando || pendenciaMapa.coordenadasPendentes)) {
      setErroExterno('Informe o endereço e conclua a seleção das coordenadas antes de continuar.');
      setConfirmacaoExterna(null);
      return;
    }
    const id = detalhe.id;
    const acao = ++ultimaAcao.current;
    acaoAtiva.current = true;
    setEnviando(true);
    setErroExterno(null);
    try {
      if (tipo === 'DETALHES') {
        const resposta = await solicitacoesSvoApi.detalhesExternos(id);
        if (acao === ultimaAcao.current) {
          setDadosExternos(resposta);
          setDocumentosRevelados(null);
          setInformacoesMedicasReveladas(null);
        }
      } else if (tipo === 'LOCAL' && edicao) {
        const resposta = await solicitacoesSvoApi.corrigirLocal(id, { ...edicao, local_ocorrencia: local.trim(), coordenadas, numero_imovel: edicao.sem_numero_imovel ? null : edicao.numero_imovel?.trim() || null, complemento_ocorrencia: edicao.complemento_ocorrencia?.trim() || null, ponto_referencia: edicao.ponto_referencia?.trim() || null });
        if (acao !== ultimaAcao.current) return;
        if (resposta.solicitacao_id !== id || resposta.versao_dados !== edicao.versao + 1) throw new Error('Resposta inesperada. Consulte a solicitação novamente.');
        setDadosExternos(null);
        setDocumentosRevelados(null);
        setInformacoesMedicasReveladas(null);
        setEdicao(null);
        onAtualizada();
        void carregar(id);
      } else if (tipo === 'AUTENTICIDADE' && dadosExternos) {
        const resposta = await solicitacoesSvoApi.registrarVerificacao(id, dadosExternos.versao_dados);
        if (acao !== ultimaAcao.current) return;
        if (resposta.solicitacao_id !== id || resposta.registrada !== true || resposta.versao !== dadosExternos.versao_dados) throw new Error('O servidor não confirmou o registro da verificação.');
        setDadosExternos({ ...dadosExternos, versao_conferida: resposta.versao });
      }
    } catch (error) {
      if (acao !== ultimaAcao.current || invalidarAcesso(error)) return;
      const snapshotInvalidado = invalidarSnapshotExterno(error, id, tipo !== 'DETALHES');
      if (!snapshotInvalidado) setErroExterno(mensagemDeErro(error));
      if (error instanceof ApiError && error.status === 409 && !snapshotInvalidado) void carregar(id);
    } finally {
      if (acao === ultimaAcao.current) {
        acaoAtiva.current = false;
        setEnviando(false);
        setConfirmacaoExterna(null);
      }
    }
  }

  async function confirmarRevelacaoProtegida() {
    if (!detalhe || detalhe.id !== solicitacaoId || !podeAnalisar || !chamadoExterno || !revelacaoPendente || acaoAtiva.current) {
      return;
    }
    const id = detalhe.id;
    const { escopo, finalidade } = revelacaoPendente;
    const acao = ++ultimaAcao.current;
    acaoAtiva.current = true;
    setEnviando(true);
    setErroExterno(null);
    try {
      if (escopo === 'DOCUMENTOS') {
        const resposta = await solicitacoesSvoApi.revelarDadosExternos<RespostaRevelacaoDocumentos>(id, {
          escopo: 'DOCUMENTOS',
          finalidade,
        });
        if (acao !== ultimaAcao.current) return;
        if (resposta.solicitacao_id !== id || resposta.escopo !== 'DOCUMENTOS') {
          throw new Error('Resposta inesperada ao revelar documentos. Consulte novamente.');
        }
        setDocumentosRevelados(resposta);
      } else {
        const resposta = await solicitacoesSvoApi.revelarDadosExternos<RespostaRevelacaoInformacoesMedicas>(id, {
          escopo: 'INFORMACOES_MEDICAS',
          finalidade,
        });
        if (acao !== ultimaAcao.current) return;
        if (resposta.solicitacao_id !== id || resposta.escopo !== 'INFORMACOES_MEDICAS') {
          throw new Error('Resposta inesperada ao consultar informações médicas. Consulte novamente.');
        }
        setInformacoesMedicasReveladas({
          carregado: true,
          texto: resposta.informacoes_medicas ?? null,
        });
      }
    } catch (error) {
      if (acao !== ultimaAcao.current || invalidarAcesso(error)) return;
      invalidarSnapshotExterno(error, id);
      setErroExterno(mensagemDeErro(error));
    } finally {
      if (acao === ultimaAcao.current) {
        acaoAtiva.current = false;
        setEnviando(false);
        setRevelacaoPendente(null);
      }
    }
  }

  async function decidirPedido() {
    if (!detalhe || detalhe.id !== solicitacaoId || !podeAnalisar || !decisaoCancelamento || acaoAtiva.current || detalhe.pedido_cancelamento?.cancelamento_status !== 'PENDENTE') return;
    const interna = justificativaCancelamento.trim();
    const publica = mensagemCancelamento.trim();
    const textoValido = (texto: string) => texto.length >= 5 && texto.length <= 500 && !/[\u0000-\u001f\u007f]/.test(texto);
    if (!textoValido(interna) || (publica && (!textoValido(publica) || publica === interna))) {
      setErroCancelamento('Informe uma justificativa interna válida e, se desejar, uma mensagem pública diferente, ambas com 5 a 500 caracteres e sem caracteres inválidos.');
      setDecisaoCancelamento(null);
      return;
    }
    const id = detalhe.id;
    const acao = ++ultimaAcao.current;
    acaoAtiva.current = true;
    setEnviando(true);
    setErroCancelamento(null);
    try {
      const resposta = await solicitacoesSvoApi.decidirCancelamento(id, { decisao: decisaoCancelamento, justificativa_interna: interna, ...(publica ? { mensagem_publica: publica } : {}) });
      if (acao !== ultimaAcao.current) return;
      if (resposta.solicitacao_id !== id || resposta.cancelamento_status !== decisaoCancelamento) throw new Error('Resposta de decisão inválida. Consulte o estado atual.');
      setDecisaoCancelamento(null);
      setJustificativaCancelamento('');
      setMensagemCancelamento('');
      onAtualizada();
      void carregar(id);
    } catch (error) {
      if (acao !== ultimaAcao.current || invalidarAcesso(error)) return;
      setDecisaoCancelamento(null);
      const snapshotInvalidado = invalidarSnapshotExterno(error, id);
      setErroCancelamento(mensagemDeErro(error));
      if (error instanceof ApiError && error.status === 409 && !snapshotInvalidado) void carregar(id);
    } finally {
      if (acao === ultimaAcao.current) { acaoAtiva.current = false; setEnviando(false); }
    }
  }

  function prepararExclusao() {
    const limpo = motivoExclusao.trim();
    if (limpo.length < 5 || limpo.length > 200) {
      setErroMotivoExclusao('Informe um motivo de exclusão entre 5 e 200 caracteres.');
      document.getElementById('motivo-exclusao-svo')?.focus();
      return;
    }
    if (/[\u0000-\u001f\u007f]/.test(limpo)) {
      setErroMotivoExclusao('O motivo da exclusão contém caracteres inválidos.');
      document.getElementById('motivo-exclusao-svo')?.focus();
      return;
    }
    setErroMotivoExclusao(null);
    setConfirmarExclusao(true);
  }

  async function excluirSolicitacao() {
    if (!detalhe || detalhe.id !== solicitacaoId || !podeExcluirInterna || acaoAtiva.current) return;
    const limpo = motivoExclusao.trim();
    if (limpo.length < 5 || limpo.length > 200 || /[\u0000-\u001f\u007f]/.test(limpo)) {
      setErroMotivoExclusao('Informe um motivo de exclusão válido (5 a 200 caracteres).');
      setConfirmarExclusao(false);
      return;
    }
    const id = detalhe.id;
    acaoAtiva.current = true;
    const acao = ++ultimaAcao.current;
    setEnviando(true);
    setErroExclusao(null);
    try {
      await solicitacoesSvoApi.excluir(id, limpo);
      if (acao !== ultimaAcao.current) return;
      setConfirmarExclusao(false);
      setModoExclusao(false);
      setMotivoExclusao('');
      onAtualizada();
      onExcluida?.(id);
      onClose();
    } catch (error) {
      if (acao !== ultimaAcao.current || invalidarAcesso(error)) return;
      setConfirmarExclusao(false);
      setErroExclusao(mensagemDeErro(error));
      if (error instanceof ApiError && [404, 409].includes(error.status)) {
        onAtualizada();
        void carregar(id);
      }
    } finally {
      if (acao === ultimaAcao.current) {
        acaoAtiva.current = false;
        setEnviando(false);
      }
    }
  }

  const podeConfirmar = detalhe?.status === 'EM_TRIAGEM' && !carregando && podeAnalisar;
  const aguardandoAlocacao = detalhe?.ordem?.status === 'AGUARDANDO_ALOCACAO';
  const chamadoExterno = detalhe ? canalDaSolicitacaoSvo(detalhe) === 'EXTERNA' : false;
  const podeExcluirInterna =
    podeExcluirPermissao &&
    !carregando &&
    detalhe !== null &&
    !chamadoExterno &&
    ['EM_TRIAGEM', 'RECUSADA', 'CANCELADA'].includes(detalhe.status) &&
    !detalhe.ordem &&
    !detalhe.possui_vinculo_operacional;

  useLayoutEffect(() => {
    if (podeExcluirInterna) return;
    setModoExclusao(false);
    setConfirmarExclusao(false);
    setErroMotivoExclusao(null);
  }, [podeExcluirInterna]);
  // Uma única trava para as ações concorrentes do mesmo chamado (confirmar, recusar, excluir, iniciar análise)
  const ocupado = enviando || iniciandoAnalise;

  return (
    <>
      <Drawer
        isOpen={solicitacaoId !== null}
        onClose={ocupado ? () => {} : onClose}
        bloquearFechamento={ocupado}
        fecharComEscape={!modoRecusa && !edicao && !justificativaCancelamento && !mensagemCancelamento}
        title={
          <span className="flex items-center gap-2">
            Solicitação SVO {solicitacaoId !== null && <IdBadge id={`#${solicitacaoId}`} />}
          </span>
        }
        subtitle="Analise os dados da ocorrência antes de confirmar o atendimento."
        footer={
          (podeConfirmar || podeExcluirInterna) && !modoRecusa && !modoExclusao ? (
            <div className="flex flex-wrap justify-end gap-2">
              {podeExcluirInterna && (
                <Button
                  variant="danger-outline"
                  onClick={() => {
                    setModoExclusao(true);
                    setErroExclusao(null);
                    setErroMotivoExclusao(null);
                  }}
                  disabled={ocupado}
                >
                  Excluir
                </Button>
              )}
              {podeConfirmar && podeRecusar && (
                <Button
                  variant="danger-outline"
                  onClick={() => {
                    setModoRecusa(true);
                    setErroRecusa(null);
                  }}
                  disabled={ocupado}
                >
                  Recusar
                </Button>
              )}
              {podeConfirmar && (
                <Button onClick={() => setDialogoAberto(true)} disabled={ocupado}>
                  {enviando ? 'Confirmando...' : 'Confirmar e gerar ordem'}
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        {carregando && !detalhe && (
          <p className="text-sm text-text-muted" aria-busy="true">
            Carregando solicitação...
          </p>
        )}

        {erroCarga && (
          <Alert tone="danger">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span>{erroCarga}</span>
              {solicitacaoId !== null && !acessoNegado && (
                <Button variant="outline" size="sm" onClick={() => void carregar(solicitacaoId)}>
                  Tentar novamente
                </Button>
              )}
            </div>
          </Alert>
        )}

        {detalhe && (
          <div className="grid gap-6">
            {confirmadaAgora && detalhe.ordem && (
              <Alert tone="success" title="Solicitação confirmada">
                Ordem de coleta #{detalhe.ordem.id} gerada pelo servidor, aguardando a alocação de
                veículo e equipe.
              </Alert>
            )}

            {recusadaAgora && detalhe.status === 'RECUSADA' && (
              <Alert tone="success" title="Solicitação recusada">
                A recusa e a justificativa foram registradas pelo servidor. Nenhuma ordem de coleta
                foi gerada.
              </Alert>
            )}

            {erroRecusa && (
              <Alert tone="danger" title="Não foi possível recusar">
                {erroRecusa}
              </Alert>
            )}

            {erroAnalise && detalhe.status === 'EM_TRIAGEM' && (
              <Alert tone="danger" title="Não foi possível iniciar a análise">
                {erroAnalise}
              </Alert>
            )}

            {erroConfirmacao && (
              <Alert tone="danger" title="Não foi possível confirmar">
                {erroConfirmacao}
              </Alert>
            )}

            {erroExclusao && (
              <Alert tone="danger" title="Não foi possível excluir">
                {erroExclusao}
              </Alert>
            )}

            {chamadoExterno && podeAnalisar && (
              <section aria-labelledby="dados-externos-svo" className="rounded-lg border border-divider p-4 space-y-3">
                <h3 id="dados-externos-svo" className="text-sm font-bold">Detalhes externos</h3>
                <p className="text-sm">Os detalhes são consultados sob demanda para triagem; documentos aparecem mascarados por padrão e dados sensíveis exigem acesso auditado.</p>
                {erroExterno && <Alert tone="danger">{erroExterno}</Alert>}
                {!dadosExternos ? <Button size="sm" variant="outline" disabled={ocupado || modoRecusa} onClick={() => void executarExterno('DETALHES')}>Consultar detalhes externos</Button> : (
                  <>
                    <dl className="grid gap-3 sm:grid-cols-2">
                      <Campo rotulo="Tipo de solicitante">{rotuloTipoSolicitante(dadosExternos.tipo_solicitante)}</Campo>
                      {dadosExternos.nome_instituicao && <Campo rotulo="Instituição">{dadosExternos.nome_instituicao}</Campo>}
                      <Campo rotulo={dadosExternos.tipo_solicitante === 'INSTITUICAO' ? 'Responsável pela instituição' : 'Nome do solicitante'}>
                        {dadosExternos.nome_solicitante || 'Não informado'}
                      </Campo>
                      <Campo rotulo={rotuloDocumentoSolicitante(documentosRevelados?.documento_solicitante ?? dadosExternos.documento_solicitante)}>
                        {documentosRevelados
                          ? (documentosRevelados.documento_solicitante?.valor_formatado || 'Não informado')
                          : (dadosExternos.documento_solicitante?.valor_mascarado || 'Não informado')}
                      </Campo>
                      <Campo rotulo="Telefone">{dadosExternos.telefone_solicitante || 'Não informado'}</Campo>
                      <Campo rotulo="E-mail">{dadosExternos.email_solicitante || 'Não informado'}</Campo>
                      <Campo rotulo="Nome do falecido">{dadosExternos.nome_falecido || 'Não informado'}</Campo>
                      <Campo rotulo="Documento do falecido">
                        {documentosRevelados
                          ? (documentosRevelados.documento_falecido || 'Não informado')
                          : (dadosExternos.documento_falecido_mascarado || 'Não informado')}
                      </Campo>
                      <Campo rotulo="Data da ocorrência">{formatarDataHora(dadosExternos.data_hora_ocorrencia)}</Campo>
                      <Campo rotulo="Número">{dadosExternos.sem_numero_imovel ? 'Sem número' : dadosExternos.numero_imovel || 'Não informado'}</Campo>
                      {dadosExternos.complemento_ocorrencia && <Campo rotulo="Complemento">{dadosExternos.complemento_ocorrencia}</Campo>}
                      {dadosExternos.ponto_referencia && <Campo rotulo="Referência">{dadosExternos.ponto_referencia}</Campo>}
                      <Campo rotulo="Localização / coordenadas">
                        {formatarCoordenadas(
                          dadosExternos.local_lat ?? dadosExternos.latitude_ocorrencia,
                          dadosExternos.local_lng ?? dadosExternos.longitude_ocorrencia,
                        ) || 'Sem coordenadas (endereço manual)'}
                      </Campo>
                      {dadosExternos.fora_area_cobertura && (
                        <Campo rotulo="Área de cobertura">Fora da área padrão de Sergipe (requer análise)</Campo>
                      )}
                      <Campo className="sm:col-span-2" rotulo="Descrição da ocorrência">
                        {dadosExternos.descricao_ocorrencia || 'Não informada'}
                      </Campo>
                      <Campo className="sm:col-span-2" rotulo="Informações médicas">
                        {informacoesMedicasReveladas
                          ? (informacoesMedicasReveladas.texto || 'Não informadas')
                          : dadosExternos.possui_informacoes_medicas
                            ? 'Registradas pelo solicitante (acesso restrito e auditado)'
                            : 'Não informadas'}
                      </Campo>
                    </dl>
                    <div className="flex flex-wrap gap-2">
                      {(dadosExternos.documento_solicitante || dadosExternos.possui_documento_falecido) && (
                        documentosRevelados ? (
                          <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => setDocumentosRevelados(null)}>
                            Ocultar documentos completos
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={ocupado || modoRecusa}
                            onClick={() => setRevelacaoPendente({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' })}
                          >
                            Revelar documentos completos
                          </Button>
                        )
                      )}
                      {dadosExternos.possui_informacoes_medicas && (
                        informacoesMedicasReveladas ? (
                          <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => setInformacoesMedicasReveladas(null)}>
                            Ocultar informações médicas
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={ocupado || modoRecusa}
                            onClick={() => setRevelacaoPendente({ escopo: 'INFORMACOES_MEDICAS', finalidade: 'TRIAGEM_CLINICA_SVO' })}
                          >
                            Consultar informações médicas
                          </Button>
                        )
                      )}
                    </div>
                    {podeConfirmar && <>
                      <p className="text-sm">A verificação de autenticidade é uma conferência manual do gestor; não consulta bases externas.</p>
                      <div className="flex flex-wrap gap-2">
                        {dadosExternos.versao_conferida === dadosExternos.versao_dados ? <p role="status">Conferência manual registrada. Versão {dadosExternos.versao_conferida}.</p> : <Button size="sm" variant="outline" disabled={ocupado || modoRecusa} onClick={() => setConfirmacaoExterna('AUTENTICIDADE')}>Registrar conferência manual</Button>}
                        {!edicao && <Button size="sm" variant="outline" disabled={ocupado || modoRecusa} onClick={() => { iniciarEdicao(dadosExternos); }}>Corrigir endereço</Button>}
                      </div>
                      {edicao && <div className="space-y-3">
                        <SeletorLocalMapa chaveRegistro={detalhe.id} label="Local da ocorrência" valor={local} coordenadas={coordenadas} onChange={(valor, ponto) => { setLocal(valor); setCoordenadas(ponto); }} onPendenciaChange={setPendenciaMapa} operacao="SVO" maxLength={255} desabilitado={ocupado} obrigatorio />
                        <fieldset disabled={ocupado} className="space-y-2">
                          <legend className="text-sm">Revise os componentes do endereço</legend>
                          <label className="block text-sm">
                            Número do imóvel
                            <input className="block w-full rounded border p-2" maxLength={30}
                              disabled={edicao.sem_numero_imovel} value={edicao.numero_imovel ?? ''}
                              onChange={e => setEdicao({ ...edicao, numero_imovel: e.target.value })} />
                          </label>
                          <label className="block text-sm">
                            <input type="checkbox" checked={edicao.sem_numero_imovel}
                              onChange={e => setEdicao({ ...edicao, sem_numero_imovel: e.target.checked })} /> Imóvel sem número
                          </label>
                          <label className="block text-sm">
                            Complemento
                            <input className="block w-full rounded border p-2" maxLength={120}
                              value={edicao.complemento_ocorrencia ?? ''}
                              onChange={e => setEdicao({ ...edicao, complemento_ocorrencia: e.target.value })} />
                          </label>
                          <label className="block text-sm">
                            Ponto de referência
                            <input className="block w-full rounded border p-2" maxLength={255}
                              value={edicao.ponto_referencia ?? ''}
                              onChange={e => setEdicao({ ...edicao, ponto_referencia: e.target.value })} />
                          </label>
                        </fieldset>
                        <p className="text-sm">O endereço pode ser informado sem mapa. A alteração é registrada e as coordenadas são opcionais.</p>
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" disabled={ocupado || pendenciaMapa.processando || pendenciaMapa.coordenadasPendentes} onClick={() => setConfirmacaoExterna('LOCAL')}>Salvar endereço</Button>
                          <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => setEdicao(null)}>Cancelar edição</Button>
                        </div>
                      </div>}
                    </>}
                  </>
                )}
              </section>
            )}
            {chamadoExterno && detalhe.possivel_duplicidade && (
              <Alert tone="warning" title="Possível duplicidade">Existe uma possível duplicidade. Confira os dados antes de decidir; este aviso não bloqueia a solicitação.</Alert>
            )}
            {chamadoExterno && detalhe.pedido_cancelamento && (
              <section aria-labelledby="pedido-cancelamento-svo" className="rounded-lg border border-divider p-4">
                <h3 id="pedido-cancelamento-svo" className="text-sm font-bold">Pedido de cancelamento: {detalhe.pedido_cancelamento.cancelamento_status}</h3>
                <p className="mt-2 text-sm">O pedido não cancela o atendimento automaticamente.</p>
                {detalhe.pedido_cancelamento.cancelamento_motivo && <p className="mt-2 text-sm">Motivo: {detalhe.pedido_cancelamento.cancelamento_motivo}</p>}
                {detalhe.pedido_cancelamento.cancelamento_solicitado_em && <p className="text-sm">Solicitado em {formatarDataHora(detalhe.pedido_cancelamento.cancelamento_solicitado_em)}</p>}
                {detalhe.pedido_cancelamento.cancelamento_status === 'PENDENTE' && podeAnalisar && (
                  <div className="mt-3 grid gap-3">
                    <Textarea id="cancelamento-justificativa" label="Justificativa interna *" value={justificativaCancelamento} onChange={e => setJustificativaCancelamento(e.target.value)} maxLength={500} disabled={ocupado} />
                    <Textarea id="cancelamento-publico" label="Mensagem pública (opcional)" descricao="Visível ao solicitante: não inclua dados pessoais, de saúde ou informações restritas." value={mensagemCancelamento} onChange={e => setMensagemCancelamento(e.target.value)} maxLength={500} disabled={ocupado} />
                    {erroCancelamento && <p role="alert" className="text-sm text-danger-strong">{erroCancelamento}</p>}
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="danger-outline" disabled={ocupado || modoRecusa || dialogoAberto} onClick={() => setDecisaoCancelamento('ACEITO')}>Aceitar cancelamento</Button>
                      <Button size="sm" variant="outline" disabled={ocupado || modoRecusa || dialogoAberto} onClick={() => setDecisaoCancelamento('NEGADO')}>Recusar cancelamento</Button>
                    </div>
                  </div>
                )}
                {detalhe.pedido_cancelamento.cancelamento_justificativa_decisao && <p className="mt-2 text-sm">Justificativa interna: {detalhe.pedido_cancelamento.cancelamento_justificativa_decisao}</p>}
                {detalhe.pedido_cancelamento.cancelamento_mensagem_publica && <p className="mt-2 text-sm">Mensagem pública: {detalhe.pedido_cancelamento.cancelamento_mensagem_publica}</p>}
              </section>
            )}
            <dl className="grid gap-4 sm:grid-cols-2">
              <Campo rotulo="Status">
                <Badge tone={toneStatusSolicitacao(detalhe.status)}>
                  {LABELS_STATUS_SOLICITACAO_SVO[detalhe.status] ?? detalhe.status}
                </Badge>
              </Campo>
              <Campo rotulo="Canal">
                <SeloCanalSvo solicitacao={detalhe} />
              </Campo>
              {detalhe.protocolo && <Campo rotulo="Protocolo">{detalhe.protocolo}</Campo>}
              <Campo rotulo="Registrada em">{formatarDataHora(detalhe.criado_em)}</Campo>
              <Campo className="sm:col-span-2" rotulo="Solicitante">{detalhe.dados_solicitante}</Campo>
              <Campo className="sm:col-span-2" rotulo="Local da ocorrência">{dadosExternos?.local_ocorrencia ?? detalhe.local_ocorrencia}</Campo>
              {detalhe.destino && (
                <Campo className="sm:col-span-2" rotulo="Destino">{detalhe.destino}</Campo>
              )}
              {detalhe.observacoes && (
                <Campo className="sm:col-span-2" rotulo="Observações">{detalhe.observacoes}</Campo>
              )}
              <Campo rotulo="Registrada por">
                {chamadoExterno && !detalhe.registrante_id
                  ? 'Portal público'
                  : usuario(detalhe.registrante_id)}
              </Campo>
              {detalhe.status === 'RECUSADA' && detalhe.motivo_recusa && (
                <Campo className="sm:col-span-2" rotulo="Justificativa da recusa">{detalhe.motivo_recusa}</Campo>
              )}
              {detalhe.confirmado_em && (
                <>
                  <Campo rotulo="Confirmada em">{formatarDataHora(detalhe.confirmado_em)}</Campo>
                  <Campo rotulo="Confirmada por">{usuario(detalhe.confirmado_por)}</Campo>
                </>
              )}
            </dl>

            {chamadoExterno &&
              podeAnalisar &&
              (detalhe.analise_iniciada_em || detalhe.status === 'EM_TRIAGEM') && (
                <SecaoChamadoExternoSvo
                  analiseIniciadaEm={detalhe.analise_iniciada_em}
                  iniciando={iniciandoAnalise}
                  desabilitado={ocupado || carregando || modoRecusa || dialogoAberto}
                  onIniciar={() => void iniciarAnalise()}
                />
              )}

            {chamadoExterno && podeAnalisar && (
              <section
                aria-labelledby="recuperacao-acesso-svo"
                className="rounded-lg border border-divider p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 id="recuperacao-acesso-svo" className="text-sm font-bold text-text">
                    Recuperação assistida de acesso
                  </h3>
                  {!modoRecuperacao && !detalhe.credencial_externa_revogada && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={ocupado || carregando || modoRecusa || dialogoAberto}
                      onClick={() => {
                        setErroRecuperacao(null);
                        setCodigoRecuperacaoEmitido(null);
                        setModoRecuperacao(true);
                      }}
                    >
                      <KeyRound size={14} className="mr-1.5" aria-hidden="true" />
                      Emitir código de recuperação
                    </Button>
                  )}
                </div>
                {detalhe.credencial_externa_revogada ? (
                  <Alert tone="warning" className="mt-3">
                    O acesso externo desta solicitação foi revogado administrativamente. A emissão ordinária de código
                    de recuperação permanece bloqueada.
                  </Alert>
                ) : (
                  <p className="mt-2 text-xs leading-relaxed text-text-muted">
                    O portal público não possui envio automático por e-mail ou SMS. Após comprovar a identidade do
                    solicitante pelos canais oficiais da FSPH, emita um código temporário (30 minutos, uso único) para que
                    o próprio titular gere um novo segredo e revogue o anterior.
                  </p>
                )}

                {erroRecuperacao && (
                  <Alert tone="danger" className="mt-3">
                    {erroRecuperacao}
                  </Alert>
                )}

                {codigoRecuperacaoEmitido && (
                  <div className="mt-3 grid gap-2 rounded-lg border border-success/25 bg-emerald-50/70 p-3">
                    <p className="text-xs font-semibold text-success">
                      Código temporário emitido (exibição única; informe apenas ao titular verificado):
                    </p>
                    <p className="text-xs text-text-strong">
                      Protocolo: <strong className="font-mono">{codigoRecuperacaoEmitido.protocolo}</strong>
                    </p>
                    <p className="font-mono text-sm font-bold break-all text-text">
                      {codigoRecuperacaoEmitido.codigo_recuperacao}
                    </p>
                    <p className="text-[0.6875rem] text-text-muted">
                      Expira em {formatarDataHora(codigoRecuperacaoEmitido.expira_em)} • Uso único (até 5 tentativas).
                    </p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Button size="sm" variant="outline" onClick={() => void copiarCodigoRecuperacao()}>
                        <Copy size={13} className="mr-1" aria-hidden="true" />
                        {codigoCopiado ? 'Código copiado' : 'Copiar código'}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setCodigoRecuperacaoEmitido(null)}>
                        Ocultar código
                      </Button>
                    </div>
                  </div>
                )}

                {modoRecuperacao && (
                  <div className="mt-3 grid gap-3 rounded-lg border border-divider bg-surface-alt p-3">
                    <div>
                      <label
                        htmlFor="canal-verificacao-svo"
                        className="mb-1 block text-xs font-semibold text-text-strong"
                      >
                        Canal usado para comprovar a identidade *
                      </label>
                      <select
                        id="canal-verificacao-svo"
                        value={canalRecuperacao}
                        onChange={(e) => setCanalRecuperacao(e.target.value as CanalVerificacaoRecuperacaoSvo)}
                        disabled={ocupado}
                        className="w-full rounded-md border border-divider bg-surface px-3 py-2 text-sm text-text"
                      >
                        <option value="TELEFONE_CADASTRADO">Telefone cadastrado na solicitação</option>
                        <option value="EMAIL_CADASTRADO">E-mail institucional / cadastrado</option>
                        <option value="PRESENCIAL_DOCUMENTAL">Atendimento presencial com documento</option>
                      </select>
                    </div>

                    <label className="flex items-start gap-2 text-xs text-text-strong">
                      <input
                        type="checkbox"
                        checked={identidadeVerificada}
                        onChange={(e) => {
                          setIdentidadeVerificada(e.target.checked);
                          if (erroRecuperacao) setErroRecuperacao(null);
                        }}
                        disabled={ocupado}
                        className="mt-0.5"
                      />
                      <span>
                        Confirmo que verifiquei a identidade e o vínculo do solicitante com esta solicitação pelos
                        canais institucionais (responsabilidade do atendimento autorizado; o sistema não valida
                        identidade automaticamente).
                      </span>
                    </label>

                    <Textarea
                      id="motivo-recuperacao-svo"
                      label="Motivo da emissão * (5 a 200 caracteres):"
                      value={motivoRecuperacao}
                      onChange={(e) => {
                        setMotivoRecuperacao(e.target.value);
                        if (erroRecuperacao) setErroRecuperacao(null);
                      }}
                      maxLength={200}
                      rows={2}
                      className="bg-surface text-[0.8125rem]"
                      disabled={ocupado}
                    />
                    <p className="-mt-1 text-[0.6875rem] text-text-muted">
                      Registre apenas a justificativa operacional (ex.: perda do comprovante). Não inclua CPF, CNPJ,
                      telefone, e-mail ou dados pessoais sensíveis.
                    </p>

                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={ocupado}
                        onClick={() => {
                          setModoRecuperacao(false);
                          setIdentidadeVerificada(false);
                          setMotivoRecuperacao('');
                          setErroRecuperacao(null);
                        }}
                      >
                        Cancelar
                      </Button>
                      <Button
                        size="sm"
                        disabled={ocupado}
                        onClick={prepararEmissaoRecuperacao}
                      >
                        {enviando ? 'Emitindo...' : 'Confirmar emissão'}
                      </Button>
                    </div>
                  </div>
                )}
              </section>
            )}

            <section
              aria-labelledby="ordem-coleta"
              className="rounded-lg border border-divider p-4"
            >
              <h3 id="ordem-coleta" className="text-sm font-bold text-text">
                Ordem de coleta
              </h3>
              {detalhe.ordem ? (
                <dl className="mt-3 grid gap-4 sm:grid-cols-2">
                  <Campo rotulo="Número">
                    <span className="inline-flex items-center gap-1.5">
                      <CheckCircle2 size={14} className="text-success" /> Ordem #
                      {detalhe.ordem.id}
                    </span>
                  </Campo>
                  <Campo rotulo="Status">
                    <Badge tone={toneStatusOrdem(detalhe.ordem.status)}>
                      {LABELS_STATUS_ORDEM_SVO[detalhe.ordem.status] ?? detalhe.ordem.status}
                    </Badge>
                  </Campo>
                </dl>
              ) : (
                <p className="mt-2 text-sm text-text-muted">
                  {detalhe.status === 'EM_TRIAGEM'
                    ? 'A ordem é gerada pelo servidor quando a solicitação é confirmada.'
                    : 'Nenhuma ordem de coleta ativa para esta solicitação.'}
                </p>
              )}
              {aguardandoAlocacao && podeAgendarColeta && (
                <Link
                  to="/viagens?aba=svo"
                  state={{ agendarSolicitacaoSvoId: detalhe.id }}
                  className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:text-primary-hover"
                >
                  <CalendarClock size={14} /> Agendar coleta em Viagens &gt; SVO
                </Link>
              )}
            </section>

            {modoRecusa && podeConfirmar && (
              <section
                aria-labelledby="recusa-svo"
                className="rounded-lg border border-divider bg-surface-alt p-4"
              >
                <h3 id="recusa-svo" className="mb-3 text-sm font-bold text-text">
                  Recusar solicitação
                </h3>
                <p className="mb-2 text-sm">A justificativa interna é restrita à equipe de gestão.</p>
                <Textarea
                  id="motivo-recusa-svo"
                  label={`Justificativa da recusa * (máx. ${MAX_JUSTIFICATIVA_RECUSA_SVO} caracteres):`}
                  value={motivo}
                  onChange={(e) => {
                    setMotivo(e.target.value);
                    if (erroMotivo) setErroMotivo(null);
                  }}
                  required
                  aria-invalid={Boolean(erroMotivo)}
                  aria-describedby={erroMotivo ? 'motivo-recusa-svo-erro' : undefined}
                  maxLength={MAX_JUSTIFICATIVA_RECUSA_SVO}
                  rows={3}
                  className="bg-surface text-[0.8125rem]"
                  disabled={ocupado}
                />
                {erroMotivo && (
                  <p
                    id="motivo-recusa-svo-erro"
                    role="alert"
                    className="-mt-2 text-xs font-semibold text-danger-strong"
                  >
                    {erroMotivo}
                  </p>
                )}
                {chamadoExterno && (
                  <div className="mt-3">
                    <p className="mb-2 text-sm">A justificativa pública será exibida ao solicitante. Não inclua dados pessoais, de saúde ou informações administrativas restritas.</p>
                    <Textarea id="motivo-recusa-publico-svo" label="Justificativa pública * (5 a 500 caracteres):"
                      value={motivoPublico} onChange={(e) => { setMotivoPublico(e.target.value); setErroMotivoPublico(null); }}
                      required maxLength={500} disabled={ocupado} aria-invalid={Boolean(erroMotivoPublico)}
                      aria-describedby={erroMotivoPublico ? 'motivo-recusa-publico-erro' : undefined} />
                    {erroMotivoPublico && <p id="motivo-recusa-publico-erro" role="alert" className="text-xs font-semibold text-danger-strong">{erroMotivoPublico}</p>}
                  </div>
                )}
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[0.6875rem] text-text-muted">
                    {motivo.length}/{MAX_JUSTIFICATIVA_RECUSA_SVO} caracteres
                  </span>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setModoRecusa(false);
                        setErroMotivo(null);
                      }}
                      disabled={ocupado}
                    >
                      Voltar
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={prepararRecusa}
                      disabled={ocupado}
                    >
                      {enviando ? 'Recusando...' : 'Confirmar recusa'}
                    </Button>
                  </div>
                </div>
              </section>
            )}
            {modoExclusao && podeExcluirInterna && (
              <section
                aria-labelledby="exclusao-svo"
                className="rounded-lg border border-danger/25 bg-danger-soft p-4"
              >
                <h3 id="exclusao-svo" className="mb-2 text-sm font-bold text-text">
                  Excluir solicitação SVO
                </h3>
                <p className="mb-2 text-sm text-text-strong">
                  A solicitação interna será removida da listagem operacional, mantendo o registro,
                  o autor e o motivo gravados na auditoria (exclusão lógica).
                </p>
                <Textarea
                  id="motivo-exclusao-svo"
                  label="Motivo da exclusão * (5 a 200 caracteres):"
                  value={motivoExclusao}
                  onChange={(e) => {
                    setMotivoExclusao(e.target.value);
                    if (erroMotivoExclusao) setErroMotivoExclusao(null);
                  }}
                  required
                  aria-invalid={Boolean(erroMotivoExclusao)}
                  aria-describedby={erroMotivoExclusao ? 'motivo-exclusao-svo-erro' : undefined}
                  maxLength={200}
                  rows={3}
                  className="bg-surface text-[0.8125rem]"
                  disabled={ocupado}
                />
                {erroMotivoExclusao && (
                  <p
                    id="motivo-exclusao-svo-erro"
                    role="alert"
                    className="-mt-2 text-xs font-semibold text-danger-strong"
                  >
                    {erroMotivoExclusao}
                  </p>
                )}
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[0.6875rem] text-text-muted">
                    {motivoExclusao.length}/200 caracteres
                  </span>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setModoExclusao(false);
                        setErroMotivoExclusao(null);
                      }}
                      disabled={ocupado}
                    >
                      Voltar
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={prepararExclusao}
                      disabled={ocupado}
                    >
                      {enviando ? 'Excluindo...' : 'Confirmar exclusão'}
                    </Button>
                  </div>
                </div>
              </section>
            )}
          </div>
        )}
      </Drawer>

      <ConfirmDialog
        isOpen={confirmarExclusao}
        onClose={() => !ocupado && setConfirmarExclusao(false)}
        onConfirm={excluirSolicitacao}
        variant="danger"
        title="Confirmar exclusão da solicitação SVO"
        description={
          <>
            Deseja excluir a solicitação SVO interna <strong>#{detalhe?.id}</strong> da listagem
            operacional? O registro e o motivo serão preservados na auditoria.
          </>
        }
        confirmLabel="Confirmar exclusão"
        isLoading={enviando}
      />

      <ConfirmDialog
        isOpen={revelacaoPendente !== null}
        onClose={() => !ocupado && setRevelacaoPendente(null)}
        onConfirm={confirmarRevelacaoProtegida}
        title={
          revelacaoPendente?.escopo === 'INFORMACOES_MEDICAS'
            ? 'Consultar informações médicas protegidas?'
            : 'Revelar documentos completos?'
        }
        description={
          revelacaoPendente?.escopo === 'INFORMACOES_MEDICAS'
            ? 'As informações médicas são dados pessoais sensíveis (LGPD art. 11). Este acesso será registrado na auditoria com seu usuário e o identificador da solicitação, sem gravar o conteúdo na trilha.'
            : 'O acesso completo aos documentos do solicitante e do falecido é restrito à conferência de triagem e será registrado na auditoria (somente identificador da solicitação e finalidade, sem valores pessoais).'
        }
        confirmLabel="Confirmar acesso"
        isLoading={enviando}
      />
      <ConfirmDialog
        isOpen={confirmacaoExterna !== null}
        onClose={() => !ocupado && setConfirmacaoExterna(null)}
        onConfirm={() => executarExterno(confirmacaoExterna === 'LOCAL' ? 'LOCAL' : 'AUTENTICIDADE')}
        title={confirmacaoExterna === 'LOCAL' ? 'Confirmar correção do endereço?' : 'Registrar conferência manual?'}
        description={confirmacaoExterna === 'LOCAL' && edicao
          ? `Confirme os dados do endereço: ${local.trim()}. Número: ${edicao.sem_numero_imovel ? 'sem número' : edicao.numero_imovel?.trim() || 'não informado'}. Complemento: ${edicao.complemento_ocorrencia?.trim() || 'não informado'}. Referência: ${edicao.ponto_referencia?.trim() || 'não informada'}.`
          : 'Você confirma que realizou a conferência manual dos dados? O registro não representa validação automática.'}
        confirmLabel="Confirmar"
        isLoading={enviando}
      />
      <ConfirmDialog
        isOpen={decisaoCancelamento !== null}
        onClose={() => !ocupado && setDecisaoCancelamento(null)}
        onConfirm={decidirPedido}
        title={decisaoCancelamento === 'ACEITO' ? 'Aceitar pedido de cancelamento?' : 'Recusar pedido de cancelamento?'}
        description="A decisão será registrada pelo servidor."
        confirmLabel="Confirmar decisão"
        isLoading={enviando}
      />
      <ConfirmDialog
        isOpen={confirmarRecusa}
        onClose={() => !ocupado && setConfirmarRecusa(false)}
        onConfirm={recusar}
        variant="danger"
        title="Confirmar recusa da solicitação"
        description="Confirma a recusa desta solicitação?"
        confirmLabel="Confirmar recusa"
        isLoading={enviando}
      />
      <ConfirmDialog
        isOpen={confirmarRecuperacao}
        onClose={() => !ocupado && setConfirmarRecuperacao(false)}
        onConfirm={emitirCodigoRecuperacao}
        title="Emitir código temporário de recuperação?"
        description="Qualquer código de recuperação anterior ainda pendente será invalidado. A emissão será registrada na auditoria sem gravar o código nem dados pessoais."
        confirmLabel="Emitir código"
        isLoading={enviando}
      />
      <ConfirmDialog
        isOpen={dialogoAberto}
        onClose={() => !ocupado && setDialogoAberto(false)}
        onConfirm={confirmar}
        variant="primary"
        title="Confirmar solicitação SVO"
        description={
          <>
            Confirmar o atendimento da solicitação <strong>#{detalhe?.id}</strong>? A ordem de
            coleta será gerada e ficará aguardando a alocação de veículo e equipe.
          </>
        }
        confirmLabel="Confirmar"
        isLoading={enviando}
      />
    </>
  );
}
