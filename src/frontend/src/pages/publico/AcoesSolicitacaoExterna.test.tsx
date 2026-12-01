import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AcoesSolicitacaoExterna } from './AcoesSolicitacaoExterna'
import { correcaoExternaApi } from '../../services/api/correcaoExternaApi'
import type { AcoesPublicas, ConsultaPublica } from '../../services/api/solicitacaoExternaApi'
import { ApiError } from '../../services/api/http'

vi.mock('../../services/api/correcaoExternaApi', async (original) => {
  const real = await original<typeof import('../../services/api/correcaoExternaApi')>()
  return { ...real, correcaoExternaApi: { corrigir: vi.fn(), pedirCancelamento: vi.fn(), consultar: vi.fn() } }
})

const ACOES: AcoesPublicas = { versao: 3, podeCorrigir: true, podePedirCancelamento: true, pedidoCancelamento: null }
const consulta = (acoes: Partial<AcoesPublicas> = {}) => ({
  protocolo: 'SVO-1',
  estado: 'EM_ANALISE' as const,
  mensagemPublica: '',
  atualizadoEm: null,
  expiraEm: null,
  acoes: { ...ACOES, ...acoes },
})

function montar(acoes: Partial<AcoesPublicas> = {}) {
  const props = {
    onAtualizada: vi.fn(),
    onCredencialRecusada: vi.fn(),
    onRecarregar: vi.fn(async () => true),
    onOcupar: () => true,
    onLiberar: vi.fn(),
    onRestaurarFoco: vi.fn(),
    online: true,
    bloqueada: false,
  }
  const utils = render(<AcoesSolicitacaoExterna consulta={consulta(acoes)} protocolo="SVO-1" credencial="segredo" {...props} />)
  return { ...utils, ...props }
}

describe('AcoesSolicitacaoExterna', () => {
  beforeEach(() => {
    vi.mocked(correcaoExternaApi.corrigir).mockReset()
    vi.mocked(correcaoExternaApi.pedirCancelamento).mockReset()
  })

  it('não mostra nada quando o servidor não permite ação e não há pedido', () => {
    const { container } = montar({ podeCorrigir: false, podePedirCancelamento: false })
    expect(container).toBeEmptyDOMElement()
  })

  it('mostra correção e cancelamento em blocos separados e esconde o que o servidor não permite', () => {
    montar({ podePedirCancelamento: false })
    expect(screen.getByRole('heading', { name: 'Corrigir contato ou local' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Pedir cancelamento' })).not.toBeInTheDocument()
  })

  it('envia só o que foi preenchido, com a versão, e avisa o sucesso', async () => {
    const atualizada = consulta({ versao: 4 }) as ConsultaPublica
    vi.mocked(correcaoExternaApi.corrigir).mockResolvedValue(atualizada)
    const { onAtualizada } = montar()
    await userEvent.click(screen.getByRole('button', { name: 'Corrigir dados' }))
    expect(screen.getByLabelText('Telefone novo')).toHaveValue('')
    await userEvent.type(screen.getByLabelText('Telefone novo'), '79 99999-0000')
    await userEvent.click(screen.getByRole('button', { name: 'Enviar correção' }))
    await waitFor(() => expect(onAtualizada).toHaveBeenCalledWith(atualizada))
    const [base, campos] = vi.mocked(correcaoExternaApi.corrigir).mock.calls[0]!
    expect(base).toMatchObject({ protocolo: 'SVO-1', credencial: 'segredo', versao: 3 })
    expect(base.chaveIdempotencia).toBeTruthy()
    expect(campos).toMatchObject({ telefone_solicitante: '79 99999-0000' })
    expect(screen.getByText('Correção enviada. A equipe vai usar os dados novos.')).toBeInTheDocument()
  })

  it('não envia correção vazia', async () => {
    montar()
    await userEvent.click(screen.getByRole('button', { name: 'Corrigir dados' }))
    await userEvent.click(screen.getByRole('button', { name: 'Enviar correção' }))
    expect(screen.getByText('Preencha pelo menos um campo que você quer corrigir.')).toBeInTheDocument()
    expect(correcaoExternaApi.corrigir).not.toHaveBeenCalled()
  })

  it('falha de rede: reenviar usa a mesma chave, sem duplicar', async () => {
    vi.mocked(correcaoExternaApi.corrigir)
      .mockRejectedValueOnce(new ApiError('Sem conexão', 0))
      .mockResolvedValueOnce(consulta({ versao: 4 }) as ConsultaPublica)
    montar()
    await userEvent.click(screen.getByRole('button', { name: 'Corrigir dados' }))
    await userEvent.type(screen.getByLabelText('E-mail novo'), 'novo@exemplo.com')
    const botao = screen.getByRole('button', { name: 'Enviar correção' })
    const formulario = botao.closest('form')!
    fireEvent.submit(formulario)
    fireEvent.submit(formulario)
    expect(correcaoExternaApi.corrigir).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(/Não foi possível enviar agora/)).toBeInTheDocument()
    expect(screen.getByLabelText('E-mail novo')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Pedir cancelamento' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Enviar correção' }))
    await waitFor(() => expect(correcaoExternaApi.corrigir).toHaveBeenCalledTimes(2))
    const chaves = vi.mocked(correcaoExternaApi.corrigir).mock.calls.map(([b]) => b.chaveIdempotencia)
    expect(chaves[0]).toBe(chaves[1])
    const [[base, original], [retry, recuperado]] = vi.mocked(correcaoExternaApi.corrigir).mock.calls
    expect(retry.versao).toBe(base.versao)
    expect(recuperado).toEqual(original)
  })

  it('conflito: recarrega a situação, mantém o formulário e não reenvia sozinho', async () => {
    vi.mocked(correcaoExternaApi.corrigir).mockRejectedValue(new ApiError('Mudou', 409, [], 'VERSAO_DESATUALIZADA'))
    const { onRecarregar } = montar()
    await userEvent.click(screen.getByRole('button', { name: 'Corrigir dados' }))
    await userEvent.type(screen.getByLabelText('Endereço novo da ocorrência'), 'Rua B')
    await userEvent.click(screen.getByRole('button', { name: 'Enviar correção' }))
    expect(await screen.findByText(/A solicitação mudou enquanto você preenchia/)).toBeInTheDocument()
    expect(onRecarregar).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('Endereço novo da ocorrência')).toHaveValue('Rua B')
    expect(correcaoExternaApi.corrigir).toHaveBeenCalledTimes(1)
  })

  it('CORRECAO_SEM_ALTERACOES exibe aviso específico e mantém o formulário editável', async () => {
    vi.mocked(correcaoExternaApi.corrigir).mockRejectedValueOnce(new ApiError('Sem alterações', 409, [], 'CORRECAO_SEM_ALTERACOES'))
    const { onRecarregar } = montar()
    await userEvent.click(screen.getByRole('button', { name: 'Corrigir dados' }))
    await userEvent.type(screen.getByLabelText('Telefone novo'), '7999990000')
    await userEvent.click(screen.getByRole('button', { name: 'Enviar correção' }))
    expect(await screen.findByText('Nenhum dado foi alterado em relação ao cadastro atual.')).toBeInTheDocument()
    expect(onRecarregar).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Telefone novo')).toBeEnabled()
  })

  it('credencial recusada limpa a tela', async () => {
    vi.mocked(correcaoExternaApi.corrigir).mockRejectedValue(new ApiError('Não autorizado', 401))
    const { onCredencialRecusada } = montar()
    await userEvent.click(screen.getByRole('button', { name: 'Corrigir dados' }))
    await userEvent.type(screen.getByLabelText('Telefone novo'), '7999990000')
    await userEvent.click(screen.getByRole('button', { name: 'Enviar correção' }))
    await waitFor(() => expect(onCredencialRecusada).toHaveBeenCalled())
  })

  it('pedir cancelamento exige motivo e ciência, e não diz que cancelou', async () => {
    vi.mocked(correcaoExternaApi.pedirCancelamento).mockResolvedValue(
      consulta({ versao: 4, podePedirCancelamento: false, pedidoCancelamento: { estado: 'PENDENTE', solicitadoEm: null, respostaPublica: null } }) as ConsultaPublica,
    )
    montar()
    await userEvent.click(screen.getByRole('button', { name: 'Pedir cancelamento' }))
    await userEvent.type(screen.getByLabelText('Por que você quer cancelar?'), 'Família providenciou')
    await userEvent.click(screen.getByRole('button', { name: 'Enviar pedido de cancelamento' }))
    expect(screen.getByText(/Confirme que entendeu/)).toBeInTheDocument()
    expect(correcaoExternaApi.pedirCancelamento).not.toHaveBeenCalled()
    await userEvent.click(screen.getByLabelText(/só é cancelado se a equipe aceitar/))
    await userEvent.click(screen.getByRole('button', { name: 'Enviar pedido de cancelamento' }))
    await waitFor(() => expect(correcaoExternaApi.pedirCancelamento).toHaveBeenCalledTimes(1))
    expect(vi.mocked(correcaoExternaApi.pedirCancelamento).mock.calls[0]![1]).toBe('Família providenciou')
    expect(screen.getByText(/Pedido de cancelamento registrado/)).toBeInTheDocument()
    expect(screen.queryByText(/cancelad[oa]\b(?! se)/i)).not.toBeInTheDocument()
  })

  it.each([
    ['PENDENTE', /O chamado continua ativo até a equipe decidir/],
    ['ACEITO', /A equipe aceitou o pedido de cancelamento/],
    ['NEGADO', /não aceitou o pedido de cancelamento/],
  ] as const)('mostra o pedido %s com a resposta pública', (estado, texto) => {
    montar({ podeCorrigir: false, podePedirCancelamento: false, pedidoCancelamento: { estado, solicitadoEm: null, respostaPublica: 'Resposta da equipe.' } })
    expect(screen.getByText(texto)).toBeInTheDocument()
    expect(screen.getByText('Resposta da equipe.')).toBeInTheDocument()
  })

  it('pedido pendente com chamado já encerrado não diz que o chamado continua ativo', () => {
    render(
      <AcoesSolicitacaoExterna
        consulta={{
          ...consulta({ podeCorrigir: false, podePedirCancelamento: false, pedidoCancelamento: { estado: 'PENDENTE', solicitadoEm: null, respostaPublica: null } }),
          estado: 'CANCELADA',
        }}
        protocolo="SVO-1"
        credencial="segredo"
        onAtualizada={vi.fn()}
        onCredencialRecusada={vi.fn()}
        onRecarregar={vi.fn(async () => true)}
        onOcupar={() => true}
        onLiberar={vi.fn()}
        onRestaurarFoco={vi.fn()}
        online
        bloqueada={false}
      />,
    )
    expect(screen.getByText(/O chamado já foi encerrado/)).toBeInTheDocument()
    expect(screen.queryByText(/continua ativo/)).not.toBeInTheDocument()
  })
})
