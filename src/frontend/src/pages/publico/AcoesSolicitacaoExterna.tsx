import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Alert, Button, Card, Checkbox, Field, Input, Textarea } from '../../components/ui'
import { ApiError, CODIGO_CANCELADO } from '../../services/api/http'
import {
  CODIGOS_CONFLITO,
  correcaoExternaApi,
  limparCorrecao,
  type AcoesPublicas,
  type ConsultaComAcoes,
  type CorrecaoExterna,
} from '../../services/api/correcaoExternaApi'

/**
 * Ações do público sobre o próprio chamado (SCRUM-269), dentro do resultado do acompanhamento.
 *
 * - Correção e pedido de cancelamento ficam em blocos separados: corrigir não cancela nada.
 * - Pedir cancelamento NÃO cancela: o chamado continua ativo até a equipe decidir.
 * - A tela nunca mostra os dados atuais (são pessoais): a pessoa digita só o que quer trocar.
 * - Quem decide o que pode é o servidor (`pode_corrigir`, `pode_pedir_cancelamento`).
 * - Conflito (409): a situação é recarregada e a pessoa decide se reenvia; nada é reenviado sozinho.
 * - Uma chave de idempotência por tentativa: repetir depois de falha de rede não duplica.
 */

interface Props {
  consulta: ConsultaComAcoes & { acoes: AcoesPublicas }
  protocolo: string
  credencial: string
  /** Consulta atualizada pelo servidor (depois de enviar ou ao recarregar por conflito). */
  onAtualizada: (consulta: ConsultaComAcoes) => void
  /** Credencial recusada: a página limpa tudo, como numa consulta com erro. */
  onCredencialRecusada: () => void
  /** Recarrega a consulta (usado depois de conflito). */
  onRecarregar: () => void
}

type Envio = { tipo: 'correcao' | 'cancelamento'; chave: string }

const CAMPOS_VAZIOS: Required<Omit<CorrecaoExterna, 'sem_numero_imovel'>> & { sem_numero_imovel: boolean } = {
  telefone_solicitante: '',
  email_solicitante: '',
  local_ocorrencia: '',
  numero_imovel: '',
  sem_numero_imovel: false,
  complemento_ocorrencia: '',
  ponto_referencia: '',
}

const novaChave = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`

const formatar = (iso: string | null) => {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(d)
}

export function AcoesSolicitacaoExterna({ consulta, protocolo, credencial, onAtualizada, onCredencialRecusada, onRecarregar }: Props) {
  const { acoes } = consulta
  const idCorrecao = useId()
  const idCancelamento = useId()
  const [aberta, setAberta] = useState<'correcao' | 'cancelamento' | null>(null)
  const [campos, setCampos] = useState(CAMPOS_VAZIOS)
  const [motivo, setMotivo] = useState('')
  const [ciente, setCiente] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [sucesso, setSucesso] = useState<string | null>(null)
  const envioRef = useRef<Envio | null>(null)
  const controleRef = useRef<AbortController | null>(null)

  useEffect(() => () => controleRef.current?.abort(), [])

  // Se o servidor tirou a permissão (ex.: o chamado foi confirmado), fecha o formulário.
  useEffect(() => {
    if (aberta === 'correcao' && !acoes.podeCorrigir) setAberta(null)
    if (aberta === 'cancelamento' && !acoes.podePedirCancelamento) setAberta(null)
  }, [aberta, acoes.podeCorrigir, acoes.podePedirCancelamento])

  const mudarCampo = <K extends keyof typeof campos>(campo: K, valor: (typeof campos)[K]) => {
    envioRef.current = null // dado novo = tentativa nova
    setCampos((atual) => ({ ...atual, [campo]: valor }))
  }

  async function enviar(tipo: Envio['tipo']) {
    if (enviando) return
    setErro(null)
    setSucesso(null)
    if (tipo === 'correcao') {
      const limpo = limparCorrecao(campos)
      if (Object.keys(limpo).length === 0) {
        setErro('Preencha pelo menos um campo que você quer corrigir.')
        return
      }
      if (limpo.sem_numero_imovel && limpo.numero_imovel) {
        setErro('Marque "sem número" ou informe o número do imóvel, não os dois.')
        return
      }
    } else {
      if (motivo.trim().length < 3) {
        setErro('Conte em poucas palavras por que quer cancelar.')
        return
      }
      if (!ciente) {
        setErro('Confirme que entendeu que o cancelamento depende da decisão da equipe.')
        return
      }
    }

    if (envioRef.current?.tipo !== tipo) envioRef.current = { tipo, chave: novaChave() }
    const controle = new AbortController()
    controleRef.current = controle
    setEnviando(true)
    const base = { protocolo, credencial, versao: acoes.versao, chaveIdempotencia: envioRef.current.chave, signal: controle.signal }
    try {
      const atualizada =
        tipo === 'correcao'
          ? await correcaoExternaApi.corrigir(base, campos)
          : await correcaoExternaApi.pedirCancelamento(base, motivo)
      envioRef.current = null
      setAberta(null)
      setCampos(CAMPOS_VAZIOS)
      setMotivo('')
      setCiente(false)
      setSucesso(
        tipo === 'correcao'
          ? 'Correção enviada. A equipe vai usar os dados novos.'
          : 'Pedido de cancelamento enviado. O chamado continua ativo até a equipe decidir.',
      )
      onAtualizada(atualizada)
    } catch (e) {
      if (e instanceof ApiError && e.codigo === CODIGO_CANCELADO) return
      if (e instanceof ApiError && e.status === 409 && (!e.codigo || CODIGOS_CONFLITO.includes(e.codigo))) {
        // O formulário continua preenchido; se a pessoa reenviar, é uma tentativa nova sobre a versão nova.
        envioRef.current = null
        setErro('A solicitação mudou enquanto você preenchia. Confira a situação atualizada e, se ainda quiser, envie de novo.')
        onRecarregar()
      } else if (e instanceof ApiError && [400, 422].includes(e.status)) {
        envioRef.current = null
        setErro(e.message || 'Confira os dados informados.')
      } else if (e instanceof ApiError && [401, 403, 404, 410].includes(e.status)) {
        onCredencialRecusada()
      } else if (e instanceof ApiError && e.status === 429) {
        setErro('Muitas tentativas. Aguarde um pouco e tente de novo.')
      } else {
        // Rede ou servidor: a mesma chave é reaproveitada, então reenviar não duplica.
        setErro('Não foi possível enviar agora. Verifique a conexão e tente de novo.')
      }
    } finally {
      if (controleRef.current === controle) controleRef.current = null
      setEnviando(false)
    }
  }

  const aoEnviar = (tipo: Envio['tipo']) => (evento: FormEvent) => {
    evento.preventDefault()
    void enviar(tipo)
  }

  const pedido = acoes.pedidoCancelamento
  const nada = !acoes.podeCorrigir && !acoes.podePedirCancelamento && !pedido

  if (nada && !sucesso && !erro) return null

  return (
    <Card className="flex flex-col gap-4 p-5">
      {sucesso && <Alert tone="success">{sucesso}</Alert>}

      {pedido && (
        <Alert tone={pedido.estado === 'NEGADO' ? 'warning' : 'info'} title="Pedido de cancelamento">
          {pedido.estado === 'PENDENTE' && (
            <>Pedido enviado{formatar(pedido.solicitadoEm) ? ` em ${formatar(pedido.solicitadoEm)}` : ''}. O chamado continua ativo até a equipe decidir.</>
          )}
          {pedido.estado === 'ACEITO' && <>A equipe aceitou o pedido de cancelamento.</>}
          {pedido.estado === 'NEGADO' && <>A equipe não aceitou o pedido de cancelamento. O chamado continua.</>}
          {pedido.respostaPublica && <p className="mt-1 break-words">{pedido.respostaPublica}</p>}
        </Alert>
      )}

      {erro && <Alert tone="danger">{erro}</Alert>}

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
            <Button className="mt-2" variant="outline" size="sm" onClick={() => setAberta('correcao')} aria-controls={idCorrecao} aria-expanded={false}>
              Corrigir dados
            </Button>
          ) : (
            <form id={idCorrecao} className="mt-3" onSubmit={aoEnviar('correcao')} noValidate autoComplete="off">
              <Field label="Telefone novo" htmlFor={`${idCorrecao}-tel`}>
                <Input id={`${idCorrecao}-tel`} type="tel" inputMode="tel" maxLength={30} value={campos.telefone_solicitante}
                  onChange={(e) => mudarCampo('telefone_solicitante', e.target.value)} disabled={enviando} />
              </Field>
              <Field label="E-mail novo" htmlFor={`${idCorrecao}-email`}>
                <Input id={`${idCorrecao}-email`} type="email" maxLength={255} value={campos.email_solicitante}
                  onChange={(e) => mudarCampo('email_solicitante', e.target.value)} disabled={enviando} />
              </Field>
              <Field label="Endereço novo da ocorrência" htmlFor={`${idCorrecao}-end`}>
                <Input id={`${idCorrecao}-end`} maxLength={255} value={campos.local_ocorrencia}
                  onChange={(e) => mudarCampo('local_ocorrencia', e.target.value)} disabled={enviando} />
              </Field>
              <div className="grid gap-x-3 sm:grid-cols-2">
                <Field label="Número" htmlFor={`${idCorrecao}-num`}>
                  <Input id={`${idCorrecao}-num`} maxLength={30} value={campos.numero_imovel}
                    onChange={(e) => mudarCampo('numero_imovel', e.target.value)} disabled={enviando || campos.sem_numero_imovel} />
                </Field>
                <Field label="Complemento" htmlFor={`${idCorrecao}-comp`}>
                  <Input id={`${idCorrecao}-comp`} maxLength={120} value={campos.complemento_ocorrencia}
                    onChange={(e) => mudarCampo('complemento_ocorrencia', e.target.value)} disabled={enviando} />
                </Field>
              </div>
              <Checkbox className="mb-3" checked={campos.sem_numero_imovel} disabled={enviando}
                onChange={(e) => mudarCampo('sem_numero_imovel', e.target.checked)}>
                Imóvel sem número
              </Checkbox>
              <Field label="Ponto de referência" htmlFor={`${idCorrecao}-ref`}>
                <Input id={`${idCorrecao}-ref`} maxLength={255} value={campos.ponto_referencia}
                  onChange={(e) => mudarCampo('ponto_referencia', e.target.value)} disabled={enviando} />
              </Field>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button type="submit" disabled={enviando}>{enviando ? 'Enviando…' : 'Enviar correção'}</Button>
                <Button type="button" variant="ghost" onClick={() => { setAberta(null); setErro(null) }} disabled={enviando}>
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
            <Button className="mt-2" variant="danger-outline" size="sm" onClick={() => setAberta('cancelamento')} aria-controls={idCancelamento} aria-expanded={false}>
              Pedir cancelamento
            </Button>
          ) : (
            <form id={idCancelamento} className="mt-3" onSubmit={aoEnviar('cancelamento')} noValidate autoComplete="off">
              <Field label="Por que você quer cancelar?" htmlFor={`${idCancelamento}-motivo`}>
                <Textarea id={`${idCancelamento}-motivo`} rows={3} maxLength={500} value={motivo}
                  onChange={(e) => { envioRef.current = null; setMotivo(e.target.value) }} disabled={enviando} />
              </Field>
              <Checkbox className="mb-3" checked={ciente} disabled={enviando} onChange={(e) => setCiente(e.target.checked)}>
                Entendi que o chamado só é cancelado se a equipe aceitar o pedido.
              </Checkbox>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button type="submit" variant="danger" disabled={enviando}>{enviando ? 'Enviando…' : 'Enviar pedido de cancelamento'}</Button>
                <Button type="button" variant="ghost" onClick={() => { setAberta(null); setErro(null) }} disabled={enviando}>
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
