import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Alert, Button, Card, Checkbox, Field, Input, Textarea } from '../../components/ui'
import { ApiError, CODIGO_CANCELADO } from '../../services/api/http'
import {
  CampoCorrecaoInvalido,
  mesmoProtocolo,
  normalizarMotivo,
  correcaoExternaApi,
  limparCorrecao,
  type CorrecaoExterna,
} from '../../services/api/correcaoExternaApi'
import type { AcoesPublicas, ConsultaPublica } from '../../services/api/solicitacaoExternaApi'
import { comPrazoAcompanhamento, esperaAposLimite } from './requisicaoAcompanhamento'

interface Props {
  consulta: ConsultaPublica & { acoes: AcoesPublicas }
  protocolo: string
  credencial: string
  online: boolean
  bloqueada: boolean
  onOcupar: (controle: AbortController) => boolean
  onLiberar: (controle: AbortController) => void
  onAtualizada: (consulta: ConsultaPublica) => void
  onCredencialRecusada: () => void
  onRecarregar: (controle: AbortController) => Promise<boolean>
  onRestaurarFoco: () => void
}

type TipoEnvio = 'correcao' | 'cancelamento'
type Envio = { chave: string; versao: number; protocolo: string; credencial: string } &
  ({ tipo: 'correcao'; campos: CorrecaoExterna } | { tipo: 'cancelamento'; motivo: string })

const CAMPOS_VAZIOS: Required<Omit<CorrecaoExterna, 'sem_numero_imovel'>> & { sem_numero_imovel: boolean } = {
  telefone_solicitante: '',
  email_solicitante: '',
  local_ocorrencia: '',
  numero_imovel: '',
  sem_numero_imovel: false,
  complemento_ocorrencia: '',
  ponto_referencia: '',
}

const formatar = (iso: string | null) => {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(d)
}

export function AcoesSolicitacaoExterna({
  consulta, protocolo, credencial, online, bloqueada,
  onOcupar, onLiberar, onAtualizada, onCredencialRecusada, onRecarregar, onRestaurarFoco,
}: Props) {
  const { acoes } = consulta
  const idCorrecao = useId()
  const idCancelamento = useId()
  const idErro = useId()
  const [aberta, setAberta] = useState<TipoEnvio | null>(null)
  const [campos, setCampos] = useState(CAMPOS_VAZIOS)
  const [motivo, setMotivo] = useState('')
  const [ciente, setCiente] = useState(false)
  const [fase, setFase] = useState<'envio' | 'revalidacao' | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [campoInvalido, setCampoInvalido] = useState<keyof CorrecaoExterna | 'motivo' | 'ciente' | null>(null)
  const [sucesso, setSucesso] = useState<string | null>(null)
  const [incerta, setIncerta] = useState(false)
  const [bloqueioAte, setBloqueioAte] = useState(0)
  const envioRef = useRef<Envio | null>(null)
  const controleRef = useRef<AbortController | null>(null)
  const correcaoRef = useRef<HTMLButtonElement>(null)
  const cancelamentoRef = useRef<HTMLButtonElement>(null)
  const restaurarRef = useRef<TipoEnvio | null>(null)
  const avisoRef = useRef<HTMLDivElement>(null)
  const busy = fase !== null || bloqueada
  const aguardando = bloqueioAte > Date.now()

  function limparTentativa() {
    envioRef.current = null
    setIncerta(false)
  }

  function fechar(tipo: TipoEnvio) {
    restaurarRef.current = tipo
    setAberta(null)
    setCampos(CAMPOS_VAZIOS)
    setMotivo('')
    setCiente(false)
    setCampoInvalido(null)
  }

  useLayoutEffect(() => () => {
    const controle = controleRef.current
    controleRef.current = null
    envioRef.current = null
    controle?.abort()
  }, [protocolo, credencial])

  useEffect(() => {
    if (!bloqueioAte) return
    const espera = bloqueioAte - Date.now()
    if (espera <= 0) {
      setBloqueioAte(0)
      return
    }
    const id = setTimeout(() => {
      if (Date.now() >= bloqueioAte) setBloqueioAte(0)
      else setBloqueioAte((atual) => atual - 1)
    }, Math.min(espera, 2_147_483_647))
    return () => clearTimeout(id)
  }, [bloqueioAte])

  useLayoutEffect(() => {
    if (aberta === 'correcao') document.getElementById(idCorrecao + '-tel')?.focus()
    else if (aberta === 'cancelamento') document.getElementById(idCancelamento + '-motivo')?.focus()
  }, [aberta, idCorrecao, idCancelamento])

  useEffect(() => {
    const revogada = (aberta === 'correcao' && !acoes.podeCorrigir) ||
      (aberta === 'cancelamento' && !acoes.podePedirCancelamento)
    if (aberta && revogada) {
      limparTentativa()
      fechar(aberta)
    }
  }, [aberta, acoes.podeCorrigir, acoes.podePedirCancelamento])

  useEffect(() => {
    const tipo = restaurarRef.current
    if (aberta || busy || !tipo) return
    restaurarRef.current = null
    const botao = tipo === 'correcao' ? correcaoRef.current : cancelamentoRef.current
    if (botao && !botao.disabled) botao.focus()
    else onRestaurarFoco()
  }, [aberta, busy, onRestaurarFoco])

  useEffect(() => {
    if (!erro || busy) return
    const campo = document.querySelector<HTMLElement>('[aria-describedby="' + idErro + '"]')
    ;(campo ?? avisoRef.current)?.focus()
  }, [erro, busy, campoInvalido, idErro])

  const campoAria = (campo: typeof campoInvalido) => ({
    'aria-invalid': campo === campoInvalido || undefined,
    'aria-describedby': campo === campoInvalido ? idErro : undefined,
  })

  const mudarCampo = <K extends keyof typeof campos>(campo: K, valor: (typeof campos)[K]) => {
    if (controleRef.current || envioRef.current) return
    setCampoInvalido(null)
    setCampos((atual) => ({ ...atual, [campo]: valor, ...(campo === 'sem_numero_imovel' && valor ? { numero_imovel: '' } : {}) }))
  }

  function abrir(tipo: TipoEnvio) {
    if (controleRef.current || envioRef.current || bloqueada) return
    setErro(null)
    setCampoInvalido(null)
    setAberta(tipo)
  }

  async function enviar(tipo: TipoEnvio) {
    if (controleRef.current || bloqueada || !online || !navigator.onLine || bloqueioAte > Date.now() || aberta !== tipo ||
        (tipo === 'correcao' ? !acoes.podeCorrigir : !acoes.podePedirCancelamento)) return
    setErro(null)
    setSucesso(null)
    setCampoInvalido(null)

    let envio = envioRef.current
    if (envio && envio.tipo !== tipo) return
    if (!envio) {
      try {
        const base = { protocolo, credencial, versao: acoes.versao, chave: crypto.randomUUID() }
        if (tipo === 'correcao') {
          const limpo = limparCorrecao(campos)
          if (Object.keys(limpo).length === 0) {
            setErro('Preencha pelo menos um campo que você quer corrigir.')
            return
          }
          envio = { ...base, tipo, campos: limpo }
        } else {
          const valor = normalizarMotivo(motivo)
          if (!ciente) {
            setCampoInvalido('ciente')
            setErro('Confirme que entendeu que o cancelamento depende da decisão da equipe.')
            return
          }
          envio = { ...base, tipo, motivo: valor }
        }
      } catch (falha) {
        if (falha instanceof CampoCorrecaoInvalido) {
          setCampoInvalido(falha.campo)
          setErro(falha.message)
        } else setErro('Não foi possível preparar o envio com segurança.')
        return
      }
    }

    const controle = new AbortController()
    if (!onOcupar(controle)) return
    controleRef.current = controle
    envioRef.current = envio
    setFase('envio')
    const vigente = () => controleRef.current === controle
    const tentativa = envio
    const base = { protocolo: tentativa.protocolo, credencial: tentativa.credencial, versao: tentativa.versao,
      chaveIdempotencia: tentativa.chave, signal: controle.signal }
    const revalidar = async (mensagem: string) => {
      setFase('revalidacao')
      setErro(mensagem)
      const atualizou = await onRecarregar(controle)
      if (vigente() && !atualizou) {
        setErro(mensagem + ' Atualize o acompanhamento antes de tentar novamente.')
      }
    }
    try {
      const atualizada = await comPrazoAcompanhamento(controle, () =>
        tentativa.tipo === 'correcao'
          ? correcaoExternaApi.corrigir(base, tentativa.campos)
          : correcaoExternaApi.pedirCancelamento(base, tentativa.motivo))
      if (!vigente() || controle.signal.aborted) return
      if (!mesmoProtocolo(protocolo, atualizada.protocolo) || !atualizada.acoes ||
          atualizada.acoes.versao <= tentativa.versao ||
          (tentativa.tipo === 'cancelamento' && !atualizada.acoes.pedidoCancelamento)) {
        throw new ApiError('Resposta pública inválida.', 502, [], 'RESPOSTA_PUBLICA_INVALIDA')
      }
      // Um replay pode retornar o snapshot original. Uma consulta mais recente mantém precedência.
      const replay = incerta || atualizada.acoes.versao <= acoes.versao
      if (!replay) onAtualizada(atualizada)
      limparTentativa()
      fechar(tipo)
      setSucesso(tipo === 'correcao' ? 'Correção enviada. A equipe vai usar os dados novos.'
        : 'Pedido de cancelamento registrado. A decisão da equipe aparece no acompanhamento.')
      if (replay) await revalidar('Confira a situação atual antes de iniciar outra ação.')
    } catch (falha) {
      if (!vigente() || (falha instanceof ApiError && falha.codigo === CODIGO_CANCELADO)) return
      const api = falha instanceof ApiError ? falha : null
      if (api?.status === 401 || api?.status === 410 || api?.codigo === 'CREDENCIAL_EXTERNA_INVALIDA') {
        limparTentativa()
        fechar(tipo)
        onCredencialRecusada()
      } else if (api?.codigo === 'CORRECAO_SEM_ALTERACOES') {
        limparTentativa()
        setErro('Nenhum dado foi alterado em relação ao cadastro atual.')
      } else if (api?.codigo === 'LIMITE_VERSAO_DADOS') {
        limparTentativa()
        setErro('Não é possível registrar novas alterações nesta solicitação.')
      } else if (api?.status === 409 || api?.status === 403) {
        limparTentativa()
        const detalhe = api.codigo === 'CORRECAO_NAO_PERMITIDA' ? ' A correção não está autorizada.'
          : api.codigo === 'CANCELAMENTO_NAO_PERMITIDO' ? ' O pedido de cancelamento não está autorizado.' : ''
        await revalidar('A solicitação mudou enquanto você preenchia.' + detalhe + ' Confira a situação atualizada.')
      } else if (api && [400, 422].includes(api.status)) {
        limparTentativa()
        setErro('Confira os dados informados antes de enviar novamente.')
      } else if (api?.status === 429) {
        if (!incerta) limparTentativa()
        const segundos = esperaAposLimite(api)
        setBloqueioAte(Date.now() + segundos * 1000)
        setErro('Muitas tentativas. Aguarde pelo menos ' + segundos + ' segundos antes de tentar de novo.')
      } else if (api?.status === 404 || api?.codigo === 'RECURSO_DESATIVADO') {
        if (!incerta) limparTentativa()
        await revalidar('A ação está indisponível no momento.')
      } else {
        setIncerta(true)
        const mensagem = 'Não foi possível enviar agora com confirmação. Repita a tentativa original para verificar o resultado.'
        if (api?.status === 502) await revalidar(mensagem)
        else setErro(mensagem)
      }
    } finally {
      if (vigente()) {
        controleRef.current = null
        onLiberar(controle)
        setFase(null)
      }
    }
  }

  const aoEnviar = (tipo: TipoEnvio) => (evento: FormEvent) => {
    evento.preventDefault()
    void enviar(tipo)
  }

  const pedido = acoes.pedidoCancelamento
  const nada = !acoes.podeCorrigir && !acoes.podePedirCancelamento && !pedido

  if (nada && !sucesso && !erro) return null

  return (
    <Card className="flex min-w-0 flex-col gap-4 p-5">
      <div role="status" className="sr-only">
        {fase === 'envio' ? 'Enviando solicitação…' : fase === 'revalidacao' ? 'Atualizando o acompanhamento…' : ''}
      </div>
      {sucesso && <Alert tone="success">{sucesso}</Alert>}

      {pedido && (
        <Alert tone={pedido.estado === 'NEGADO' ? 'warning' : 'info'} title="Pedido de cancelamento">
          {pedido.estado === 'PENDENTE' && (
            <>Pedido enviado{formatar(pedido.solicitadoEm) ? ` em ${formatar(pedido.solicitadoEm)}` : ''}.{' '}
              {['CANCELADA', 'CONCLUIDA', 'NAO_ACOLHIDA'].includes(consulta.estado)
                ? 'O chamado já foi encerrado. A situação atual aparece acima.'
                : 'O chamado continua ativo até a equipe decidir.'}</>
          )}
          {pedido.estado === 'ACEITO' && <>A equipe aceitou o pedido de cancelamento.</>}
          {pedido.estado === 'NEGADO' && <>A equipe não aceitou o pedido de cancelamento. O chamado continua.</>}
          {pedido.respostaPublica && <p className="mt-1 break-words">{pedido.respostaPublica}</p>}
        </Alert>
      )}

      {erro && <div ref={avisoRef} tabIndex={-1}><Alert tone="danger"><span id={idErro}>{erro}</span></Alert></div>}
      {bloqueada && !fase && <p className="text-sm">Atualize o acompanhamento para habilitar novas ações.</p>}
      {incerta && <p className="text-sm">Uma tentativa aguarda confirmação. Os dados originais serão usados ao repetir.</p>}

      {acoes.podeCorrigir && (
        <section aria-labelledby={`${idCorrecao}-titulo`}>
          <h2 id={`${idCorrecao}-titulo`} className="text-sm font-semibold text-slate-900">
            Corrigir contato ou local
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            Enquanto o chamado está em análise, você pode trocar o telefone, o e-mail ou o endereço. Por segurança, os dados
            atuais não aparecem aqui: preencha só o que quer trocar.
          </p>
          {aberta !== 'correcao' ? (
            <Button className="mt-2" variant="outline" size="sm" ref={correcaoRef} disabled={busy || incerta || aguardando || !online} onClick={() => abrir('correcao')} aria-controls={idCorrecao} aria-expanded={false}>
              Corrigir dados
            </Button>
          ) : (
            <form id={idCorrecao} className="mt-3" onSubmit={aoEnviar('correcao')} noValidate autoComplete="off">
              <Field label="Telefone novo" htmlFor={`${idCorrecao}-tel`}>
                <Input id={`${idCorrecao}-tel`} {...campoAria('telefone_solicitante')} type="tel" inputMode="tel" maxLength={30} value={campos.telefone_solicitante}
                  onChange={(e) => mudarCampo('telefone_solicitante', e.target.value)} disabled={busy || incerta} />
              </Field>
              <Field label="E-mail novo" htmlFor={`${idCorrecao}-email`}>
                <Input id={`${idCorrecao}-email`} {...campoAria('email_solicitante')} type="email" maxLength={255} value={campos.email_solicitante}
                  onChange={(e) => mudarCampo('email_solicitante', e.target.value)} disabled={busy || incerta} />
              </Field>
              <Field label="Endereço novo da ocorrência" htmlFor={`${idCorrecao}-end`}>
                <Input id={`${idCorrecao}-end`} {...campoAria('local_ocorrencia')} maxLength={255} value={campos.local_ocorrencia}
                  onChange={(e) => mudarCampo('local_ocorrencia', e.target.value)} disabled={busy || incerta} />
              </Field>
              <div className="grid gap-x-3 sm:grid-cols-2">
                <Field label="Número" htmlFor={`${idCorrecao}-num`}>
                  <Input id={`${idCorrecao}-num`} {...campoAria('numero_imovel')} maxLength={30} value={campos.numero_imovel}
                    onChange={(e) => mudarCampo('numero_imovel', e.target.value)} disabled={busy || incerta || campos.sem_numero_imovel} />
                </Field>
                <Field label="Complemento" htmlFor={`${idCorrecao}-comp`}>
                  <Input id={`${idCorrecao}-comp`} {...campoAria('complemento_ocorrencia')} maxLength={120} value={campos.complemento_ocorrencia}
                    onChange={(e) => mudarCampo('complemento_ocorrencia', e.target.value)} disabled={busy || incerta} />
                </Field>
              </div>
              <Checkbox className="mb-3" checked={campos.sem_numero_imovel} {...campoAria('sem_numero_imovel')} disabled={busy || incerta}
                onChange={(e) => mudarCampo('sem_numero_imovel', e.target.checked)}>
                Imóvel sem número
              </Checkbox>
              <Field label="Ponto de referência" htmlFor={`${idCorrecao}-ref`}>
                <Input id={`${idCorrecao}-ref`} {...campoAria('ponto_referencia')} maxLength={255} value={campos.ponto_referencia}
                  onChange={(e) => mudarCampo('ponto_referencia', e.target.value)} disabled={busy || incerta} />
              </Field>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button type="submit" disabled={busy || aguardando || !online}>{fase === 'envio' ? 'Enviando…' : 'Enviar correção'}</Button>
                <Button type="button" variant="ghost" onClick={() => { if (!controleRef.current && !envioRef.current) { fechar(aberta); setErro(null) } }} disabled={busy || incerta}>
                  Desistir
                </Button>
              </div>
            </form>
          )}
        </section>
      )}

      {acoes.podePedirCancelamento && (
        <section aria-labelledby={`${idCancelamento}-titulo`}>
          <h2 id={`${idCancelamento}-titulo`} className="text-sm font-semibold text-slate-900">
            Pedir cancelamento
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            O pedido vai para a equipe, que decide. Até lá, o chamado continua ativo.
          </p>
          {aberta !== 'cancelamento' ? (
            <Button className="mt-2" variant="danger-outline" size="sm" ref={cancelamentoRef} disabled={busy || incerta || aguardando || !online} onClick={() => abrir('cancelamento')} aria-controls={idCancelamento} aria-expanded={false}>
              Pedir cancelamento
            </Button>
          ) : (
            <form id={idCancelamento} className="mt-3" onSubmit={aoEnviar('cancelamento')} noValidate autoComplete="off">
              <Field label="Por que você quer cancelar?" htmlFor={`${idCancelamento}-motivo`}>
                <Textarea id={`${idCancelamento}-motivo`} {...campoAria('motivo')} rows={3} maxLength={500} value={motivo}
                  onChange={(e) => { if (!controleRef.current && !envioRef.current) setMotivo(e.target.value) }} disabled={busy || incerta} />
              </Field>
              <Checkbox className="mb-3" checked={ciente} {...campoAria('ciente')} disabled={busy || incerta} onChange={(e) => setCiente(e.target.checked)}>
                Entendi que o chamado só é cancelado se a equipe aceitar o pedido.
              </Checkbox>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button type="submit" variant="danger" disabled={busy || aguardando || !online}>{fase === 'envio' ? 'Enviando…' : 'Enviar pedido de cancelamento'}</Button>
                <Button type="button" variant="ghost" onClick={() => { if (!controleRef.current && !envioRef.current) { fechar(aberta); setErro(null) } }} disabled={busy || incerta}>
                  Desistir
                </Button>
              </div>
            </form>
          )}
        </section>
      )}
    </Card>
  )
}
