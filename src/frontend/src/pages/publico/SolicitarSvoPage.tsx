import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Info, Loader2, RefreshCw } from 'lucide-react';
import { SeletorLocalMapa } from '../../components/mapas/SeletorLocalMapa';
import { Alert, Button, Card, Checkbox, Field, Input, Textarea } from '../../components/ui';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { usePortalSvo } from '../../routes/guards';
import { ApiError, CODIGO_CANCELADO } from '../../services/api/http';
import { solicitacaoExternaApi } from '../../services/api/solicitacaoExternaApi';
import type {
  ComprovanteSolicitacaoExterna,
  PayloadSolicitacaoExterna,
  TipoSolicitanteExterno,
} from '../../services/api/solicitacaoExternaApi';
import type { CoordenadaMapa } from '../../types/mapa';
import { cn } from '../../utils/cn';
import { coordenadaForaDeSergipe } from '../../utils/localizacaoMapa';
import { ComprovanteProtocoloSvo } from './ComprovanteProtocoloSvo';
import {
  JANELA_RECUPERACAO_MS,
  LIMITES_FORMULARIO_EXTERNO,
  VERSAO_AVISO_PRIVACIDADE,
  criarEstadoInicialFormulario,
  dataHoraMaximaLocal,
  formatarCnpj,
  formatarCpf,
  formatarTelefone,
  gerarCredenciaisTentativa,
  mapearErrosApiParaFormulario,
  montarPayloadSolicitacaoExterna,
  validarEtapa,
  validarFormularioCompleto,
} from './solicitacaoExternaForm';
import type {
  CampoFormularioExterno,
  ErrosFormularioExterno,
  EstadoFormularioExterno,
  EtapaFormulario,
  TipoDocumentoSolicitante,
} from './solicitacaoExternaForm';

const ESPERA_PADRAO_SEGUNDOS = 30;
const PRAZO_ENVIO_MS = 25_000;

const ETAPAS: ReadonlyArray<{ numero: EtapaFormulario; rotulo: string }> = [
  { numero: 1, rotulo: 'Solicitante' },
  { numero: 2, rotulo: 'Falecido e Local' },
  { numero: 3, rotulo: 'Ocorrência' },
];

type EstadoTentativaPendente =
  'incerta' | 'recuperacao_nao_confirmada' | 'janela_expirada' | 'conflito';

interface TentativaEnvioImutavel {
  readonly chaveIdempotencia: string;
  readonly provaTentativa: string;
  readonly payloadEnviado: PayloadSolicitacaoExterna;
  readonly iniciadaEmMs: number;
  readonly expiraRecuperacaoEmMs: number;
  readonly estado: EstadoTentativaPendente;
}

interface FalhaEnvio {
  tipo:
    | 'ambigua'
    | 'recuperacaoNaoConfirmada'
    | 'janelaExpirada'
    | 'validacao'
    | 'fluxoInterno'
    | 'conflito'
    | 'limite'
    | 'indisponivel'
    | 'sessao';
  mensagem: string;
  destinoInterno?: string;
}

const MENSAGEM_JANELA_EXPIRADA =
  'O prazo para verificar esta tentativa expirou e o registro da solicitação não foi confirmado. Antes de enviar novamente, confirme pelos canais oficiais da FSPH ((79) 3234-6070 ou ouvidoria.fsph@fsph.se.gov.br).';

/**
 * Formulário público de solicitação de atendimento SVO em 3 etapas, sem exigência de login.
 *
 * Regras de segurança e resiliência:
 * - nenhum dado pessoal, payload, chave/prova ou credencial é salvo em localStorage, sessionStorage, URL ou cache;
 * - cada intenção de envio gera chave de idempotência + prova CSPRNG mantidas apenas em memória;
 * - em falha ambígua (rede/timeout/5xx/resposta malformada), congela a tentativa imutável em memória e usa
 *   recuperação dedicada antes de qualquer replay com a mesma chave e prova, sem duplicação silenciosa;
 * - funciona integralmente com endereço manual mesmo quando mapas ou CEP falham ou estão desligados;
 * - coordena com a guarda do portal para bloquear envio durante revalidação sem perder o preenchimento.
 */
export default function SolicitarSvoPage() {
  const idTitulo = useId();
  const idBase = useId();
  const online = useOnlineStatus();
  const { bloqueadoParaEnvio, revalidarPermissoes } = usePortalSvo();

  const [etapa, setEtapa] = useState<EtapaFormulario>(1);
  const [estado, setEstado] = useState<EstadoFormularioExterno>(() =>
    criarEstadoInicialFormulario(),
  );
  const [erros, setErros] = useState<ErrosFormularioExterno>({});
  const [enviando, setEnviando] = useState(false);
  const [falhaEnvio, setFalhaEnvio] = useState<FalhaEnvio | null>(null);
  const [esperaSegundos, setEsperaSegundos] = useState(0);
  const [comprovante, setComprovante] = useState<ComprovanteSolicitacaoExterna | null>(null);
  const [tentativaPendente, setTentativaPendente] = useState<TentativaEnvioImutavel | null>(null);
  const [cienciaAbandono, setCienciaAbandono] = useState(false);

  const enviandoRef = useRef(false);
  const controleRef = useRef<AbortController | null>(null);
  const prazoRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tentativaPendenteRef = useRef<TentativaEnvioImutavel | null>(null);

  const idCampo = (campo: CampoFormularioExterno) => `${idBase}-${campo}`;
  const atributosErroCampo = (campo: CampoFormularioExterno, temDescricao = false) => {
    const id = idCampo(campo);
    const descricoes = [temDescricao ? `${id}-descricao` : undefined, erros[campo] ? `${id}-erro` : undefined]
      .filter(Boolean)
      .join(' ');
    return {
      'aria-invalid': erros[campo] ? true : undefined,
      'aria-describedby': descricoes || undefined,
    };
  };

  function definirTentativaPendente(proxima: TentativaEnvioImutavel | null) {
    tentativaPendenteRef.current = proxima;
    setTentativaPendente(proxima);
    if (proxima === null) {
      setCienciaAbandono(false);
    }
  }

  useEffect(
    () => () => {
      clearTimeout(prazoRef.current);
      controleRef.current?.abort();
      controleRef.current = null;
      enviandoRef.current = false;
    },
    [],
  );

  useEffect(() => {
    if (esperaSegundos <= 0) return;
    const temporizador = setTimeout(() => setEsperaSegundos((s) => s - 1), 1000);
    return () => clearTimeout(temporizador);
  }, [esperaSegundos]);

  // Monitora expiração da janela de recuperação em memória sem jamais autorizar nova criação automática.
  useEffect(() => {
    if (!tentativaPendente || tentativaPendente.estado === 'janela_expirada') return;
    const restanteMs = tentativaPendente.expiraRecuperacaoEmMs - Date.now();
    if (restanteMs <= 0) {
      definirTentativaPendente({ ...tentativaPendente, estado: 'janela_expirada' });
      setFalhaEnvio({ tipo: 'janelaExpirada', mensagem: MENSAGEM_JANELA_EXPIRADA });
      return;
    }
    const temporizador = setTimeout(() => {
      const atual = tentativaPendenteRef.current;
      if (!atual || atual.chaveIdempotencia !== tentativaPendente.chaveIdempotencia) return;
      definirTentativaPendente({ ...atual, estado: 'janela_expirada' });
      setFalhaEnvio({ tipo: 'janelaExpirada', mensagem: MENSAGEM_JANELA_EXPIRADA });
    }, restanteMs);
    return () => clearTimeout(temporizador);
  }, [tentativaPendente]);

  function atualizarCampo<K extends CampoFormularioExterno>(
    campo: K,
    valor: EstadoFormularioExterno[K],
  ) {
    // Nunca apaga uma tentativa pendente de confirmação ao editar o rascunho.
    setEstado((anterior) => ({ ...anterior, [campo]: valor }));
    setErros((anterior) => {
      if (!anterior[campo]) return anterior;
      const proximo = { ...anterior };
      delete proximo[campo];
      return proximo;
    });
    if (falhaEnvio && !tentativaPendenteRef.current) setFalhaEnvio(null);
  }

  function alterarTipoSolicitante(tipo: TipoSolicitanteExterno) {
    if (estado.tipoSolicitante === tipo) return;
    setEstado((anterior) => ({
      ...anterior,
      tipoSolicitante: tipo,
      tipoDocumentoSolicitante: tipo === 'INSTITUICAO' ? 'CNPJ' : 'CPF',
      nomeInstituicao: tipo === 'PESSOA_FISICA' ? '' : anterior.nomeInstituicao,
      // Limpa valores incompatíveis ao alternar tipo de solicitante para nunca enviar campo oculto.
      cpfSolicitante: '',
      cnpjSolicitante: '',
    }));
    setErros((anterior) => {
      const proximo = { ...anterior };
      delete proximo.tipoSolicitante;
      delete proximo.cpfSolicitante;
      delete proximo.cnpjSolicitante;
      if (tipo === 'PESSOA_FISICA') delete proximo.nomeInstituicao;
      return proximo;
    });
    if (falhaEnvio && !tentativaPendenteRef.current) setFalhaEnvio(null);
  }

  function alterarTipoDocumentoSolicitante(tipoDocumento: TipoDocumentoSolicitante) {
    if (estado.tipoSolicitante !== 'INSTITUICAO' || estado.tipoDocumentoSolicitante === tipoDocumento) {
      return;
    }
    setEstado((anterior) => ({
      ...anterior,
      tipoDocumentoSolicitante: tipoDocumento,
      cpfSolicitante: '',
      cnpjSolicitante: '',
    }));
    setErros((anterior) => {
      const proximo = { ...anterior };
      delete proximo.cpfSolicitante;
      delete proximo.cnpjSolicitante;
      return proximo;
    });
    if (falhaEnvio && !tentativaPendenteRef.current) setFalhaEnvio(null);
  }

  function alterarLocalMapa(valor: string, coordenadas: CoordenadaMapa | null) {
    setEstado((anterior) => ({
      ...anterior,
      localOcorrencia: valor,
      coordenadas,
    }));
    setErros((anterior) => {
      if (!anterior.localOcorrencia) return anterior;
      const proximo = { ...anterior };
      delete proximo.localOcorrencia;
      return proximo;
    });
    if (falhaEnvio && !tentativaPendenteRef.current) setFalhaEnvio(null);
  }

  function alterarSemNumero(marcado: boolean) {
    setEstado((anterior) => ({
      ...anterior,
      semNumeroImovel: marcado,
      numeroImovel: marcado ? '' : anterior.numeroImovel,
    }));
    setErros((anterior) => {
      if (!anterior.numeroImovel) return anterior;
      const proximo = { ...anterior };
      delete proximo.numeroImovel;
      return proximo;
    });
    if (falhaEnvio && !tentativaPendenteRef.current) setFalhaEnvio(null);
  }

  function focarPrimeiroErro(errosEncontrados: ErrosFormularioExterno) {
    const primeiro = Object.keys(errosEncontrados)[0] as CampoFormularioExterno | undefined;
    if (!primeiro) return;
    requestAnimationFrame(() => {
      document.getElementById(idCampo(primeiro))?.focus();
    });
  }

  function avancarEtapa() {
    const errosEtapa = validarEtapa(etapa, estado);
    if (Object.keys(errosEtapa).length > 0) {
      setErros((anterior) => ({ ...anterior, ...errosEtapa }));
      focarPrimeiroErro(errosEtapa);
      return;
    }
    setEtapa((atual) => (atual < 3 ? ((atual + 1) as EtapaFormulario) : atual));
  }

  function voltarEtapa() {
    setEtapa((atual) => (atual > 1 ? ((atual - 1) as EtapaFormulario) : atual));
  }

  function navegarParaEtapa(destino: EtapaFormulario) {
    if (destino === etapa || enviando) return;
    if (destino < etapa) {
      setEtapa(destino);
      return;
    }
    // Só permite avançar validando todas as etapas intermediárias
    for (let atual = etapa; atual < destino; atual += 1) {
      const errosPasso = validarEtapa(atual as EtapaFormulario, estado);
      if (Object.keys(errosPasso).length > 0) {
        setEtapa(atual as EtapaFormulario);
        setErros((prev) => ({ ...prev, ...errosPasso }));
        focarPrimeiroErro(errosPasso);
        return;
      }
    }
    setEtapa(destino);
  }

  function marcarJanelaExpirada(tentativa: TentativaEnvioImutavel) {
    definirTentativaPendente({ ...tentativa, estado: 'janela_expirada' });
    setFalhaEnvio({ tipo: 'janelaExpirada', mensagem: MENSAGEM_JANELA_EXPIRADA });
  }

  function abandonarTentativaPendente() {
    if (!cienciaAbandono || enviandoRef.current) return;
    definirTentativaPendente(null);
    setFalhaEnvio(null);
    setEsperaSegundos(0);
  }

  async function iniciarNovoEnvio() {
    if (
      enviandoRef.current ||
      bloqueadoParaEnvio ||
      esperaSegundos > 0 ||
      !online ||
      tentativaPendenteRef.current !== null
    ) {
      return;
    }

    const { erros: errosValidacao, primeiraEtapaComErro } = validarFormularioCompleto(estado);
    if (primeiraEtapaComErro !== null) {
      setErros(errosValidacao);
      setEtapa(primeiraEtapaComErro);
      focarPrimeiroErro(errosValidacao);
      return;
    }

    const credenciais = gerarCredenciaisTentativa();
    const payloadEnviado = montarPayloadSolicitacaoExterna(estado);
    const snapshotTentativa: TentativaEnvioImutavel = {
      chaveIdempotencia: credenciais.chaveIdempotencia,
      provaTentativa: credenciais.provaTentativa,
      payloadEnviado,
      iniciadaEmMs: credenciais.criadaEmMs,
      expiraRecuperacaoEmMs: credenciais.criadaEmMs + JANELA_RECUPERACAO_MS,
      estado: 'incerta',
    };

    enviandoRef.current = true;
    setEnviando(true);
    setFalhaEnvio(null);

    const controle = new AbortController();
    controleRef.current = controle;
    let expirouPorPrazo = false;
    prazoRef.current = setTimeout(() => {
      expirouPorPrazo = true;
      controle.abort();
    }, PRAZO_ENVIO_MS);

    try {
      const resultado = await solicitacaoExternaApi.criar(payloadEnviado, {
        chaveIdempotencia: credenciais.chaveIdempotencia,
        provaTentativa: credenciais.provaTentativa,
        signal: controle.signal,
      });
      definirTentativaPendente(null);
      setComprovante(resultado);
    } catch (erro: unknown) {
      if (expirouPorPrazo) {
        definirTentativaPendente(snapshotTentativa);
        setFalhaEnvio({
          tipo: 'ambigua',
          mensagem:
            'Não foi possível confirmar se a solicitação foi registrada. Os dados desta tentativa foram preservados. Selecione "Verificar envio" para consultar novamente, sem gerar outra solicitação automaticamente.',
        });
        return;
      }

      if (erro instanceof ApiError) {
        if (erro.codigo === CODIGO_CANCELADO) return;

        // Erros definitivamente rejeitados ANTES da gravação no banco: permitem corrigir e reenviar legitimamente.
        if (erro.status === 429) {
          setEsperaSegundos(erro.retryAfterSegundos ?? ESPERA_PADRAO_SEGUNDOS);
          setFalhaEnvio({
            tipo: 'limite',
            mensagem:
              'Muitas tentativas em sequência. Aguarde a contagem regressiva. Os dados preenchidos foram preservados e nenhum novo envio será feito automaticamente.',
          });
          return;
        }

        if (erro.status === 404 && erro.codigo === 'RECURSO_DESATIVADO') {
          setFalhaEnvio({
            tipo: 'indisponivel',
            mensagem: 'O portal público de solicitações SVO está desativado no momento.',
          });
          return;
        }

        if (erro.status === 403 && erro.codigo === 'USAR_FLUXO_INTERNO_SVO') {
          const contexto = erro.contexto as { destino_interno?: string } | undefined;
          revalidarPermissoes();
          setFalhaEnvio({
            tipo: 'fluxoInterno',
            mensagem: erro.mensagemCompleta,
            destinoInterno: contexto?.destino_interno ?? '/solicitacoes?aba=svo',
          });
          return;
        }

        if (erro.status === 401 || (erro.status === 403 && erro.codigo === 'USUARIO_INATIVO')) {
          setFalhaEnvio({
            tipo: 'sessao',
            mensagem: erro.mensagemCompleta,
          });
          return;
        }

        if (erro.status === 400) {
          if (erro.detalhes.length > 0) {
            const { erros: errosMapeados, primeiraEtapaComErro: etapaErro } =
              mapearErrosApiParaFormulario(erro.detalhes);
            if (Object.keys(errosMapeados).length > 0) {
              setErros(errosMapeados);
              if (etapaErro) setEtapa(etapaErro);
              focarPrimeiroErro(errosMapeados);
            }
          }
          setFalhaEnvio({
            tipo: 'validacao',
            mensagem: erro.mensagemCompleta,
          });
          return;
        }

        if (erro.status === 409) {
          definirTentativaPendente({ ...snapshotTentativa, estado: 'conflito' });
          setFalhaEnvio({
            tipo: 'conflito',
            mensagem:
              'Foram identificados dados diferentes nesta tentativa de envio. Nenhuma nova solicitação foi criada automaticamente.',
          });
          return;
        }

        if (erro.status === 0 || erro.status >= 500) {
          definirTentativaPendente(snapshotTentativa);
          setFalhaEnvio({
            tipo: 'ambigua',
            mensagem:
              'Não foi possível confirmar o registro da solicitação. Os dados desta tentativa foram preservados. Selecione "Verificar envio" para tentar novamente.',
          });
          return;
        }
      }

      definirTentativaPendente(snapshotTentativa);
      setFalhaEnvio({
        tipo: 'ambigua',
        mensagem:
          'Não foi possível confirmar o registro da solicitação. Os dados desta tentativa foram preservados. Selecione "Verificar envio" para consultar novamente.',
      });
    } finally {
      clearTimeout(prazoRef.current);
      controleRef.current = null;
      enviandoRef.current = false;
      setEnviando(false);
    }
  }

  /**
   * Consulta o endpoint dedicado de recuperação (`POST /solicitacoes-svo/externas/recuperar-comprovante`)
   * reutilizando exatamente a mesma chave, prova e payload congelados — sem criar nova solicitação.
   */
  async function verificarTentativaPendente() {
    const pendente = tentativaPendenteRef.current;
    if (!pendente || enviandoRef.current || bloqueadoParaEnvio || esperaSegundos > 0 || !online) {
      return;
    }

    if (Date.now() >= pendente.expiraRecuperacaoEmMs) {
      marcarJanelaExpirada(pendente);
      return;
    }

    enviandoRef.current = true;
    setEnviando(true);

    const controle = new AbortController();
    controleRef.current = controle;
    let expirouPorPrazo = false;
    prazoRef.current = setTimeout(() => {
      expirouPorPrazo = true;
      controle.abort();
    }, PRAZO_ENVIO_MS);

    try {
      const recuperado = await solicitacaoExternaApi.recuperarComprovante(pendente.payloadEnviado, {
        chaveIdempotencia: pendente.chaveIdempotencia,
        provaTentativa: pendente.provaTentativa,
        signal: controle.signal,
      });
      definirTentativaPendente(null);
      setFalhaEnvio(null);
      setComprovante(recuperado);
    } catch (erro: unknown) {
      if (expirouPorPrazo) {
        definirTentativaPendente({ ...pendente, estado: 'incerta' });
        setFalhaEnvio({
          tipo: 'ambigua',
          mensagem:
            'A verificação excedeu o tempo esperado. A tentativa de envio foi preservada. Selecione "Verificar envio" para tentar novamente.',
        });
        return;
      }

      if (erro instanceof ApiError) {
        if (erro.codigo === CODIGO_CANCELADO) return;

        if (erro.status === 429) {
          setEsperaSegundos(erro.retryAfterSegundos ?? ESPERA_PADRAO_SEGUNDOS);
          setFalhaEnvio({
            tipo: 'limite',
            mensagem:
              'Muitas tentativas em sequência. Aguarde a contagem regressiva. Os dados da tentativa foram preservados para nova verificação, sem gerar outra solicitação automaticamente.',
          });
          return;
        }

        if (erro.status === 404 && erro.codigo === 'RECURSO_DESATIVADO') {
          setFalhaEnvio({
            tipo: 'indisponivel',
            mensagem: 'O portal público de solicitações SVO está desativado no momento.',
          });
          return;
        }

        if (erro.status === 403 && erro.codigo === 'USAR_FLUXO_INTERNO_SVO') {
          const contexto = erro.contexto as { destino_interno?: string } | undefined;
          revalidarPermissoes();
          setFalhaEnvio({
            tipo: 'fluxoInterno',
            mensagem: erro.mensagemCompleta,
            destinoInterno: contexto?.destino_interno ?? '/solicitacoes?aba=svo',
          });
          return;
        }

        if (erro.status === 409) {
          definirTentativaPendente({ ...pendente, estado: 'conflito' });
          setFalhaEnvio({
            tipo: 'conflito',
            mensagem:
              'Foram identificados dados diferentes nesta tentativa de envio. Nenhuma nova solicitação foi criada automaticamente.',
          });
          return;
        }

        if (erro.status === 401) {
          if (Date.now() >= pendente.expiraRecuperacaoEmMs) {
            marcarJanelaExpirada(pendente);
            return;
          }
          // 401 uniforme na recuperação indica que não há comprovante recuperável confirmado no servidor
          // (ex.: a falha anterior ocorreu antes do commit). Permite replay explícito com a MESMA chave/prova/payload.
          definirTentativaPendente({ ...pendente, estado: 'recuperacao_nao_confirmada' });
          setFalhaEnvio({
            tipo: 'recuperacaoNaoConfirmada',
            mensagem:
              'Ainda não há confirmação do registro desta tentativa. Selecione "Reenviar esta mesma tentativa" para tentar novamente sem criar um envio diferente.',
          });
          return;
        }

        if (erro.status === 0 || erro.status >= 500) {
          definirTentativaPendente({ ...pendente, estado: 'incerta' });
          setFalhaEnvio({
            tipo: 'ambigua',
            mensagem:
              'Não foi possível confirmar o registro da solicitação. Os dados da tentativa foram preservados. Selecione "Verificar envio" para tentar novamente.',
          });
          return;
        }
      }

      definirTentativaPendente({ ...pendente, estado: 'incerta' });
      setFalhaEnvio({
        tipo: 'ambigua',
        mensagem:
          'Não foi possível confirmar o registro da solicitação. Os dados da tentativa foram preservados. Selecione "Verificar envio" para tentar novamente.',
      });
    } finally {
      clearTimeout(prazoRef.current);
      controleRef.current = null;
      enviandoRef.current = false;
      setEnviando(false);
    }
  }

  /**
   * Replay explícito de criação com EXATAMENTE a mesma chave, prova e payload congelados,
   * acionado somente após a recuperação dedicada não localizar comprovante registrado.
   */
  async function reenviarMesmaTentativa() {
    const pendente = tentativaPendenteRef.current;
    if (
      !pendente ||
      pendente.estado !== 'recuperacao_nao_confirmada' ||
      enviandoRef.current ||
      bloqueadoParaEnvio ||
      esperaSegundos > 0 ||
      !online
    ) {
      return;
    }

    if (Date.now() >= pendente.expiraRecuperacaoEmMs) {
      marcarJanelaExpirada(pendente);
      return;
    }

    enviandoRef.current = true;
    setEnviando(true);

    const controle = new AbortController();
    controleRef.current = controle;
    let expirouPorPrazo = false;
    prazoRef.current = setTimeout(() => {
      expirouPorPrazo = true;
      controle.abort();
    }, PRAZO_ENVIO_MS);

    try {
      const resultado = await solicitacaoExternaApi.criar(pendente.payloadEnviado, {
        chaveIdempotencia: pendente.chaveIdempotencia,
        provaTentativa: pendente.provaTentativa,
        signal: controle.signal,
      });
      definirTentativaPendente(null);
      setFalhaEnvio(null);
      setComprovante(resultado);
    } catch (erro: unknown) {
      if (expirouPorPrazo) {
        definirTentativaPendente({ ...pendente, estado: 'incerta' });
        setFalhaEnvio({
          tipo: 'ambigua',
          mensagem:
            'Não foi possível confirmar se a solicitação foi registrada. Os dados desta tentativa foram preservados. Selecione "Verificar envio" para consultar novamente, sem gerar outra solicitação automaticamente.',
        });
        return;
      }

      if (erro instanceof ApiError) {
        if (erro.codigo === CODIGO_CANCELADO) return;

        if (erro.status === 429) {
          setEsperaSegundos(erro.retryAfterSegundos ?? ESPERA_PADRAO_SEGUNDOS);
          setFalhaEnvio({
            tipo: 'limite',
            mensagem:
              'Muitas tentativas em sequência. Aguarde a contagem regressiva. Os dados da tentativa foram preservados e nenhum novo envio será feito automaticamente.',
          });
          return;
        }

        if (erro.status === 404 && erro.codigo === 'RECURSO_DESATIVADO') {
          setFalhaEnvio({
            tipo: 'indisponivel',
            mensagem: 'O portal público de solicitações SVO está desativado no momento.',
          });
          return;
        }

        if (erro.status === 403 && erro.codigo === 'USAR_FLUXO_INTERNO_SVO') {
          const contexto = erro.contexto as { destino_interno?: string } | undefined;
          revalidarPermissoes();
          setFalhaEnvio({
            tipo: 'fluxoInterno',
            mensagem: erro.mensagemCompleta,
            destinoInterno: contexto?.destino_interno ?? '/solicitacoes?aba=svo',
          });
          return;
        }

        if (erro.status === 409) {
          definirTentativaPendente({ ...pendente, estado: 'conflito' });
          setFalhaEnvio({
            tipo: 'conflito',
            mensagem:
              'Foram identificados dados diferentes nesta tentativa de envio. Nenhuma nova solicitação foi criada automaticamente.',
          });
          return;
        }

        if (erro.status === 401) {
          // Em replay com a mesma chave, 401 uniforme indica que a chave já existe no servidor
          // porém fora da janela ou com prova não recuperável — nunca regenerar automaticamente.
          marcarJanelaExpirada(pendente);
          return;
        }

        if (erro.status === 400) {
          // A rejeição 400 no replay não comprova ausência da gravação da requisição anterior:
          // mantém a tentativa congelada, permite verificar novamente e exige ciência explícita para abandono.
          definirTentativaPendente({ ...pendente, estado: 'incerta' });
          if (erro.detalhes.length > 0) {
            const { erros: errosMapeados } = mapearErrosApiParaFormulario(erro.detalhes);
            if (Object.keys(errosMapeados).length > 0) {
              setErros(errosMapeados);
            }
          }
          setFalhaEnvio({
            tipo: 'ambigua',
            mensagem: 'Não foi possível confirmar o registro desta tentativa. Selecione "Verificar envio" para consultar novamente. Para iniciar outro envio, leia as orientações abaixo e confirme que deseja encerrar esta verificação.',
          });
          return;
        }

        if (erro.status === 0 || erro.status >= 500) {
          definirTentativaPendente({ ...pendente, estado: 'incerta' });
          setFalhaEnvio({
            tipo: 'ambigua',
            mensagem:
              'Não foi possível confirmar o registro da solicitação após uma instabilidade. Os dados da tentativa foram preservados. Selecione "Verificar envio" para consultar novamente.',
          });
          return;
        }
      }

      definirTentativaPendente({ ...pendente, estado: 'incerta' });
      setFalhaEnvio({
        tipo: 'ambigua',
        mensagem:
          'Não foi possível confirmar o envio. Clique em "Verificar envio" para consultar esta mesma tentativa.',
      });
    } finally {
      clearTimeout(prazoRef.current);
      controleRef.current = null;
      enviandoRef.current = false;
      setEnviando(false);
    }
  }

  function aoSubmeter(evento: FormEvent) {
    evento.preventDefault();
    if (etapa < 3) {
      avancarEtapa();
      return;
    }
    const pendente = tentativaPendenteRef.current;
    if (pendente) {
      if (pendente.estado === 'incerta') {
        void verificarTentativaPendente();
      } else if (pendente.estado === 'recuperacao_nao_confirmada') {
        void reenviarMesmaTentativa();
      }
      return;
    }
    void iniciarNovoEnvio();
  }

  function reiniciarParaNovaSolicitacao() {
    definirTentativaPendente(null);
    setComprovante(null);
    setEstado(criarEstadoInicialFormulario());
    setErros({});
    setFalhaEnvio(null);
    setEsperaSegundos(0);
    setEtapa(1);
  }

  if (comprovante) {
    return (
      <ComprovanteProtocoloSvo
        comprovante={comprovante}
        onNovaSolicitacao={reiniciarParaNovaSolicitacao}
      />
    );
  }

  const foraDeSergipe = estado.coordenadas ? coordenadaForaDeSergipe(estado.coordenadas) : false;
  const percentualProgresso = etapa === 1 ? '0%' : etapa === 2 ? '50%' : '100%';
  const envioBloqueado = enviando || bloqueadoParaEnvio || !online || esperaSegundos > 0;

  return (
    <section aria-labelledby={idTitulo}>
      <div className="mb-5 text-center">
        <h1
          id={idTitulo}
          className="font-display text-[1.375rem] font-extrabold tracking-tight text-text sm:text-[1.75rem]"
        >
          Solicitar atendimento SVO
        </h1>
        <p className="mt-1.5 text-sm text-text-muted">
          Preencha as 3 etapas abaixo. Não é preciso fazer login.
        </p>
      </div>

      {/* Visualizador horizontal de andamento acima do Card */}
      <nav aria-label="Etapas do formulário" className="mx-auto mb-5 max-w-lg px-2">
        <ol className="relative grid grid-cols-3 items-start">
          <div
            aria-hidden="true"
            className="absolute top-4 right-[16.666%] left-[16.666%] z-0 h-0.5 rounded-full bg-border-strong"
          >
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-200"
              style={{ width: percentualProgresso }}
            />
          </div>
          {ETAPAS.map((item) => {
            const ativa = item.numero === etapa;
            const concluida = item.numero < etapa;
            return (
              <li key={item.numero} className="relative z-10 flex flex-col items-center">
                <button
                  type="button"
                  aria-current={ativa ? 'step' : undefined}
                  onClick={() => navegarParaEtapa(item.numero)}
                  className="flex cursor-pointer flex-col items-center gap-1.5 border-0 bg-transparent px-1 font-sans"
                >
                  <span
                    className={cn(
                      'inline-flex h-8 w-8 items-center justify-center rounded-full border-2 text-xs font-bold transition-all',
                      ativa && 'border-primary bg-action-primary text-on-action ring-4 ring-primary/15',
                      concluida && 'border-primary bg-primary-soft text-primary',
                      !ativa && !concluida && 'border-border-strong bg-surface text-text-muted',
                    )}
                  >
                    {concluida ? <Check size={14} aria-hidden="true" /> : item.numero}
                  </span>
                  <span
                    className={cn(
                      'text-center text-[0.6875rem] font-semibold sm:text-xs',
                      ativa && 'font-bold text-primary',
                      concluida && 'text-text-strong',
                      !ativa && !concluida && 'text-text-muted',
                    )}
                  >
                    {item.rotulo}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      <Card className="p-4 sm:p-7">
        <form onSubmit={aoSubmeter} noValidate>
          {/* Campo honeypot invisível para usuários e tecnologias assistivas */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -left-[9999px] h-0 w-0 overflow-hidden opacity-0"
          >
            <label htmlFor={idCampo('websiteHp')}>Não preencha este campo</label>
            <input
              id={idCampo('websiteHp')}
              name="website_hp"
              type="text"
              tabIndex={-1}
              autoComplete="off"
              value={estado.websiteHp}
              onChange={(e) => setEstado((prev) => ({ ...prev, websiteHp: e.target.value }))}
            />
          </div>

          {!online && (
            <div className="mb-4">
              <Alert tone="warning" title="Sem conexão com a internet">
                Você está sem conexão. Reconecte-se para enviar a solicitação; os dados preenchidos
                permanecem na tela.
              </Alert>
            </div>
          )}

          {(falhaEnvio || tentativaPendente) && (
            <div className="mb-4">
              <Alert
                tone={falhaEnvio?.tipo === 'fluxoInterno' ? 'info' : 'warning'}
                title={
                  tentativaPendente?.estado === 'janela_expirada'
                    ? 'Prazo de verificação encerrado'
                    : tentativaPendente?.estado === 'conflito'
                      ? 'Conflito na tentativa anterior'
                      : tentativaPendente?.estado === 'recuperacao_nao_confirmada'
                        ? 'Comprovante ainda não confirmado'
                        : tentativaPendente?.estado === 'incerta' || falhaEnvio?.tipo === 'ambigua'
                          ? 'Confirmação de envio pendente'
                          : falhaEnvio?.tipo === 'fluxoInterno'
                            ? 'Utilize o fluxo interno do SVO'
                            : 'Não foi possível concluir o envio'
                }
              >
                <div className="flex flex-col gap-3">
                  {falhaEnvio && <p>{falhaEnvio.mensagem}</p>}

                  {tentativaPendente && (
                    <div className="flex flex-col gap-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        {tentativaPendente.estado === 'incerta' && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={envioBloqueado}
                            onClick={() => void verificarTentativaPendente()}
                          >
                            <RefreshCw size={14} aria-hidden="true" />
                            {esperaSegundos > 0 ? `Aguarde ${esperaSegundos}s` : 'Verificar envio'}
                          </Button>
                        )}
                        {tentativaPendente.estado === 'recuperacao_nao_confirmada' && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={envioBloqueado}
                            onClick={() => void reenviarMesmaTentativa()}
                          >
                            <RefreshCw size={14} aria-hidden="true" />
                            {esperaSegundos > 0
                              ? `Aguarde ${esperaSegundos}s`
                              : 'Reenviar esta mesma tentativa'}
                          </Button>
                        )}
                      </div>

                      <div className="rounded-lg border border-border bg-surface/80 p-3 text-xs text-text-secondary">
                        <p className="mb-2 font-medium text-text">
                          Os dados originais desta tentativa estão protegidos em memória para evitar
                          duplicação. Caso queira encerrar esta verificação e enviar uma nova
                          tentativa com os dados atuais do formulário:
                        </p>
                        <Checkbox
                          id={`${idBase}-ciencia-abandono`}
                          checked={cienciaAbandono}
                          disabled={enviando}
                          onChange={(e) => setCienciaAbandono(e.target.checked)}
                        >
                          Estou ciente de que a solicitação anterior pode já ter sido registrada e
                          desejo encerrar esta verificação para iniciar um novo envio.
                        </Checkbox>
                        <div className="mt-2.5">
                          <Button
                            type="button"
                            variant="danger-outline"
                            size="sm"
                            disabled={!cienciaAbandono || enviando}
                            onClick={abandonarTentativaPendente}
                          >
                            Descartar verificação e iniciar nova tentativa
                          </Button>
                        </div>
                      </div>
                    </div>
                  )}

                  {falhaEnvio?.tipo === 'fluxoInterno' && falhaEnvio.destinoInterno && (
                    <div>
                      <Link
                        to={falhaEnvio.destinoInterno}
                        className="inline-flex items-center gap-1 font-semibold text-primary underline"
                      >
                        Ir para Solicitações SVO
                        <ArrowRight size={14} aria-hidden="true" />
                      </Link>
                    </div>
                  )}
                </div>
              </Alert>
            </div>
          )}

          {/* ===================== ETAPA 1: SOLICITANTE ===================== */}
          {etapa === 1 && (
            <div>
              <div className="mb-5 border-b border-divider pb-4">
                <h2 className="font-display text-lg font-extrabold tracking-tight text-text sm:text-[1.3125rem]">
                  Dados do solicitante
                </h2>
                <p className="mt-1 text-[0.8125rem] leading-relaxed text-text-muted">
                  Informe quem está registrando o chamado para contato da equipe de triagem.
                </p>
              </div>

              <div className="flex flex-col gap-4">
                <div>
                  <span className="mb-1.5 block text-xs font-semibold text-text-strong">
                    Tipo de solicitante <span className="text-danger">*</span>
                  </span>
                  <div
                    role="group"
                    aria-label="Tipo de solicitante"
                    className="grid grid-cols-2 gap-2.5"
                  >
                    <button
                      type="button"
                      aria-pressed={estado.tipoSolicitante === 'PESSOA_FISICA'}
                      onClick={() => alterarTipoSolicitante('PESSOA_FISICA')}
                      className={cn(
                        'h-10.5 cursor-pointer rounded-lg border-[1.5px] px-3 text-[0.8125rem] font-semibold transition-colors',
                        estado.tipoSolicitante === 'PESSOA_FISICA'
                          ? 'border-primary bg-primary-soft text-primary'
                          : 'border-border-strong bg-surface text-text-strong hover:bg-surface-alt',
                      )}
                    >
                      Pessoa Física
                    </button>
                    <button
                      type="button"
                      aria-pressed={estado.tipoSolicitante === 'INSTITUICAO'}
                      onClick={() => alterarTipoSolicitante('INSTITUICAO')}
                      className={cn(
                        'h-10.5 cursor-pointer rounded-lg border-[1.5px] px-3 text-[0.8125rem] font-semibold transition-colors',
                        estado.tipoSolicitante === 'INSTITUICAO'
                          ? 'border-primary bg-primary-soft text-primary'
                          : 'border-border-strong bg-surface text-text-strong hover:bg-surface-alt',
                      )}
                    >
                      Instituição / Hospital
                    </button>
                  </div>
                </div>

                {estado.tipoSolicitante === 'INSTITUICAO' && (
                  <>
                    <Field
                      label="Nome da instituição *"
                      htmlFor={idCampo('nomeInstituicao')}
                      erro={erros.nomeInstituicao}
                    >
                      <Input
                        id={idCampo('nomeInstituicao')}
                        {...atributosErroCampo('nomeInstituicao')}
                        required
                        value={estado.nomeInstituicao}
                        maxLength={LIMITES_FORMULARIO_EXTERNO.nomeInstituicao.max}
                        placeholder="Ex.: Hospital de Urgência de Sergipe"
                        onChange={(e) => atualizarCampo('nomeInstituicao', e.target.value)}
                      />
                    </Field>

                    <div>
                      <span className="mb-1.5 block text-xs font-semibold text-text-strong">
                        Documento de identificação <span className="text-danger">*</span>
                      </span>
                      <div
                        role="group"
                        aria-label="Documento de identificação da instituição"
                        className="grid grid-cols-2 gap-2.5"
                      >
                        <button
                          type="button"
                          aria-pressed={estado.tipoDocumentoSolicitante === 'CNPJ'}
                          onClick={() => alterarTipoDocumentoSolicitante('CNPJ')}
                          className={cn(
                            'h-10.5 cursor-pointer rounded-lg border-[1.5px] px-3 text-[0.8125rem] font-semibold transition-colors',
                            estado.tipoDocumentoSolicitante === 'CNPJ'
                              ? 'border-primary bg-primary-soft text-primary'
                              : 'border-border-strong bg-surface text-text-strong hover:bg-surface-alt',
                          )}
                        >
                          CNPJ da instituição
                        </button>
                        <button
                          type="button"
                          aria-pressed={estado.tipoDocumentoSolicitante === 'CPF'}
                          onClick={() => alterarTipoDocumentoSolicitante('CPF')}
                          className={cn(
                            'h-10.5 cursor-pointer rounded-lg border-[1.5px] px-3 text-[0.8125rem] font-semibold transition-colors',
                            estado.tipoDocumentoSolicitante === 'CPF'
                              ? 'border-primary bg-primary-soft text-primary'
                              : 'border-border-strong bg-surface text-text-strong hover:bg-surface-alt',
                          )}
                        >
                          CPF do representante
                        </button>
                      </div>
                    </div>
                  </>
                )}

                <Field
                  label={
                    estado.tipoSolicitante === 'INSTITUICAO'
                      ? 'Nome completo do responsável *'
                      : 'Nome completo *'
                  }
                  htmlFor={idCampo('nomeSolicitante')}
                  erro={erros.nomeSolicitante}
                >
                  <Input
                    id={idCampo('nomeSolicitante')}
                    {...atributosErroCampo('nomeSolicitante')}
                    required
                    autoComplete="name"
                    value={estado.nomeSolicitante}
                    maxLength={LIMITES_FORMULARIO_EXTERNO.nomeSolicitante.max}
                    placeholder={
                      estado.tipoSolicitante === 'INSTITUICAO'
                        ? 'Nome do representante responsável pelo chamado'
                        : 'Nome de quem está solicitando'
                    }
                    onChange={(e) => atualizarCampo('nomeSolicitante', e.target.value)}
                  />
                </Field>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {estado.tipoSolicitante === 'INSTITUICAO' &&
                  estado.tipoDocumentoSolicitante === 'CNPJ' ? (
                    <Field
                      label="CNPJ da instituição *"
                      htmlFor={idCampo('cnpjSolicitante')}
                      descricao="Aceita CNPJ numérico ou alfanumérico (validação de formato e dígitos verificadores; não consulta a Receita Federal)."
                      erro={erros.cnpjSolicitante}
                    >
                      <Input
                        id={idCampo('cnpjSolicitante')}
                        {...atributosErroCampo('cnpjSolicitante', true)}
                        required
                        autoComplete="off"
                        autoCapitalize="characters"
                        spellCheck={false}
                        value={estado.cnpjSolicitante}
                        placeholder="00.000.000/0001-00 ou 12.ABC.345/01DE-35"
                        onChange={(e) =>
                          atualizarCampo('cnpjSolicitante', formatarCnpj(e.target.value))
                        }
                      />
                    </Field>
                  ) : (
                    <Field
                      label={
                        estado.tipoSolicitante === 'INSTITUICAO'
                          ? 'CPF do representante *'
                          : 'CPF *'
                      }
                      htmlFor={idCampo('cpfSolicitante')}
                      descricao={
                        estado.tipoSolicitante === 'INSTITUICAO'
                          ? 'CPF do representante da instituição (não informe aqui o documento do falecido).'
                          : 'Validação de formato e dígitos verificadores; não consulta bases externas.'
                      }
                      erro={erros.cpfSolicitante}
                    >
                      <Input
                        id={idCampo('cpfSolicitante')}
                        {...atributosErroCampo('cpfSolicitante', true)}
                        required
                        autoComplete="off"
                        inputMode="numeric"
                        value={estado.cpfSolicitante}
                        placeholder="000.000.000-00"
                        onChange={(e) =>
                          atualizarCampo('cpfSolicitante', formatarCpf(e.target.value))
                        }
                      />
                    </Field>
                  )}

                  <Field
                    label="Telefone / WhatsApp *"
                    htmlFor={idCampo('telefoneSolicitante')}
                    erro={erros.telefoneSolicitante}
                  >
                    <Input
                      id={idCampo('telefoneSolicitante')}
                      {...atributosErroCampo('telefoneSolicitante')}
                      required
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      value={estado.telefoneSolicitante}
                      maxLength={LIMITES_FORMULARIO_EXTERNO.telefone.max}
                      placeholder="(79) 99999-0000"
                      onChange={(e) =>
                        atualizarCampo('telefoneSolicitante', formatarTelefone(e.target.value))
                      }
                    />
                  </Field>
                </div>

                <Field
                  label="E-mail *"
                  htmlFor={idCampo('emailSolicitante')}
                  erro={erros.emailSolicitante}
                >
                  <Input
                    id={idCampo('emailSolicitante')}
                    {...atributosErroCampo('emailSolicitante')}
                    required
                    type="email"
                    autoComplete="email"
                    value={estado.emailSolicitante}
                    maxLength={LIMITES_FORMULARIO_EXTERNO.email.max}
                    placeholder="nome@exemplo.com"
                    onChange={(e) => atualizarCampo('emailSolicitante', e.target.value)}
                  />
                </Field>
              </div>

              <div className="mt-6 flex justify-end border-t border-divider pt-4">
                <Button type="submit" variant="primary" className="w-full sm:w-auto">
                  Continuar
                  <ArrowRight size={16} aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}

          {/* ===================== ETAPA 2: FALECIDO E LOCAL ===================== */}
          {etapa === 2 && (
            <div>
              <div className="mb-5 border-b border-divider pb-4">
                <h2 className="font-display text-lg font-extrabold tracking-tight text-text sm:text-[1.3125rem]">
                  Falecido e local da ocorrência
                </h2>
                <p className="mt-1 text-[0.8125rem] leading-relaxed text-text-muted">
                  Identifique o falecido e informe o endereço onde ocorreu o óbito.
                </p>
              </div>

              <div className="mb-5">
                <p className="mb-3 font-display text-[0.6875rem] font-bold tracking-wider text-text-muted uppercase">
                  Identificação do falecido
                </p>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field
                    label="Nome do falecido *"
                    htmlFor={idCampo('nomeFalecido')}
                    erro={erros.nomeFalecido}
                  >
                    <Input
                      id={idCampo('nomeFalecido')}
                      {...atributosErroCampo('nomeFalecido')}
                      required
                      value={estado.nomeFalecido}
                      maxLength={LIMITES_FORMULARIO_EXTERNO.nomeFalecido.max}
                      placeholder="Nome completo"
                      onChange={(e) => atualizarCampo('nomeFalecido', e.target.value)}
                    />
                  </Field>

                  <Field
                    label="Documento do falecido (opcional)"
                    htmlFor={idCampo('documentoFalecido')}
                    erro={erros.documentoFalecido}
                  >
                    <Input
                      id={idCampo('documentoFalecido')}
                      {...atributosErroCampo('documentoFalecido')}
                      value={estado.documentoFalecido}
                      maxLength={LIMITES_FORMULARIO_EXTERNO.documentoFalecido.max}
                      placeholder="CPF, RG ou prontuário"
                      onChange={(e) => atualizarCampo('documentoFalecido', e.target.value)}
                    />
                  </Field>
                </div>
              </div>

              <div className="my-5 h-px bg-divider" aria-hidden="true" />

              <div>
                <p className="mb-3 font-display text-[0.6875rem] font-bold tracking-wider text-text-muted uppercase">
                  Localização e endereço
                </p>
                <div className="flex flex-col gap-4">
                  <SeletorLocalMapa
                    id={idCampo('localOcorrencia')}
                    label="Endereço da ocorrência"
                    placeholder="Rua, avenida, bairro e município (ou busque por CEP)"
                    valor={estado.localOcorrencia}
                    coordenadas={estado.coordenadas}
                    onChange={alterarLocalMapa}
                    operacao="SVO"
                    modoPublico
                    exibicaoMapa="aberto"
                    maxLength={LIMITES_FORMULARIO_EXTERNO.endereco.max}
                    obrigatorio
                    erro={erros.localOcorrencia}
                    dica="Você pode buscar por CEP/mapa ou digitar o endereço manualmente."
                  />

                  {foraDeSergipe && (
                    <Alert tone="info" title="Local fora de Sergipe">
                      O ponto selecionado está fora da área padrão de Sergipe. Você ainda pode
                      enviar a solicitação normalmente; o atendimento dependerá de análise da equipe
                      do SVO.
                    </Alert>
                  )}

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="flex flex-col gap-2">
                      <Field
                        label={estado.semNumeroImovel ? 'Número do imóvel' : 'Número do imóvel *'}
                        htmlFor={idCampo('numeroImovel')}
                        erro={erros.numeroImovel}
                      >
                        <Input
                          id={idCampo('numeroImovel')}
                          {...atributosErroCampo('numeroImovel')}
                          required={!estado.semNumeroImovel}
                          value={estado.numeroImovel}
                          disabled={estado.semNumeroImovel}
                          maxLength={LIMITES_FORMULARIO_EXTERNO.numeroImovel.max}
                          placeholder={estado.semNumeroImovel ? 'Sem número (S/N)' : 'Ex.: 142'}
                          onChange={(e) => atualizarCampo('numeroImovel', e.target.value)}
                        />
                      </Field>
                      <Checkbox
                        id={idCampo('semNumeroImovel')}
                        checked={estado.semNumeroImovel}
                        onChange={(e) => alterarSemNumero(e.target.checked)}
                      >
                        Imóvel sem número (S/N)
                      </Checkbox>
                    </div>

                    <Field
                      label="Complemento (opcional)"
                      htmlFor={idCampo('complementoOcorrencia')}
                      erro={erros.complementoOcorrencia}
                    >
                      <Input
                        id={idCampo('complementoOcorrencia')}
                        {...atributosErroCampo('complementoOcorrencia')}
                        value={estado.complementoOcorrencia}
                        maxLength={LIMITES_FORMULARIO_EXTERNO.complemento.max}
                        placeholder="Apto, bloco, casa dos fundos"
                        onChange={(e) => atualizarCampo('complementoOcorrencia', e.target.value)}
                      />
                    </Field>
                  </div>

                  <Field
                    label="Ponto de referência (opcional)"
                    htmlFor={idCampo('pontoReferencia')}
                    erro={erros.pontoReferencia}
                  >
                    <Input
                      id={idCampo('pontoReferencia')}
                      {...atributosErroCampo('pontoReferencia')}
                      value={estado.pontoReferencia}
                      maxLength={LIMITES_FORMULARIO_EXTERNO.pontoReferencia.max}
                      placeholder="Próximo à praça, escola ou posto de saúde"
                      onChange={(e) => atualizarCampo('pontoReferencia', e.target.value)}
                    />
                  </Field>
                </div>
              </div>

              <div className="mt-6 flex items-center justify-between gap-3 border-t border-divider pt-4">
                <Button type="button" variant="outline" onClick={voltarEtapa}>
                  <ArrowLeft size={16} aria-hidden="true" />
                  Voltar
                </Button>
                <Button type="submit" variant="primary" className="flex-1 sm:flex-none">
                  Continuar
                  <ArrowRight size={16} aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}

          {/* ===================== ETAPA 3: OCORRÊNCIA E ENVIO ===================== */}
          {etapa === 3 && (
            <div>
              <div className="mb-5 border-b border-divider pb-4">
                <h2 className="font-display text-lg font-extrabold tracking-tight text-text sm:text-[1.3125rem]">
                  Detalhes da ocorrência e envio
                </h2>
                <p className="mt-1 text-[0.8125rem] leading-relaxed text-text-muted">
                  Descreva a ocorrência, confirme a ciência do aviso de privacidade e finalize o
                  envio.
                </p>
              </div>

              <div className="flex flex-col gap-4">
                <Field
                  label="Data e hora da ocorrência *"
                  htmlFor={idCampo('dataHoraOcorrencia')}
                  descricao="Informe a data e hora aproximadas (não pode estar no futuro)."
                  erro={erros.dataHoraOcorrencia}
                >
                  <Input
                    id={idCampo('dataHoraOcorrencia')}
                    {...atributosErroCampo('dataHoraOcorrencia', true)}
                    required
                    type="datetime-local"
                    max={dataHoraMaximaLocal()}
                    value={estado.dataHoraOcorrencia}
                    onChange={(e) => atualizarCampo('dataHoraOcorrencia', e.target.value)}
                  />
                </Field>

                <Field
                  label="Descrição da ocorrência *"
                  htmlFor={idCampo('descricaoOcorrencia')}
                  erro={erros.descricaoOcorrencia}
                >
                  <Textarea
                    id={idCampo('descricaoOcorrencia')}
                    {...atributosErroCampo('descricaoOcorrencia')}
                    required
                    rows={4}
                    maxLength={LIMITES_FORMULARIO_EXTERNO.descricao.max}
                    value={estado.descricaoOcorrencia}
                    placeholder="Descreva brevemente o ocorrido e condições de acesso ao local."
                    onChange={(e) => atualizarCampo('descricaoOcorrencia', e.target.value)}
                  />
                </Field>

                <Field
                  label="Informações médicas relevantes (opcional)"
                  htmlFor={idCampo('informacoesMedicas')}
                  erro={erros.informacoesMedicas}
                >
                  <Textarea
                    id={idCampo('informacoesMedicas')}
                    {...atributosErroCampo('informacoesMedicas')}
                    rows={3}
                    maxLength={LIMITES_FORMULARIO_EXTERNO.informacoesMedicas.max}
                    value={estado.informacoesMedicas}
                    placeholder="Doenças infectocontagiosas conhecidas, óbito em hospital ou domicílio, etc."
                    onChange={(e) => atualizarCampo('informacoesMedicas', e.target.value)}
                  />
                </Field>
              </div>

              <div className="my-5 h-px bg-divider" aria-hidden="true" />

              <div className="flex flex-col gap-4">
                <Alert tone="info">
                  <span className="inline-flex items-start gap-2">
                    <Info size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                    <span>
                      <strong>Atendimento 24h sujeito a triagem:</strong> o envio gera um protocolo
                      de recebimento, mas não significa saída imediata de equipe. Ocorrências fora
                      de Sergipe passam por análise específica.
                    </span>
                  </span>
                </Alert>

                <div className="rounded-lg border border-divider bg-surface-alt p-3.5 text-xs leading-relaxed text-text-secondary">
                  <p className="font-semibold text-text-strong">
                    Resumo do Aviso de Privacidade ({VERSAO_AVISO_PRIVACIDADE})
                  </p>
                  <p className="mt-1">
                    Os dados de identificação (nome, CPF do solicitante/representante ou CNPJ da
                    instituição), contato, localização, identificação do falecido e informações
                    médicas opcionais são tratados pela FSPH exclusivamente para triagem e execução
                    do atendimento do SVO (LGPD arts. 6º, 7º, 11 e 46).
                  </p>
                  <p className="mt-1">
                    Documentos são exibidos mascarados por padrão na triagem, com acesso completo e
                    leitura de informações médicas restritos à equipe autorizada sob auditoria. Os
                    dados pessoais passam por descarte/anonimização após 12 meses do encerramento
                    operacional, salvo obrigação ou preservação legal. Esta ciência é informativa e
                    não substitui a base legal institucional.
                  </p>
                </div>

                <div>
                  <Checkbox
                    id={idCampo('cienciaAvisoPrivacidade')}
                    {...atributosErroCampo('cienciaAvisoPrivacidade')}
                    checked={estado.cienciaAvisoPrivacidade}
                    onChange={(e) => atualizarCampo('cienciaAvisoPrivacidade', e.target.checked)}
                  >
                    {`Declaro ciência do Aviso de Privacidade (${VERSAO_AVISO_PRIVACIDADE}) da FSPH sobre o tratamento dos dados informados para triagem e atendimento do SVO.`}
                  </Checkbox>
                  {erros.cienciaAvisoPrivacidade && (
                    <p id={`${idCampo('cienciaAvisoPrivacidade')}-erro`} role="alert" className="mt-1.5 text-xs font-medium text-danger">
                      {erros.cienciaAvisoPrivacidade}
                    </p>
                  )}
                </div>
              </div>

              <div className="mt-6 flex items-center justify-between gap-3 border-t border-divider pt-4">
                <Button type="button" variant="outline" disabled={enviando} onClick={voltarEtapa}>
                  <ArrowLeft size={16} aria-hidden="true" />
                  Voltar
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={
                    envioBloqueado ||
                    tentativaPendente?.estado === 'janela_expirada' ||
                    tentativaPendente?.estado === 'conflito'
                  }
                  className="flex-1 sm:flex-none"
                >
                  {enviando ? (
                    <>
                      <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                      {tentativaPendente ? 'Verificando…' : 'Enviando…'}
                    </>
                  ) : esperaSegundos > 0 ? (
                    `Aguarde ${esperaSegundos}s`
                  ) : tentativaPendente?.estado === 'incerta' ? (
                    'Verificar envio'
                  ) : tentativaPendente?.estado === 'recuperacao_nao_confirmada' ? (
                    'Reenviar esta mesma tentativa'
                  ) : tentativaPendente ? (
                    'Resolução pendente'
                  ) : (
                    'Enviar solicitação SVO'
                  )}
                </Button>
              </div>
            </div>
          )}
        </form>
      </Card>
    </section>
  );
}
