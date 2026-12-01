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
  CredenciaisTentativa,
  ErrosFormularioExterno,
  EstadoFormularioExterno,
  EtapaFormulario,
} from './solicitacaoExternaForm';

const ESPERA_PADRAO_SEGUNDOS = 30;
const PRAZO_ENVIO_MS = 25_000;

const ETAPAS: ReadonlyArray<{ numero: EtapaFormulario; rotulo: string }> = [
  { numero: 1, rotulo: 'Solicitante' },
  { numero: 2, rotulo: 'Falecido e Local' },
  { numero: 3, rotulo: 'Ocorrência' },
];

interface FalhaEnvio {
  tipo:
    'ambigua' | 'validacao' | 'fluxoInterno' | 'conflito' | 'limite' | 'indisponivel' | 'sessao';
  mensagem: string;
  destinoInterno?: string;
}

/**
 * Formulário público de solicitação de atendimento SVO em 3 etapas, sem exigência de login.
 *
 * Regras de segurança e resiliência:
 * - nenhum dado pessoal ou credencial é salvo em localStorage, sessionStorage, URL ou cache;
 * - cada intenção de envio gera chave de idempotência + prova CSPRNG mantidas apenas em memória;
 * - em falha ambígua (rede/timeout/5xx), permite retomar com a mesma chave e prova sem duplicar;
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

  const enviandoRef = useRef(false);
  const controleRef = useRef<AbortController | null>(null);
  const prazoRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tentativaRef = useRef<CredenciaisTentativa | null>(null);

  const idCampo = (campo: CampoFormularioExterno) => `${idBase}-${campo}`;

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

  function atualizarCampo<K extends CampoFormularioExterno>(
    campo: K,
    valor: EstadoFormularioExterno[K],
  ) {
    // Qualquer alteração no conteúdo invalida eventual tentativa ambígua anterior,
    // evitando conflito de idempotência com payload divergente.
    tentativaRef.current = null;
    setEstado((anterior) => ({ ...anterior, [campo]: valor }));
    setErros((anterior) => {
      if (!anterior[campo]) return anterior;
      const proximo = { ...anterior };
      delete proximo[campo];
      return proximo;
    });
    if (falhaEnvio) setFalhaEnvio(null);
  }

  function alterarTipoSolicitante(tipo: TipoSolicitanteExterno) {
    tentativaRef.current = null;
    setEstado((anterior) => ({
      ...anterior,
      tipoSolicitante: tipo,
      nomeInstituicao: tipo === 'PESSOA_FISICA' ? '' : anterior.nomeInstituicao,
    }));
    setErros((anterior) => {
      const proximo = { ...anterior };
      delete proximo.tipoSolicitante;
      if (tipo === 'PESSOA_FISICA') delete proximo.nomeInstituicao;
      return proximo;
    });
    if (falhaEnvio) setFalhaEnvio(null);
  }

  function alterarLocalMapa(valor: string, coordenadas: CoordenadaMapa | null) {
    tentativaRef.current = null;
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
    if (falhaEnvio) setFalhaEnvio(null);
  }

  function alterarSemNumero(marcado: boolean) {
    tentativaRef.current = null;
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
    if (falhaEnvio) setFalhaEnvio(null);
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

  function obterCredenciaisParaEnvio(reutilizarTentativa: boolean): CredenciaisTentativa {
    const atual = tentativaRef.current;
    const dentroDaJanela = atual !== null && Date.now() - atual.criadaEmMs < JANELA_RECUPERACAO_MS;
    if (reutilizarTentativa && atual && dentroDaJanela) {
      return atual;
    }
    const novas = gerarCredenciaisTentativa();
    tentativaRef.current = novas;
    return novas;
  }

  async function enviarSolicitacao(reutilizarTentativa = false) {
    if (enviandoRef.current || bloqueadoParaEnvio || esperaSegundos > 0 || !online) return;

    const { erros: errosValidacao, primeiraEtapaComErro } = validarFormularioCompleto(estado);
    if (primeiraEtapaComErro !== null) {
      setErros(errosValidacao);
      setEtapa(primeiraEtapaComErro);
      focarPrimeiroErro(errosValidacao);
      return;
    }

    const credenciais = obterCredenciaisParaEnvio(reutilizarTentativa);
    const payload = montarPayloadSolicitacaoExterna(estado);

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
      const resultado = await solicitacaoExternaApi.criar(payload, {
        chaveIdempotencia: credenciais.chaveIdempotencia,
        provaTentativa: credenciais.provaTentativa,
        signal: controle.signal,
      });
      tentativaRef.current = null;
      setComprovante(resultado);
    } catch (erro: unknown) {
      if (expirouPorPrazo) {
        setFalhaEnvio({
          tipo: 'ambigua',
          mensagem:
            'A resposta demorou mais que o esperado. Como o servidor pode já ter registrado o chamado, clique em "Verificar envio" para confirmar sem duplicar.',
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
              'Muitas tentativas em sequência. Aguarde a contagem antes de tentar novamente.',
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
          tentativaRef.current = null;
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
          tentativaRef.current = null;
          setFalhaEnvio({
            tipo: 'sessao',
            mensagem: erro.mensagemCompleta,
          });
          return;
        }

        if (erro.status === 409) {
          tentativaRef.current = null;
          setFalhaEnvio({
            tipo: 'conflito',
            mensagem:
              'Os dados diferem de uma tentativa anterior em andamento. Confira as informações e envie novamente.',
          });
          return;
        }

        if (erro.status === 400) {
          tentativaRef.current = null;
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

        if (erro.status === 0 || erro.status >= 500) {
          setFalhaEnvio({
            tipo: 'ambigua',
            mensagem:
              'Não foi possível confirmar se o chamado foi gravado devido a uma instabilidade na conexão ou no servidor. Clique em "Verificar envio" para retomar com segurança, sem duplicar.',
          });
          return;
        }
      }

      setFalhaEnvio({
        tipo: 'ambigua',
        mensagem:
          'Ocorreu uma falha inesperada ao enviar. Clique em "Verificar envio" para confirmar se o registro já foi concluído.',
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
    void enviarSolicitacao(false);
  }

  function reiniciarParaNovaSolicitacao() {
    tentativaRef.current = null;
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
                      ativa && 'border-primary bg-primary text-white ring-4 ring-primary/15',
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
                Você está offline. Reconecte-se para enviar a solicitação — seus dados preenchidos
                continuam nesta tela.
              </Alert>
            </div>
          )}

          {falhaEnvio && (
            <div className="mb-4">
              <Alert
                tone={falhaEnvio.tipo === 'fluxoInterno' ? 'info' : 'warning'}
                title={
                  falhaEnvio.tipo === 'ambigua'
                    ? 'Confirmação de envio pendente'
                    : falhaEnvio.tipo === 'fluxoInterno'
                      ? 'Utilize o fluxo interno do SVO'
                      : 'Não foi possível concluir o envio'
                }
              >
                <div className="flex flex-col gap-2.5">
                  <p>{falhaEnvio.mensagem}</p>
                  {falhaEnvio.tipo === 'ambigua' && (
                    <div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={envioBloqueado}
                        onClick={() => void enviarSolicitacao(true)}
                      >
                        <RefreshCw size={14} aria-hidden="true" />
                        Verificar envio
                      </Button>
                    </div>
                  )}
                  {falhaEnvio.tipo === 'fluxoInterno' && falhaEnvio.destinoInterno && (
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
                  <Field
                    label="Nome da instituição *"
                    htmlFor={idCampo('nomeInstituicao')}
                    erro={erros.nomeInstituicao}
                  >
                    <Input
                      id={idCampo('nomeInstituicao')}
                      required
                      value={estado.nomeInstituicao}
                      maxLength={LIMITES_FORMULARIO_EXTERNO.nomeInstituicao.max}
                      placeholder="Ex.: Hospital de Urgência de Sergipe"
                      onChange={(e) => atualizarCampo('nomeInstituicao', e.target.value)}
                    />
                  </Field>
                )}

                <Field
                  label="Nome completo *"
                  htmlFor={idCampo('nomeSolicitante')}
                  erro={erros.nomeSolicitante}
                >
                  <Input
                    id={idCampo('nomeSolicitante')}
                    required
                    autoComplete="name"
                    value={estado.nomeSolicitante}
                    maxLength={LIMITES_FORMULARIO_EXTERNO.nomeSolicitante.max}
                    placeholder="Nome de quem está solicitando"
                    onChange={(e) => atualizarCampo('nomeSolicitante', e.target.value)}
                  />
                </Field>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field
                    label="CPF *"
                    htmlFor={idCampo('cpfSolicitante')}
                    erro={erros.cpfSolicitante}
                  >
                    <Input
                      id={idCampo('cpfSolicitante')}
                      required
                      inputMode="numeric"
                      value={estado.cpfSolicitante}
                      maxLength={14}
                      placeholder="000.000.000-00"
                      onChange={(e) =>
                        atualizarCampo('cpfSolicitante', formatarCpf(e.target.value))
                      }
                    />
                  </Field>

                  <Field
                    label="Telefone / WhatsApp *"
                    htmlFor={idCampo('telefoneSolicitante')}
                    erro={erros.telefoneSolicitante}
                  >
                    <Input
                      id={idCampo('telefoneSolicitante')}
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
                      required
                      value={estado.nomeFalecido}
                      maxLength={LIMITES_FORMULARIO_EXTERNO.nomeFalecido.max}
                      placeholder="Nome completo"
                      onChange={(e) => atualizarCampo('nomeFalecido', e.target.value)}
                    />
                  </Field>

                  <Field
                    label="Documento (opcional)"
                    htmlFor={idCampo('documentoFalecido')}
                    erro={erros.documentoFalecido}
                  >
                    <Input
                      id={idCampo('documentoFalecido')}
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

                <div>
                  <Checkbox
                    id={idCampo('cienciaAvisoPrivacidade')}
                    checked={estado.cienciaAvisoPrivacidade}
                    onChange={(e) => atualizarCampo('cienciaAvisoPrivacidade', e.target.checked)}
                  >
                    {`Declaro ciência do Aviso de Privacidade (${VERSAO_AVISO_PRIVACIDADE}) da FSPH sobre o tratamento dos dados informados para triagem e atendimento do SVO.`}
                  </Checkbox>
                  {erros.cienciaAvisoPrivacidade && (
                    <p role="alert" className="mt-1.5 text-xs font-medium text-danger">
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
                  disabled={envioBloqueado}
                  className="flex-1 sm:flex-none"
                >
                  {enviando ? (
                    <>
                      <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                      Enviando…
                    </>
                  ) : esperaSegundos > 0 ? (
                    `Aguarde ${esperaSegundos}s`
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
