import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../services/api/http'
import { solicitacoesApi } from '../../services/api/solicitacoesApi'
import type { DisponibilidadeSolicitacao, SolicitacaoViagem } from '../../types/solicitacao'
import { ModalAnaliseSolicitacao } from './ModalAnaliseSolicitacao'

vi.mock('../../services/api/solicitacoesApi', () => ({
  solicitacoesApi: { consultarDisponibilidade: vi.fn() },
}))
vi.mock('../../services/api/roteiroAdministrativoApi', async (original) => ({
  ...(await original<typeof import('../../services/api/roteiroAdministrativoApi')>()),
  roteiroAdministrativoApi: {
    consultar: vi.fn(() => Promise.reject(new ApiError('Indisponível', 404, [], 'RECURSO_DESATIVADO'))),
    versoes: vi.fn(() => Promise.resolve([])),
    revisar: vi.fn(),
  },
}))

const consultarDisponibilidade = vi.mocked(solicitacoesApi.consultarDisponibilidade)

function adiavel<T>() {
  let resolver!: (valor: T) => void
  const promessa = new Promise<T>((resolve) => {
    resolver = resolve
  })
  return { promessa, resolver }
}

const solicitacao: SolicitacaoViagem = {
  id: 7,
  solicitante_id: 1,
  solicitante_nome: 'Maria Souza',
  origem: 'Sede',
  destino: 'Unidade Norte',
  finalidade: 'Reunião institucional',
  data_saida_desejada: '2026-11-20T08:00:00',
  data_chegada_desejada: '2026-11-20T18:00:00',
  status: 'PENDENTE_APROVACAO',
  unidade_nome: 'Unidade Central',
}

const disponibilidadeComVeiculos: DisponibilidadeSolicitacao = {
  veiculos_disponiveis: [
    { id: 1, placa: 'ABC1D23', modelo: 'Fiat Doblò', capacidade_maxima: 7, status: 'DISPONIVEL' },
    { id: 2, placa: 'EFG4H56', modelo: 'Renault Master', capacidade_maxima: 15, status: 'DISPONIVEL' },
  ],
  motoristas_disponiveis: [{ id: 10 }],
}

function renderizarModal(podeDecidir = true) {
  return render(
    <ModalAnaliseSolicitacao
      solicitacao={solicitacao}
      podeDecidir={podeDecidir}
      onClose={vi.fn()}
      onAprovar={vi.fn().mockResolvedValue(undefined)}
      onRecusar={vi.fn().mockResolvedValue(undefined)}
    />
  )
}

describe('ModalAnaliseSolicitacao - disponibilidade de veículos', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('lista os veículos disponíveis no período com modelo e capacidade', async () => {
    consultarDisponibilidade.mockResolvedValue(disponibilidadeComVeiculos)

    renderizarModal()

    expect(await screen.findByText('Veículos disponíveis no período')).toBeInTheDocument()
    expect(screen.getByText('Fiat Doblò')).toBeInTheDocument()
    expect(screen.getByText('Renault Master')).toBeInTheDocument()
    expect(screen.getByText('7 lugares')).toBeInTheDocument()
    expect(screen.getByText('15 lugares')).toBeInTheDocument()
    expect(consultarDisponibilidade).toHaveBeenCalledWith(7)
  })

  it('exibe o aviso de carregamento durante a consulta e o remove ao final', async () => {
    let resolver: (valor: DisponibilidadeSolicitacao) => void = () => {}
    consultarDisponibilidade.mockReturnValue(
      new Promise<DisponibilidadeSolicitacao>((resolve) => {
        resolver = resolve
      })
    )

    renderizarModal()

    expect(await screen.findByText(/Consultando disponibilidade no período/)).toBeInTheDocument()

    resolver(disponibilidadeComVeiculos)

    await waitFor(() =>
      expect(screen.queryByText(/Consultando disponibilidade no período/)).not.toBeInTheDocument()
    )
    expect(screen.getByText('Fiat Doblò')).toBeInTheDocument()
  })

  it('bloqueia o fechamento durante a aprovação e fecha após sucesso', async () => {
    const user = userEvent.setup()
    const aprovacao = adiavel<void>()
    const onClose = vi.fn()
    render(
      <ModalAnaliseSolicitacao
        solicitacao={solicitacao}
        podeDecidir
        onClose={onClose}
        onAprovar={vi.fn(() => aprovacao.promessa)}
        onRecusar={vi.fn()}
      />
    )

    await user.click(screen.getByRole('button', { name: /Aprovar Solicitação/i }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fechar painel' })).toBeDisabled())
    expect(screen.queryByRole('button', { name: 'Fechar' })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => aprovacao.resolver(undefined))
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })

  it('informa quando não há veículos disponíveis para o período', async () => {
    consultarDisponibilidade.mockResolvedValue({
      veiculos_disponiveis: [],
      motoristas_disponiveis: [],
    })

    renderizarModal()

    expect(
      await screen.findByText('Nenhum veículo disponível para o período solicitado.')
    ).toBeInTheDocument()
  })

  it('mostra o erro, mantém as ações e permite tentar novamente', async () => {
    const user = userEvent.setup()
    consultarDisponibilidade
      .mockRejectedValueOnce(new Error('Falha de rede'))
      .mockResolvedValueOnce(disponibilidadeComVeiculos)

    renderizarModal()

    expect(
      await screen.findByText(/Não foi possível consultar a disponibilidade: Falha de rede/)
    ).toBeInTheDocument()
    expect(screen.queryByText('Nenhum veículo disponível para o período solicitado.')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Aprovar Solicitação/i })).toBeEnabled()
    expect(screen.getByRole('button', { name: /Recusar/i })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))

    expect(await screen.findByText('Fiat Doblò')).toBeInTheDocument()
    expect(consultarDisponibilidade).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(/Não foi possível consultar a disponibilidade/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument()
  })

  it('para quem não decide (ex.: Gestor SVO) é só consulta: sem disponibilidade nem Aprovar/Recusar', () => {
    renderizarModal(false)

    expect(consultarDisponibilidade).not.toHaveBeenCalled()
    expect(screen.queryByText('Veículos disponíveis no período')).not.toBeInTheDocument()
    expect(screen.queryByText(/Consultando disponibilidade/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Aprovar/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Recusar/ })).not.toBeInTheDocument()
  })

  it('ignora a disponibilidade de A quando a resposta de B chega antes', async () => {
    const consultaA = adiavel<DisponibilidadeSolicitacao>()
    const consultaB = adiavel<DisponibilidadeSolicitacao>()
    consultarDisponibilidade
      .mockReturnValueOnce(consultaA.promessa)
      .mockReturnValueOnce(consultaB.promessa)
    const a = { ...solicitacao, id: 7, destino: 'Destino A' }
    const b = { ...solicitacao, id: 8, destino: 'Destino B' }
    const props = {
      podeDecidir: true,
      onClose: vi.fn(),
      onAprovar: vi.fn().mockResolvedValue(undefined),
      onRecusar: vi.fn().mockResolvedValue(undefined),
    }
    const view = render(
      <ModalAnaliseSolicitacao
        {...props}
        solicitacao={a}
        idSessao={1}
        contextoSessao="sessao-a"
      />
    )
    view.rerender(
      <ModalAnaliseSolicitacao
        {...props}
        solicitacao={b}
        idSessao={2}
        contextoSessao="sessao-b"
      />
    )

    await act(async () => consultaB.resolver({
      veiculos_disponiveis: [{ id: 2, placa: 'B222BBB', modelo: 'Veículo B', capacidade_maxima: 4, status: 'DISPONIVEL' }],
      motoristas_disponiveis: [{ id: 20 }],
    }))
    expect(await screen.findByText('Veículo B')).toBeInTheDocument()

    await act(async () => consultaA.resolver({
      veiculos_disponiveis: [{ id: 1, placa: 'A111AAA', modelo: 'Veículo A', capacidade_maxima: 2, status: 'DISPONIVEL' }],
      motoristas_disponiveis: [{ id: 10 }],
    }))

    expect(screen.getByText('Veículo B')).toBeInTheDocument()
    expect(screen.queryByText('Veículo A')).not.toBeInTheDocument()
  })

  it('descarta a consulta antiga ao fechar e reabrir o mesmo registro', async () => {
    const consultaAntiga = adiavel<DisponibilidadeSolicitacao>()
    const consultaNova = adiavel<DisponibilidadeSolicitacao>()
    consultarDisponibilidade
      .mockReturnValueOnce(consultaAntiga.promessa)
      .mockReturnValueOnce(consultaNova.promessa)
    const props = {
      podeDecidir: true,
      onClose: vi.fn(),
      onAprovar: vi.fn().mockResolvedValue(undefined),
      onRecusar: vi.fn().mockResolvedValue(undefined),
    }
    const view = render(
      <ModalAnaliseSolicitacao
        {...props}
        solicitacao={solicitacao}
        idSessao={1}
        contextoSessao="sessao-a"
      />
    )

    view.rerender(
      <ModalAnaliseSolicitacao
        {...props}
        solicitacao={null}
        idSessao={null}
        contextoSessao="sessao-a"
      />
    )
    view.rerender(
      <ModalAnaliseSolicitacao
        {...props}
        solicitacao={solicitacao}
        idSessao={2}
        contextoSessao="sessao-a"
      />
    )

    await act(async () => consultaAntiga.resolver({
      veiculos_disponiveis: [{ id: 1, placa: 'A111AAA', modelo: 'Disponibilidade antiga', capacidade_maxima: 2, status: 'DISPONIVEL' }],
      motoristas_disponiveis: [{ id: 10 }],
    }))
    expect(screen.queryByText('Disponibilidade antiga')).not.toBeInTheDocument()

    await act(async () => consultaNova.resolver({
      veiculos_disponiveis: [{ id: 2, placa: 'B222BBB', modelo: 'Disponibilidade atual', capacidade_maxima: 4, status: 'DISPONIVEL' }],
      motoristas_disponiveis: [{ id: 20 }],
    }))
    expect(await screen.findByText('Disponibilidade atual')).toBeInTheDocument()
    expect(screen.queryByText('Disponibilidade antiga')).not.toBeInTheDocument()
  })
})

describe('ModalAnaliseSolicitacao - justificativa da recusa', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    consultarDisponibilidade.mockResolvedValue(disponibilidadeComVeiculos)
  })

  function abrirRecusa() {
    const onRecusar = vi.fn().mockResolvedValue(undefined)
    const onClose = vi.fn()
    render(
      <ModalAnaliseSolicitacao
        solicitacao={solicitacao}
        podeDecidir
        onClose={onClose}
        onAprovar={vi.fn()}
        onRecusar={onRecusar}
      />
    )
    return { onRecusar, onClose }
  }

  it('o campo é obrigatório e limitado a 200 caracteres', async () => {
    const user = userEvent.setup()
    abrirRecusa()

    await user.click(screen.getByRole('button', { name: /Recusar/ }))

    const campo = screen.getByLabelText(/Justificativa da Recusa \*/)
    expect(campo).toBeRequired()
    expect(campo).toHaveAttribute('maxLength', '200')
  })

  it('Escape não descarta a justificativa de recusa', async () => {
    const user = userEvent.setup()
    const { onClose } = abrirRecusa()
    await user.click(screen.getByRole('button', { name: /Recusar/ }))
    const campo = screen.getByLabelText(/Justificativa da Recusa/)
    await user.type(campo, 'Sem veículo no período')

    await user.keyboard('{Escape}')
    expect(campo).toHaveValue('Sem veículo no período')
    expect(screen.getByRole('dialog', { name: /Solicitação #7/ })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each([
    ['vazia', ''],
    ['só com espaços', '   '],
  ])('não confirma a recusa com justificativa %s', async (_caso, texto) => {
    const user = userEvent.setup()
    const { onRecusar, onClose } = abrirRecusa()

    await user.click(screen.getByRole('button', { name: /Recusar/ }))
    if (texto) await user.type(screen.getByLabelText(/Justificativa da Recusa/), texto)
    await user.click(screen.getByRole('button', { name: 'Confirmar Recusa' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Informe a justificativa da recusa.')
    expect(screen.getByLabelText(/Justificativa da Recusa/)).toHaveAttribute('aria-invalid', 'true')
    expect(onRecusar).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('confirma a recusa com a justificativa sem espaços nas pontas', async () => {
    const user = userEvent.setup()
    const { onRecusar, onClose } = abrirRecusa()

    await user.click(screen.getByRole('button', { name: /Recusar/ }))
    await user.type(screen.getByLabelText(/Justificativa da Recusa/), '  Sem veículo no período  ')
    await user.click(screen.getByRole('button', { name: 'Confirmar Recusa' }))

    await waitFor(() => expect(onRecusar).toHaveBeenCalledWith(7, 'Sem veículo no período'))
    expect(onClose).toHaveBeenCalled()
  })
})
