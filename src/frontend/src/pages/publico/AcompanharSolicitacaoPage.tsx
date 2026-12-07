import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Check, Copy, Eye, EyeOff, KeyRound } from 'lucide-react'
import { Alert, Badge, Button, Card, Field, Input } from '../../components/ui'
import type { BadgeTone } from '../../components/ui'
import { useOnlineStatus } from '../../hooks/useOnlineStatus'
import { ApiError, CODIGO_CANCELADO } from '../../services/api/http'
import {
  solicitacaoExternaApi,
  type ConsultaPublica,
  type EstadoPublico,
  type ResultadoRecuperacaoAcessoExterna,
} from '../../services/api/solicitacaoExternaApi'
import { correcaoExternaApi, mesmoProtocolo } from '../../services/api/correcaoExternaApi'
import { comPrazoAcompanhamento, esperaAposLimite, ESPERA_PADRAO_SEGUNDOS } from './requisicaoAcompanhamento'
import { AcoesSolicitacaoExterna } from './AcoesSolicitacaoExterna'

/**
 * Acompanhamento público por protocolo + segredo (credencial do backend) (SCRUM-250 / SCRUM-267), sem login.
 *
 * Regras desta tela:
 * - o segredo só existe na memória desta tela: nada de URL, localStorage, sessionStorage ou cache;
 * - só mostra os campos públicos da consulta (nunca motorista, equipe, veículo, GPS ou detalhes internos);
 * - erro de credencial é sempre genérico (não revela se o protocolo existe);
 * - resposta de uma consulta antiga nunca aparece depois que o protocolo ou o segredo mudaram.
 */

/** Textos e cores dos sete estados públicos definidos pelo backend (SCRUM-266). */
const APRESENTACAO: Record<EstadoPublico, { rotulo: string; tom: BadgeTone; explicacao: string }> = {
  RECEBIDA: { rotulo: 'Recebida', tom: 'info', explicacao: 'Recebemos o seu chamado e ele aguarda análise.' },
  EM_ANALISE: { rotulo: 'Em análise', tom: 'warning', explicacao: 'A equipe está analisando as informações enviadas.' },
  CONFIRMADA: { rotulo: 'Confirmada', tom: 'success', explicacao: 'O chamado foi confirmado e será encaminhado para atendimento.' },
  EM_ANDAMENTO: { rotulo: 'Em andamento', tom: 'info', explicacao: 'O atendimento está em andamento.' },
  CONCLUIDA: { rotulo: 'Concluída', tom: 'success', explicacao: 'O atendimento foi concluído.' },
  NAO_ACOLHIDA: { rotulo: 'Não acolhida', tom: 'danger', explicacao: 'O chamado não pôde ser acolhido.' },
  CANCELADA: { rotulo: 'Cancelada', tom: 'neutral', explicacao: 'O chamado foi cancelado.' },
}

// Mensagem única: o backend não diz se o protocolo não existe, se a credencial está errada, expirou ou foi revogada.
const MENSAGEM_CREDENCIAL =
  'Não foi possível consultar com os dados informados. Confira o protocolo e o segredo e tente novamente. Se o prazo de consulta tiver terminado, procure a FSPH informando o número do protocolo.'

const MENSAGEM_RECUPERACAO_INVALIDA =
  'Não foi possível concluir a recuperação com os dados informados. Confira o código de recuperação e o contato cadastrado ou solicite um novo código ao atendimento da FSPH.'

interface Falha {
  tipo: 'preenchimento' | 'credencial' | 'limite' | 'indisponivel'
  mensagem: string
  esperaSegundos?: number
}

function classificarFalha(erro: unknown, mensagemGenerica = MENSAGEM_CREDENCIAL): Falha {
  if (erro instanceof ApiError) {
    if (erro.status === 429) {
      return {
        tipo: 'limite',
        mensagem: 'Muitas tentativas. Aguarde um pouco antes de tentar de novo.',
        esperaSegundos: esperaAposLimite(erro),
      }
    }
    if (erro.status === 404 && erro.codigo === 'RECURSO_DESATIVADO') {
      return { tipo: 'indisponivel', mensagem: 'O acompanhamento público está desativado no momento.' }
    }
    if ([400, 401, 403, 404, 410].includes(erro.status)) return { tipo: 'credencial', mensagem: mensagemGenerica }
    if (erro.codigo === 'PRAZO_ACOMPANHAMENTO') {
      return { tipo: 'indisponivel', mensagem: 'A operação demorou demais. Tente novamente.' }
    }
    if (erro.status === 0) {
      return { tipo: 'indisponivel', mensagem: 'Não foi possível conectar. Verifique sua conexão e tente novamente.' }
    }
  }
  return { tipo: 'indisponivel', mensagem: 'O serviço está indisponível no momento. Tente novamente em instantes.' }
}

function formatarDataHora(iso: string | null): string | null {
  if (!iso) return null
  const data = new Date(iso)
  if (Number.isNaN(data.getTime())) return null
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(data)
}

export default function AcompanharSolicitacaoPage() {
  const idTitulo = useId()
  const idProtocolo = useId()
  const idSegredo = useId()
  const idFalha = useId()
  const idCodigoRecuperacao = useId()
  const idContatoRecuperacao = useId()
  const idFalhaRecuperacao = useId()
  const online = useOnlineStatus()

  const [protocolo, setProtocolo] = useState('')
  const [segredo, setSegredo] = useState('')
  const [mostrarSegredo, setMostrarSegredo] = useState(false)
  const [consultando, setConsultando] = useState(false)
  const [contexto, setContexto] = useState(0)
  const [gravando, setGravando] = useState(false)
  const [precisaRevalidar, setPrecisaRevalidar] = useState(false)
  const [resultado, setResultado] = useState<ConsultaPublica | null>(null)
  const [falha, setFalha] = useState<Falha | null>(null)
  const [esperaSegundos, setEsperaSegundos] = useState(0)

  // Recuperação assistida de acesso (SCRUM-322): código e novo segredo existem apenas em memória.
  const [painelRecuperacaoAberto, setPainelRecuperacaoAberto] = useState(false)
  const [codigoRecuperacao, setCodigoRecuperacao] = useState('')
  const [mostrarCodigoRecuperacao, setMostrarCodigoRecuperacao] = useState(false)
  const [contatoConfirmacao, setContatoConfirmacao] = useState('')
  const [recuperandoAcesso, setRecuperandoAcesso] = useState(false)
  const [falhaRecuperacao, setFalhaRecuperacao] = useState<Falha | null>(null)
  const [acessoRecuperado, setAcessoRecuperado] = useState<ResultadoRecuperacaoAcessoExterna | null>(null)
  const [copiadoCampo, setCopiadoCampo] = useState<'protocolo' | 'credencial' | null>(null)

  const faltaProtocolo = falha?.tipo === 'preenchimento' && !protocolo.trim()
  const faltaSegredo = falha?.tipo === 'preenchimento' && !segredo

  useEffect(() => {
    if (falha?.tipo === 'preenchimento') {
      document.getElementById(faltaProtocolo ? idProtocolo : idSegredo)?.focus()
    }
  }, [falha, faltaProtocolo, idProtocolo, idSegredo])

  /** Número da consulta "valida" no momento; respostas de números antigos são ignoradas. */
  const numeroAtualRef = useRef(0)
  const numeroRecuperacaoRef = useRef(0)
  const controleRef = useRef<AbortController | null>(null)
  const mutacaoRef = useRef<AbortController | null>(null)
  const recuperacaoControleRef = useRef<AbortController | null>(null)
  const atualizarRef = useRef<HTMLButtonElement>(null)

  useEffect(
    () => () => {
      // Ao sair da tela: cancela a consulta e descarta qualquer resposta pendente.
      controleRef.current?.abort()
      controleRef.current = null
      mutacaoRef.current?.abort()
      mutacaoRef.current = null
      recuperacaoControleRef.current?.abort()
      recuperacaoControleRef.current = null
    },
    [],
  )

  useEffect(() => {
    if (esperaSegundos <= 0) return
    const temporizador = setTimeout(() => setEsperaSegundos((s) => s - 1), 1000)
    return () => clearTimeout(temporizador)
  }, [esperaSegundos])

  /** Descarta consulta em andamento e o que está na tela (dados de outra credencial não podem ficar). */
  function invalidarConsulta() {
    setContexto(++numeroAtualRef.current)
    controleRef.current?.abort()
    controleRef.current = null
    mutacaoRef.current?.abort()
    mutacaoRef.current = null
    setGravando(false)
    setPrecisaRevalidar(false)
    setConsultando(false)
    setResultado(null)
    setFalha(null)
  }

  function aoAlterarProtocolo(valor: string) {
    invalidarConsulta()
    setProtocolo(valor)
  }

  function aoAlterarSegredo(valor: string) {
    invalidarConsulta()
    setSegredo(valor)
  }

  function limparRecuperacao(fecharPainel = false) {
    ++numeroRecuperacaoRef.current
    recuperacaoControleRef.current?.abort()
    recuperacaoControleRef.current = null
    setRecuperandoAcesso(false)
    setCodigoRecuperacao('')
    setMostrarCodigoRecuperacao(false)
    setContatoConfirmacao('')
    setFalhaRecuperacao(null)
    setAcessoRecuperado(null)
    setCopiadoCampo(null)
    if (fecharPainel) setPainelRecuperacaoAberto(false)
  }

  function novaConsulta() {
    invalidarConsulta()
    limparRecuperacao(true)
    setProtocolo('')
    setSegredo('')
    setMostrarSegredo(false)
    setEsperaSegundos(0)
  }

  async function copiarTexto(campo: 'protocolo' | 'credencial', valor: string) {
    try {
      await navigator.clipboard?.writeText(valor)
      setCopiadoCampo(campo)
      setTimeout(() => setCopiadoCampo((atual) => (atual === campo ? null : atual)), 2000)
    } catch {
      // Clipboard opcional; o usuário ainda pode selecionar e copiar manualmente.
    }
  }

  async function recuperarAcesso(evento: FormEvent) {
    evento.preventDefault()
    if (recuperacaoControleRef.current || esperaSegundos > 0 || !online || !navigator.onLine) return

    const codigoLimpo = codigoRecuperacao.trim()
    const contatoLimpo = contatoConfirmacao.trim()
    if (!codigoLimpo || !contatoLimpo) {
      setFalhaRecuperacao({
        tipo: 'preenchimento',
        mensagem: 'Informe o código de recuperação e o e-mail ou telefone cadastrado na solicitação.',
      })
      return
    }
    if (/[\u0000-\u001f\u007f]/.test(codigoLimpo) || /[\u0000-\u001f\u007f]/.test(contatoLimpo)) {
      setFalhaRecuperacao({
        tipo: 'preenchimento',
        mensagem: 'Os campos informados contêm caracteres inválidos.',
      })
      return
    }

    const numero = ++numeroRecuperacaoRef.current
    const controle = new AbortController()
    recuperacaoControleRef.current = controle
    setRecuperandoAcesso(true)
    setFalhaRecuperacao(null)
    setAcessoRecuperado(null)
    const vigente = () => numeroRecuperacaoRef.current === numero && recuperacaoControleRef.current === controle

    try {
      const resposta = await comPrazoAcompanhamento(controle, () =>
        solicitacaoExternaApi.recuperarAcesso(codigoLimpo, contatoLimpo, controle.signal),
      )
      if (!vigente()) return
      setCodigoRecuperacao('')
      setMostrarCodigoRecuperacao(false)
      setContatoConfirmacao('')
      setAcessoRecuperado(resposta)
    } catch (erro) {
      if (!vigente() || (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO)) return
      const classificada = classificarFalha(erro, MENSAGEM_RECUPERACAO_INVALIDA)
      if (classificada.tipo === 'credencial') {
        setCodigoRecuperacao('')
        setMostrarCodigoRecuperacao(false)
      }
      if (classificada.tipo === 'limite') {
        setEsperaSegundos(classificada.esperaSegundos ?? ESPERA_PADRAO_SEGUNDOS)
      }
      setFalhaRecuperacao(classificada)
    } finally {
      if (vigente()) {
        recuperacaoControleRef.current = null
        setRecuperandoAcesso(false)
      }
    }
  }

  function usarAcessoRecuperado() {
    if (!acessoRecuperado) return
    const { protocolo: novoProtocolo, credencial: novaCredencial } = acessoRecuperado
    invalidarConsulta()
    limparRecuperacao(true)
    setProtocolo(novoProtocolo)
    setSegredo(novaCredencial)
    setMostrarSegredo(false)
    document.getElementById(idProtocolo)?.focus()
  }

  function credencialRecusada() {
    invalidarConsulta()
    setSegredo('')
    setMostrarSegredo(false)
    setFalha({ tipo: 'credencial', mensagem: MENSAGEM_CREDENCIAL })
    document.getElementById(idSegredo)?.focus()
  }

  function ocuparMutacao(controle: AbortController): boolean {
    if (numeroAtualRef.current !== contexto || mutacaoRef.current || controleRef.current || precisaRevalidar ||
        !online || !navigator.onLine || esperaSegundos > 0) return false
    mutacaoRef.current = controle
    setGravando(true)
    return true
  }

  function liberarMutacao(controle: AbortController) {
    if (numeroAtualRef.current !== contexto || mutacaoRef.current !== controle) return
    mutacaoRef.current = null
    setGravando(false)
  }

  async function consultar(dono?: AbortController): Promise<boolean> {
    if (numeroAtualRef.current !== contexto || controleRef.current ||
        (mutacaoRef.current && mutacaoRef.current !== dono) || esperaSegundos > 0 ||
        !online || !navigator.onLine) {
      if (dono && mutacaoRef.current === dono) setPrecisaRevalidar(true)
      return false
    }
    const protocoloLimpo = protocolo.trim()
    if (!protocoloLimpo || !segredo) {
      setResultado(null)
      setFalha({ tipo: 'preenchimento', mensagem: 'Informe o protocolo e o segredo para consultar.' })
      return false
    }

    const controle = new AbortController()
    controleRef.current = controle
    setConsultando(true)
    setPrecisaRevalidar(true)
    setFalha(null)
    const vigente = () => numeroAtualRef.current === contexto && controleRef.current === controle

    try {
      const consulta: ConsultaPublica = await comPrazoAcompanhamento(controle, () => correcaoExternaApi.consultar(protocoloLimpo, segredo, controle.signal))
      if (!vigente()) return false
      if (!mesmoProtocolo(protocoloLimpo, consulta.protocolo)) {
        throw new ApiError('Resposta pública inválida.', 502)
      }
      if (consulta.acoes && resultado?.acoes && consulta.acoes.versao < resultado.acoes.versao) {
        throw new ApiError('Resposta pública desatualizada.', 502)
      }
      if (dono && !consulta.acoes) liberarMutacao(dono)
      setResultado(consulta)
      setPrecisaRevalidar(false)
      return true
    } catch (erro) {
      if (!vigente() || (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO)) return false
      const classificada = classificarFalha(erro)
      if (classificada.tipo === 'credencial') credencialRecusada()
      else {
        setFalha(classificada)
        if (classificada.tipo === 'limite') setEsperaSegundos(classificada.esperaSegundos ?? ESPERA_PADRAO_SEGUNDOS)
      }
      return false
    } finally {
      if (vigente()) {
        controleRef.current = null
        setConsultando(false)
      }
    }
  }

  function aoEnviar(evento: FormEvent) {
    evento.preventDefault()
    void consultar()
  }

  const apresentacao = resultado ? APRESENTACAO[resultado.estado] : null
  const atualizadoEm = formatarDataHora(resultado?.atualizadoEm ?? null)
  const expiraEm = formatarDataHora(resultado?.expiraEm ?? null)
  const botaoDesativado = consultando || gravando || esperaSegundos > 0 || !online

  return (
    <>
      <title>Acompanhar solicitação • FSPH</title>
      <meta name="robots" content="noindex, nofollow" />
      <section className="flex flex-col gap-5" aria-labelledby={idTitulo}>
        <div>
          <h1 id={idTitulo} className="font-display text-2xl font-extrabold tracking-tight text-slate-900">
            Acompanhar solicitação
          </h1>
          <p className="mt-1 text-sm leading-relaxed text-slate-600">
            Informe o protocolo e o segredo que você recebeu ao registrar o chamado. Não é preciso fazer login. Por
            segurança, não mostramos dados pessoais nem detalhes internos do atendimento.
          </p>
        </div>

        <Card className="p-5">
          <form onSubmit={aoEnviar} noValidate autoComplete="off">
            <Field label="Protocolo" htmlFor={idProtocolo}>
              <Input
                id={idProtocolo}
                required
                aria-invalid={faltaProtocolo || undefined}
                aria-describedby={faltaProtocolo ? idFalha : undefined}
                value={protocolo}
                onChange={(e) => aoAlterarProtocolo(e.target.value)}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={64}
              />
            </Field>

            <Field label="Segredo" htmlFor={idSegredo}>
              <div className="relative">
                <Input
                  id={idSegredo}
                  required
                  aria-invalid={faltaSegredo || undefined}
                  aria-describedby={faltaSegredo ? idFalha : undefined}
                  type={mostrarSegredo ? 'text' : 'password'}
                  value={segredo}
                  onChange={(e) => aoAlterarSegredo(e.target.value)}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={128}
                  className="pr-11"
                  data-1p-ignore
                  data-lpignore="true"
                />
                <button
                  type="button"
                  onClick={() => setMostrarSegredo((atual) => !atual)}
                  aria-label={mostrarSegredo ? 'Ocultar segredo' : 'Mostrar segredo'}
                  aria-pressed={mostrarSegredo}
                  className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-slate-500 hover:text-slate-700"
                >
                  {mostrarSegredo ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>
              </div>
            </Field>

            {!online && (
              <Alert tone="warning" className="mb-4">
                Você está sem conexão. A consulta volta a funcionar quando a internet retornar.
              </Alert>
            )}

            <Button type="submit" className="w-full" disabled={botaoDesativado}>
              {consultando ? 'Consultando…' : esperaSegundos > 0 ? `Aguarde ${esperaSegundos}s` : 'Consultar'}
            </Button>

            <div className="mt-3 text-center">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={painelRecuperacaoAberto}
                onClick={() => {
                  if (painelRecuperacaoAberto) {
                    limparRecuperacao(true)
                  } else {
                    limparRecuperacao(false)
                    setPainelRecuperacaoAberto(true)
                  }
                }}
              >
                <KeyRound size={15} className="mr-1.5" aria-hidden="true" />
                {painelRecuperacaoAberto ? 'Fechar recuperação de acesso' : 'Recuperar acesso'}
              </Button>
            </div>
          </form>
        </Card>

        {painelRecuperacaoAberto && (
          <Card className="p-5">
            <h2 className="font-display text-lg font-bold text-slate-900">Recuperar acesso à solicitação</h2>
            <p className="mt-1 text-sm leading-relaxed text-slate-600">
              Por segurança e proteção de dados (LGPD), o sistema não recupera o segredo antigo e não envia códigos
              automáticos por e-mail ou SMS. Solicite um código temporário junto ao atendimento autorizado da FSPH/SVO
              após conferência de identidade e conclua a emissão de uma nova credencial abaixo. O código tem validade de
              30 minutos, uso único e limite de 5 tentativas.
            </p>

            {acessoRecuperado ? (
              <div className="mt-4 grid gap-4">
                <Alert tone="success" title="Novo acesso emitido">
                  Guarde o protocolo e o novo segredo agora. O segredo anterior foi revogado automaticamente e esta nova
                  credencial é exibida apenas uma vez.
                </Alert>

                <div className="grid gap-3 rounded-lg border border-divider bg-slate-50 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">Protocolo</p>
                      <p className="font-mono text-sm font-bold break-all text-slate-900">{acessoRecuperado.protocolo}</p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void copiarTexto('protocolo', acessoRecuperado.protocolo)}
                    >
                      {copiadoCampo === 'protocolo' ? <Check size={14} className="mr-1" /> : <Copy size={14} className="mr-1" />}
                      {copiadoCampo === 'protocolo' ? 'Copiado' : 'Copiar protocolo'}
                    </Button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-divider pt-3">
                    <div>
                      <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
                        Novo segredo (exibição única)
                      </p>
                      <p className="font-mono text-sm font-bold break-all text-slate-900">{acessoRecuperado.credencial}</p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void copiarTexto('credencial', acessoRecuperado.credencial)}
                    >
                      {copiadoCampo === 'credencial' ? <Check size={14} className="mr-1" /> : <Copy size={14} className="mr-1" />}
                      {copiadoCampo === 'credencial' ? 'Copiado' : 'Copiar novo segredo'}
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button type="button" onClick={usarAcessoRecuperado}>
                    Preencher consulta com os novos dados
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => limparRecuperacao(true)}>
                    Fechar e limpar da tela
                  </Button>
                </div>
              </div>
            ) : (
              <form onSubmit={recuperarAcesso} noValidate autoComplete="off" className="mt-4">
                <Field label="Código de recuperação" htmlFor={idCodigoRecuperacao}>
                  <div className="relative">
                    <Input
                      id={idCodigoRecuperacao}
                      required
                      type={mostrarCodigoRecuperacao ? 'text' : 'password'}
                      value={codigoRecuperacao}
                      onChange={(e) => {
                        setCodigoRecuperacao(e.target.value)
                        if (falhaRecuperacao) setFalhaRecuperacao(null)
                      }}
                      placeholder="Ex.: ABCD-EFGH-JKLM-NPQR-STUV"
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      maxLength={64}
                      className="pr-11"
                      data-1p-ignore
                      data-lpignore="true"
                      disabled={recuperandoAcesso}
                    />
                    <button
                      type="button"
                      onClick={() => setMostrarCodigoRecuperacao((atual) => !atual)}
                      aria-label={mostrarCodigoRecuperacao ? 'Ocultar código de recuperação' : 'Mostrar código de recuperação'}
                      aria-pressed={mostrarCodigoRecuperacao}
                      className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-slate-500 hover:text-slate-700"
                    >
                      {mostrarCodigoRecuperacao ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                    </button>
                  </div>
                </Field>

                <Field label="E-mail ou telefone cadastrado na solicitação" htmlFor={idContatoRecuperacao}>
                  <Input
                    id={idContatoRecuperacao}
                    required
                    value={contatoConfirmacao}
                    onChange={(e) => {
                      setContatoConfirmacao(e.target.value)
                      if (falhaRecuperacao) setFalhaRecuperacao(null)
                    }}
                    placeholder="Informe o e-mail ou telefone usado no registro"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={255}
                    disabled={recuperandoAcesso}
                  />
                </Field>

                {falhaRecuperacao && (
                  <Alert
                    tone={falhaRecuperacao.tipo === 'credencial' || falhaRecuperacao.tipo === 'indisponivel' ? 'danger' : 'warning'}
                    className="mb-4"
                  >
                    <span id={idFalhaRecuperacao}>{falhaRecuperacao.mensagem}</span>
                  </Alert>
                )}

                <Button
                  type="submit"
                  className="w-full"
                  disabled={recuperandoAcesso || esperaSegundos > 0 || !online}
                >
                  {recuperandoAcesso
                    ? 'Validando código…'
                    : esperaSegundos > 0
                      ? `Aguarde ${esperaSegundos}s`
                      : 'Emitir novo acesso'}
                </Button>
              </form>
            )}
          </Card>
        )}

        <p role="status" className="sr-only">{consultando ? 'Consultando solicitação…' : ''}</p>
        {falha && (
          <Alert tone={falha.tipo === 'credencial' || falha.tipo === 'indisponivel' ? 'danger' : 'warning'}>
            <span id={idFalha}>{falha.mensagem}</span>
            {falha.tipo === 'indisponivel' && (
              <div className="mt-3">
                <Button variant="outline" size="sm" onClick={() => void consultar()} disabled={botaoDesativado}>
                  Tentar novamente
                </Button>
              </div>
            )}
          </Alert>
        )}

        <div aria-live="polite" aria-atomic="true">
          {resultado && apresentacao && (
            <Card className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">Protocolo</p>
                  <p className="font-display text-lg font-bold break-all text-slate-900">{resultado.protocolo}</p>
                </div>
                <Badge tone={apresentacao.tom}>{apresentacao.rotulo}</Badge>
              </div>

              <p className="mt-4 text-sm leading-relaxed text-slate-700">{apresentacao.explicacao}</p>
              {resultado.mensagemPublica && (
                <p className="mt-2 text-sm leading-relaxed font-medium break-words text-slate-800">{resultado.mensagemPublica}</p>
              )}
              {atualizadoEm && <p className="mt-4 text-xs text-slate-500">Atualizado em {atualizadoEm}</p>}
              {expiraEm && <p className="mt-1 text-xs text-slate-500">Consulta disponível até {expiraEm}</p>}

              <div className="mt-5 flex flex-col gap-2 sm:flex-row">
                <Button ref={atualizarRef} variant="outline" onClick={() => void consultar()} disabled={botaoDesativado}>
                  Atualizar
                </Button>
                <Button variant="ghost" onClick={novaConsulta}>
                  Nova consulta
                </Button>
              </div>
            </Card>
          )}
        </div>

        {/* Fora da região viva: o formulário não deve fazer o leitor repetir o resultado a cada mudança. */}
        {resultado?.acoes && (
          <AcoesSolicitacaoExterna
            key={contexto}
            consulta={{ ...resultado, acoes: resultado.acoes }}
            protocolo={protocolo.trim()}
            credencial={segredo}
            online={online}
            bloqueada={consultando || precisaRevalidar || esperaSegundos > 0}
            onOcupar={ocuparMutacao}
            onLiberar={liberarMutacao}
            onAtualizada={(consulta) => {
              if (numeroAtualRef.current === contexto && mutacaoRef.current &&
                  mesmoProtocolo(protocolo, consulta.protocolo)) setResultado(consulta)
            }}
            onRecarregar={consultar}
            onRestaurarFoco={() => {
              const atualizar = atualizarRef.current
              if (atualizar && !atualizar.disabled) atualizar.focus()
              else document.getElementById(idProtocolo)?.focus()
            }}
            onCredencialRecusada={() => {
              if (numeroAtualRef.current === contexto) credencialRecusada()
            }}
          />
        )}
      </section>
    </>
  )
}
