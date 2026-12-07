import { act, fireEvent, render as renderBase, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RECURSOS_BACKEND } from '../config/recursosBackend';

import TriagemSvoPage from './TriagemSvoPage';
import { DrawerTriagemSvo } from './triagemSvo/DrawerTriagemSvo';
import { solicitacoesSvoApi, type DetalhesExternosTriagem, type RespostaRevelacaoDocumentos } from '../services/api/solicitacoesSvoApi';
import { ApiError } from '../services/api/http';
import type {
  ConfirmacaoSvo,
  ListaSolicitacoesSvo,
  OrdemSvo,
  SolicitacaoSvo,
  SolicitacaoSvoDetalhada,
} from '../types/solicitacaoSvo';

vi.mock('../services/api/solicitacoesSvoApi', () => ({
  solicitacoesSvoApi: {
    listar: vi.fn(),
    buscarPorId: vi.fn(),
    confirmar: vi.fn(),
    recusar: vi.fn(),
    excluir: vi.fn(),
    iniciarAnalise: vi.fn(),
    decidirCancelamento: vi.fn(),
    detalhesExternos: vi.fn(),
    revelarDadosExternos: vi.fn(),
    registrarVerificacao: vi.fn(),
    corrigirLocal: vi.fn(),
    emitirRecuperacaoAcesso: vi.fn(),
  },
}));

const sessao = vi.hoisted(() => ({ perfil: 'GESTOR_SVO', usuarioId: 1, versaoSessao: 0 }));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    usuario: { id: sessao.usuarioId, nome: 'Gestor SVO', perfil: sessao.perfil },
    versaoSessao: sessao.versaoSessao,
    temPerfil: (...perfis: string[]) => perfis.includes(sessao.perfil),
  }),
}));

// O drawer tem atalho (Link) para Viagens > SVO
const render = (ui: ReactElement) => renderBase(ui, { wrapper: MemoryRouter });

const api = vi.mocked(solicitacoesSvoApi);

const solicitacao = (id: number, extra: Partial<SolicitacaoSvo> = {}): SolicitacaoSvo => ({
  id,
  registrante_id: 4,
  dados_solicitante: `Familiar ${id} - (79) 99999-0000`,
  local_ocorrencia: `Rua ${id}, Aracaju`,
  material_sensivel: false,
  status: 'EM_TRIAGEM',
  observacoes: null,
  criado_em: '2026-11-12T12:00:00.000Z',
  confirmado_por: null,
  confirmado_em: null,
  ...extra,
});

const ordem = (id: number, solicitacaoId: number): OrdemSvo => ({
  id,
  solicitacao_id: solicitacaoId,
  status: 'AGUARDANDO_ALOCACAO',
  veiculo_id: null,
  motorista_id: null,
  equipe_id: null,
  capacidade_utilizada: 1,
});

const lista = (
  dados: SolicitacaoSvo[],
  pagina = 1,
  total = dados.length,
): ListaSolicitacoesSvo => ({
  dados,
  paginacao: { pagina, limite: 20, total, totalPaginas: Math.ceil(total / 20) },
});

async function abrirSolicitacao(id: number) {
  await userEvent.click(await screen.findByRole('button', { name: `Analisar solicitação ${id}` }));
  return screen.findByRole('dialog');
}

function detalhesExternosSinteticos(): DetalhesExternosTriagem {
  return {
    tipo_solicitante: 'INSTITUICAO',
    nome_instituicao: 'Hospital Regional Sintetico',
    nome_solicitante: 'Responsavel Sintetico',
    telefone_solicitante: '(79) 98888-1122',
    email_solicitante: 'triagem@example.invalid',
    documento_solicitante: { tipo: 'CNPJ', titular: 'INSTITUICAO', valor_mascarado: '**.***.123/0001-**' },
    nome_falecido: 'Paciente Sintetico',
    documento_falecido_mascarado: 'PR********55',
    possui_documento_falecido: true,
    data_hora_ocorrencia: '2026-12-05T12:00:00.000Z',
    descricao_ocorrencia: 'Descricao externa sintetica.',
    local_ocorrencia: 'Av. Sintetica, Aracaju',
    local_lat: -10.9167,
    local_lng: -37.0717,
    numero_imovel: '400',
    sem_numero_imovel: false,
    complemento_ocorrencia: 'Ala Norte',
    ponto_referencia: 'Portaria',
    latitude_ocorrencia: -10.9167,
    longitude_ocorrencia: -37.0717,
    fora_area_cobertura: true,
    possui_informacoes_medicas: true,
    versao_aviso_privacidade: '2026-11-v1',
    versao_dados: 2,
    versao_conferida: null,
  };
}

function respostaDocumentos(id: number, valor: string, falecido: string): RespostaRevelacaoDocumentos {
  return {
    solicitacao_id: id,
    escopo: 'DOCUMENTOS',
    documento_solicitante: { tipo: 'CNPJ', titular: 'INSTITUICAO', valor, valor_formatado: valor },
    documento_falecido: falecido,
  };
}

async function confirmarRevelacao(painel: HTMLElement, botao: string) {
  await userEvent.click(within(painel).getByRole('button', { name: botao }));
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar acesso' }));
}

function promessaControlada<T>() {
  let resolve!: (valor: T) => void;
  let reject!: (erro: unknown) => void;
  const promise = new Promise<T>((resolver, rejeitar) => {
    resolve = resolver;
    reject = rejeitar;
  });
  return { promise, resolve, reject };
}

describe('TriagemSvoPage', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    sessao.perfil = 'GESTOR_SVO';
    sessao.usuarioId = 1;
    sessao.versaoSessao = 0;
    RECURSOS_BACKEND.recusaSvo = false;
  });

  afterEach(() => {
    RECURSOS_BACKEND.recusaSvo = true;
  });

  it('lista as solicitações em triagem por padrão', async () => {
    api.listar.mockResolvedValue(
      lista([solicitacao(2, { material_sensivel: true }), solicitacao(1)]),
    );

    render(<TriagemSvoPage />);

    expect(await screen.findByText('Rua 2, Aracaju')).toBeInTheDocument();
    expect(api.listar).toHaveBeenCalledWith(
      { pagina: 1, limite: 20, status: 'EM_TRIAGEM' },
      expect.any(AbortSignal),
    );
    expect(screen.queryByText('Material sensível')).not.toBeInTheDocument();
    expect(screen.getAllByText('Aguardando análise').length).toBeGreaterThan(0);
  });

  it('informa quando não há solicitações aguardando triagem', async () => {
    api.listar.mockResolvedValue(lista([]));

    render(<TriagemSvoPage />);

    expect(await screen.findByText('Nenhuma solicitação aguardando triagem.')).toBeInTheDocument();
  });

  it('filtra por status e permite ver todas', async () => {
    api.listar.mockResolvedValue(lista([]));
    render(<TriagemSvoPage />);
    await screen.findByText('Nenhuma solicitação aguardando triagem.');

    const filtro = screen.getByRole('combobox', { name: 'Filtrar por status' });
    await userEvent.selectOptions(filtro, 'CONFIRMADA');
    await waitFor(() =>
      expect(api.listar).toHaveBeenLastCalledWith(
        { pagina: 1, limite: 20, status: 'CONFIRMADA' },
        expect.any(AbortSignal),
      ),
    );

    await userEvent.selectOptions(filtro, 'TODAS');
    await waitFor(() =>
      expect(api.listar).toHaveBeenLastCalledWith(
        { pagina: 1, limite: 20, status: undefined },
        expect.any(AbortSignal),
      ),
    );
  });

  it('em falha de comunicação mostra o erro e permite tentar novamente', async () => {
    api.listar.mockRejectedValueOnce(new ApiError('Não foi possível conectar ao servidor.', 0));
    api.listar.mockResolvedValueOnce(lista([solicitacao(5)]));

    render(<TriagemSvoPage />);

    expect(await screen.findByText('Não foi possível conectar ao servidor.')).toBeInTheDocument();
    // A falha não é apresentada como lista vazia
    expect(screen.queryByText('Nenhuma solicitação aguardando triagem.')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByText('Rua 5, Aracaju')).toBeInTheDocument();
  });

  it('sem permissão não oferece nova tentativa', async () => {
    api.listar.mockRejectedValue(new ApiError('Acesso negado', 403));

    render(<TriagemSvoPage />);

    expect(
      await screen.findByText('Você não tem permissão para consultar as solicitações SVO.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument();
  });

  it('exibe os dados da solicitação para análise, ainda sem ordem', async () => {
    api.listar.mockResolvedValue(lista([solicitacao(7)]));
    api.buscarPorId.mockResolvedValue({
      ...solicitacao(7, { observacoes: 'Óbito em domicílio', material_sensivel: true }),
      ordem: null,
    });

    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(7);

    expect(await within(painel).findByText('Familiar 7 - (79) 99999-0000')).toBeInTheDocument();
    expect(within(painel).getByText('Óbito em domicílio')).toBeInTheDocument();
    expect(within(painel).queryByText('Material sensível')).not.toBeInTheDocument();
    expect(
      within(painel).getByText('A ordem é gerada pelo servidor quando a solicitação é confirmada.'),
    ).toBeInTheDocument();
    expect(api.buscarPorId).toHaveBeenCalledWith(7);
  });

  it('confirma e mostra a ordem de coleta devolvida pela API', async () => {
    api.listar.mockResolvedValue(lista([solicitacao(7)]));
    api.buscarPorId.mockResolvedValue({ ...solicitacao(7), ordem: null });
    let concluir: (valor: ConfirmacaoSvo) => void = () => {};
    api.confirmar.mockReturnValue(new Promise((resolve) => (concluir = resolve)));

    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(7);
    await userEvent.click(
      await within(painel).findByRole('button', { name: 'Confirmar e gerar ordem' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar' }));

    // Enquanto a API não responde, nenhuma ordem é exibida e não há como reenviar
    expect(screen.getByRole('button', { name: 'Processando...' })).toBeDisabled();
    expect(within(painel).queryByText(/Ordem #/)).not.toBeInTheDocument();

    concluir({
      solicitacao: solicitacao(7, {
        status: 'CONFIRMADA',
        confirmado_por: 4,
        confirmado_em: '2026-11-12T13:00:00.000Z',
      }),
      ordem: ordem(31, 7),
    });

    expect(await within(painel).findByText('Ordem #31')).toBeInTheDocument();
    expect(within(painel).getByText('Aguardando alocação')).toBeInTheDocument();
    expect(
      within(painel).getByText(/Ordem de coleta #31 gerada pelo servidor/),
    ).toBeInTheDocument();
    expect(within(painel).getByText('Confirmada')).toBeInTheDocument();
    // Já confirmada: a ação some
    expect(
      within(painel).queryByRole('button', { name: 'Confirmar e gerar ordem' }),
    ).not.toBeInTheDocument();
    expect(api.confirmar).toHaveBeenCalledTimes(1);
    expect(api.confirmar).toHaveBeenCalledWith(7);
    // A lista é recarregada para refletir o novo status
    await waitFor(() => expect(api.listar).toHaveBeenCalledTimes(2));
  });

  it('em falha de confirmação não apresenta ordem e permite tentar de novo', async () => {
    api.listar.mockResolvedValue(lista([solicitacao(7)]));
    api.buscarPorId.mockResolvedValue({ ...solicitacao(7), ordem: null });
    api.confirmar.mockRejectedValueOnce(
      new ApiError('Servidor indisponível. Tente novamente em instantes.', 503),
    );

    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(7);
    await userEvent.click(
      await within(painel).findByRole('button', { name: 'Confirmar e gerar ordem' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar' }));

    expect(
      await within(painel).findByText('Servidor indisponível. Tente novamente em instantes.'),
    ).toBeInTheDocument();
    expect(within(painel).queryByText(/Ordem #/)).not.toBeInTheDocument();
    expect(within(painel).queryByText('Solicitação confirmada')).not.toBeInTheDocument();
    expect(within(painel).getByRole('button', { name: 'Confirmar e gerar ordem' })).toBeEnabled();
  });

  it('em conflito (409) mostra o motivo e o estado atual vindo da API', async () => {
    api.listar.mockResolvedValue(lista([solicitacao(7)]));
    api.buscarPorId
      .mockResolvedValueOnce({ ...solicitacao(7), ordem: null })
      // Outra pessoa confirmou antes: a API já tem a ordem
      .mockResolvedValueOnce({ ...solicitacao(7, { status: 'CONFIRMADA' }), ordem: ordem(40, 7) });
    api.confirmar.mockRejectedValueOnce(
      new ApiError('O estado da ordem não corresponde ao da solicitação SVO', 409),
    );

    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(7);
    await userEvent.click(
      await within(painel).findByRole('button', { name: 'Confirmar e gerar ordem' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar' }));

    expect(
      await within(painel).findByText('O estado da ordem não corresponde ao da solicitação SVO'),
    ).toBeInTheDocument();
    expect(await within(painel).findByText('Ordem #40')).toBeInTheDocument();
    // Não é apresentada como confirmada nesta tela
    expect(within(painel).queryByText('Solicitação confirmada')).not.toBeInTheDocument();
    expect(
      within(painel).queryByRole('button', { name: 'Confirmar e gerar ordem' }),
    ).not.toBeInTheDocument();
    expect(api.buscarPorId).toHaveBeenCalledTimes(2);
  });

  it('ignora confirmacao anterior ao trocar de solicitacao', async () => {
    api.buscarPorId.mockImplementation(async (id) => ({
      ...solicitacao(id),
      ordem: null,
    }));

    let resolver!: (valor: ConfirmacaoSvo) => void;
    api.confirmar.mockImplementation(
      () => new Promise<ConfirmacaoSvo>((resolve) => {
        resolver = resolve;
      }),
    );

    const onAtualizada = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <DrawerTriagemSvo solicitacaoId={7} onClose={onClose} onAtualizada={onAtualizada} />,
    );

    const painel = await screen.findByRole('dialog');
    expect(await within(painel).findByText('Familiar 7 - (79) 99999-0000')).toBeInTheDocument();

    await userEvent.click(
      within(painel).getByRole('button', { name: 'Confirmar e gerar ordem' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar' }));

    expect(api.confirmar).toHaveBeenCalledWith(7);

    rerender(
      <DrawerTriagemSvo solicitacaoId={8} onClose={onClose} onAtualizada={onAtualizada} />,
    );

    expect(await within(painel).findByText('Familiar 8 - (79) 99999-0000')).toBeInTheDocument();

    await act(async () => {
      resolver({
        solicitacao: solicitacao(7, { status: 'CONFIRMADA' }),
        ordem: ordem(31, 7),
      });
    });

    expect(within(painel).getByText('Familiar 8 - (79) 99999-0000')).toBeInTheDocument();
    expect(within(painel).queryByText('Ordem #31')).not.toBeInTheDocument();
    expect(within(painel).queryByText('Solicitação confirmada')).not.toBeInTheDocument();
    expect(
      within(painel).getByRole('button', { name: 'Confirmar e gerar ordem' }),
    ).toBeEnabled();
    expect(onAtualizada).not.toHaveBeenCalled();
  });

  it.each([['ACEITO', 'Aceitar cancelamento'], ['NEGADO', 'Recusar cancelamento']] as const)('avisa sobre duplicidade e registra decisão %s pelo servidor', async (decisao, botao) => {
    const externo = solicitacao(5, { canal_origem: 'EXTERNA', registrante_id: null });
    api.listar.mockResolvedValue(lista([externo]));
    api.buscarPorId.mockResolvedValue({ ...externo, ordem: null, possivel_duplicidade: true,
      pedido_cancelamento: { cancelamento_status: 'PENDENTE', cancelamento_motivo: 'Pedido sintético', cancelamento_solicitado_em: null, cancelamento_justificativa_decisao: null, cancelamento_mensagem_publica: null } });
    api.decidirCancelamento.mockResolvedValue({ solicitacao_id: 5, cancelamento_status: decisao, versao_dados: 2 });
    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(5);
    expect(await within(painel).findByText(/Possível duplicidade/)).toBeInTheDocument();
    expect(within(painel).getByRole('button', { name: 'Confirmar e gerar ordem' })).toBeEnabled();
    expect(within(painel).getByText(/não cancela o atendimento automaticamente/)).toBeInTheDocument();
    await userEvent.type(within(painel).getByLabelText('Justificativa interna *'), 'Decisão interna');
    await userEvent.click(within(painel).getByRole('button', { name: botao }));
    expect(api.decidirCancelamento).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar decisão' }));
    expect(api.decidirCancelamento).toHaveBeenCalledWith(5, { decisao, justificativa_interna: 'Decisão interna' });
  });

  it('limpa o detalhe quando a confirmação perde autorização', async () => {
    api.listar.mockResolvedValue(lista([solicitacao(5)]));
    api.buscarPorId.mockResolvedValue({ ...solicitacao(5), ordem: null });
    api.confirmar.mockRejectedValue(new ApiError('Acesso revogado', 403));
    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(5);
    await userEvent.click(await within(painel).findByRole('button', { name: 'Confirmar e gerar ordem' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Confirmar solicitação SVO' })).getByRole('button', { name: 'Confirmar' }));
    expect(await within(painel).findByText('Acesso revogado')).toBeInTheDocument();
    expect(within(painel).queryByText('Familiar 5 - (79) 99999-0000')).not.toBeInTheDocument();
    expect(within(painel).queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument();
  });

  it('consulta detalhes somente sob demanda, exibe documentos mascarados e registra conferência manual explícita', async () => {
    const externo = solicitacao(5, { canal_origem: 'EXTERNA', registrante_id: null });
    api.listar.mockResolvedValue(lista([externo]));
    api.buscarPorId.mockResolvedValue({ ...externo, ordem: null });
    api.detalhesExternos.mockResolvedValue({
      tipo_solicitante: 'PESSOA_FISICA',
      nome_instituicao: null,
      nome_solicitante: 'Maria Sintetica',
      telefone_solicitante: '(79) 99999-0000',
      email_solicitante: 'maria@example.invalid',
      documento_solicitante: { tipo: 'CPF', titular: 'SOLICITANTE', valor_mascarado: '***.982.247-**' },
      nome_falecido: 'Joao Falecido',
      documento_falecido_mascarado: null,
      possui_documento_falecido: false,
      data_hora_ocorrencia: '2026-11-12T12:00:00.000Z',
      descricao_ocorrencia: 'Ocorrencia em domicilio.',
      numero_imovel: '10',
      sem_numero_imovel: false,
      complemento_ocorrencia: null,
      ponto_referencia: null,
      latitude_ocorrencia: null,
      longitude_ocorrencia: null,
      fora_area_cobertura: false,
      possui_informacoes_medicas: false,
      versao_aviso_privacidade: '2026-11-v1',
      versao_dados: 1,
      versao_conferida: null,
      local_ocorrencia: 'Rua A',
      local_lat: null,
      local_lng: null,
    });
    api.registrarVerificacao.mockResolvedValue({ solicitacao_id: 5, registrada: true, versao: 1 });
    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(5);
    expect(api.detalhesExternos).not.toHaveBeenCalled();
    await userEvent.click(await within(painel).findByRole('button', { name: 'Consultar detalhes externos' }));
    expect(await within(painel).findByText('Pessoa Física')).toBeInTheDocument();
    expect(within(painel).getByText('Maria Sintetica')).toBeInTheDocument();
    expect(within(painel).getByText('***.982.247-**')).toBeInTheDocument();
    expect(within(painel).getByText('Joao Falecido')).toBeInTheDocument();
    expect(within(painel).getByText('Ocorrencia em domicilio.')).toBeInTheDocument();
    expect(within(painel).queryByRole('button', { name: 'Consultar informações médicas' })).not.toBeInTheDocument();
    await userEvent.click(within(painel).getByRole('button', { name: 'Registrar conferência manual' }));
    expect(api.registrarVerificacao).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar' }));
    expect(await within(painel).findByText('Conferência manual registrada. Versão 1.')).toBeInTheDocument();
    expect(api.registrarVerificacao).toHaveBeenCalledWith(5, 1);
  });

  it('SCRUM-411: revela documentos completos e informações médicas apenas após confirmação explícita, permite ocultar e limpa estado em 403/troca de registro', async () => {
    const externo = solicitacao(5, { canal_origem: 'EXTERNA', registrante_id: null });
    api.buscarPorId.mockImplementation(async (id) => ({
      ...solicitacao(id, { canal_origem: 'EXTERNA', registrante_id: null }),
      ordem: null,
    }));
    api.detalhesExternos.mockResolvedValue({
      tipo_solicitante: 'INSTITUICAO',
      nome_instituicao: 'Hospital Regional Sintetico',
      nome_solicitante: 'Responsavel Clinico',
      telefone_solicitante: '(79) 98888-1122',
      email_solicitante: 'triagem@hospital.invalid',
      documento_solicitante: {
        tipo: 'CNPJ',
        titular: 'INSTITUICAO',
        valor_mascarado: '**.***.123/0001-**',
      },
      nome_falecido: 'Paciente Sintetico',
      documento_falecido_mascarado: 'PR********55',
      possui_documento_falecido: true,
      data_hora_ocorrencia: '2026-12-05T12:00:00.000Z',
      descricao_ocorrencia: 'Encaminhamento institucional.',
      numero_imovel: '400',
      sem_numero_imovel: false,
      complemento_ocorrencia: 'Ala Norte',
      ponto_referencia: 'Portaria',
      latitude_ocorrencia: -10.9167,
      longitude_ocorrencia: -37.0717,
      fora_area_cobertura: true,
      possui_informacoes_medicas: true,
      versao_aviso_privacidade: '2026-11-v1',
      versao_dados: 2,
      versao_conferida: null,
      local_ocorrencia: 'Av. Sintetica, Aracaju',
      local_lat: -10.9167,
      local_lng: -37.0717,
    });
    api.revelarDadosExternos
      .mockResolvedValueOnce({
        solicitacao_id: 5,
        escopo: 'DOCUMENTOS',
        documento_solicitante: {
          tipo: 'CNPJ',
          titular: 'INSTITUICAO',
          valor: '00ABC123000186',
          valor_formatado: '00.ABC.123/0001-86',
        },
        documento_falecido: 'PRONT-88776655',
      })
      .mockResolvedValueOnce({
        solicitacao_id: 5,
        escopo: 'INFORMACOES_MEDICAS',
        informacoes_medicas: 'Observacao clinica sensivel',
      });

    const { rerender } = render(
      <DrawerTriagemSvo solicitacaoId={externo.id} onClose={vi.fn()} onAtualizada={vi.fn()} />,
    );
    const painel = await screen.findByRole('dialog');
    await userEvent.click(await within(painel).findByRole('button', { name: 'Consultar detalhes externos' }));

    expect(await within(painel).findByText('Hospital Regional Sintetico')).toBeInTheDocument();
    expect(within(painel).getByText('**.***.123/0001-**')).toBeInTheDocument();
    expect(within(painel).getByText('PR********55')).toBeInTheDocument();
    expect(within(painel).getByText(/Fora da área padrão de Sergipe/)).toBeInTheDocument();
    expect(within(painel).queryByText('00.ABC.123/0001-86')).not.toBeInTheDocument();
    expect(within(painel).queryByText('Observacao clinica sensivel')).not.toBeInTheDocument();

    // Revela documentos completos mediante confirmação explícita
    await userEvent.click(within(painel).getByRole('button', { name: 'Revelar documentos completos' }));
    expect(api.revelarDadosExternos).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar acesso' }));
    expect(api.revelarDadosExternos).toHaveBeenCalledWith(5, {
      escopo: 'DOCUMENTOS',
      finalidade: 'CONFERENCIA_IDENTIFICACAO',
    });
    expect(await within(painel).findByText('00.ABC.123/0001-86')).toBeInTheDocument();
    expect(within(painel).getByText('PRONT-88776655')).toBeInTheDocument();

    // Revela informações médicas mediante confirmação separada
    await userEvent.click(within(painel).getByRole('button', { name: 'Consultar informações médicas' }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar acesso' }));
    expect(api.revelarDadosExternos).toHaveBeenCalledWith(5, {
      escopo: 'INFORMACOES_MEDICAS',
      finalidade: 'TRIAGEM_CLINICA_SVO',
    });
    expect(await within(painel).findByText('Observacao clinica sensivel')).toBeInTheDocument();

    // Ocultar documentos volta imediatamente para o valor mascarado
    await userEvent.click(within(painel).getByRole('button', { name: 'Ocultar documentos completos' }));
    expect(within(painel).queryByText('00.ABC.123/0001-86')).not.toBeInTheDocument();
    expect(within(painel).getByText('**.***.123/0001-**')).toBeInTheDocument();

    // Trocar de solicitação limpa os dados revelados em memória
    rerender(<DrawerTriagemSvo solicitacaoId={6} onClose={vi.fn()} onAtualizada={vi.fn()} />);
    await waitFor(() => expect(api.buscarPorId).toHaveBeenCalledWith(6));
    expect(within(painel).queryByText('Observacao clinica sensivel')).not.toBeInTheDocument();
    expect(within(painel).queryByText('Hospital Regional Sintetico')).not.toBeInTheDocument();
  });

  it('SCRUM-411: 404 em qualquer escopo remove documentos, informações médicas e snapshot externo', async () => {
    const externo = solicitacao(5, { canal_origem: 'EXTERNA', registrante_id: null });
    api.buscarPorId.mockResolvedValue({ ...externo, ordem: null });
    api.detalhesExternos.mockResolvedValue(detalhesExternosSinteticos());
    api.revelarDadosExternos
      .mockResolvedValueOnce(respostaDocumentos(5, '00.ABC.123/0001-86', 'PRONT-88776655'))
      .mockRejectedValueOnce(new ApiError('Dados externos indisponíveis', 404))
      .mockResolvedValueOnce({ solicitacao_id: 5, escopo: 'INFORMACOES_MEDICAS', informacoes_medicas: 'Nota clinica sintetica' })
      .mockRejectedValueOnce(new ApiError('Dados externos indisponíveis', 404));

    render(<DrawerTriagemSvo solicitacaoId={5} onClose={vi.fn()} onAtualizada={vi.fn()} />);
    const painel = await screen.findByRole('dialog');
    await userEvent.click(await within(painel).findByRole('button', { name: 'Consultar detalhes externos' }));
    await within(painel).findByText('Hospital Regional Sintetico');

    await confirmarRevelacao(painel, 'Revelar documentos completos');
    expect(await within(painel).findByText('00.ABC.123/0001-86')).toBeInTheDocument();
    await confirmarRevelacao(painel, 'Consultar informações médicas');
    expect(await within(painel).findByText('Dados externos indisponíveis')).toBeInTheDocument();
    expect(within(painel).queryByText('00.ABC.123/0001-86')).not.toBeInTheDocument();
    expect(within(painel).queryByText('PRONT-88776655')).not.toBeInTheDocument();
    expect(within(painel).queryByText('Hospital Regional Sintetico')).not.toBeInTheDocument();
    expect(within(painel).queryByText('Descricao externa sintetica.')).not.toBeInTheDocument();

    await userEvent.click(within(painel).getByRole('button', { name: 'Consultar detalhes externos' }));
    await within(painel).findByText('Hospital Regional Sintetico');
    await confirmarRevelacao(painel, 'Consultar informações médicas');
    expect(await within(painel).findByText('Nota clinica sintetica')).toBeInTheDocument();
    await confirmarRevelacao(painel, 'Revelar documentos completos');
    expect(await within(painel).findByText('Dados externos indisponíveis')).toBeInTheDocument();
    expect(within(painel).queryByText('Nota clinica sintetica')).not.toBeInTheDocument();
    expect(within(painel).queryByText('Hospital Regional Sintetico')).not.toBeInTheDocument();
  });

  it.each([401, 403])('limpa documentos e snapshot quando a sessão perde acesso (%s)', async (status) => {
    const externo = solicitacao(5, { canal_origem: 'EXTERNA', registrante_id: null });
    api.buscarPorId.mockResolvedValue({ ...externo, ordem: null });
    api.detalhesExternos.mockResolvedValue(detalhesExternosSinteticos());
    api.revelarDadosExternos
      .mockResolvedValueOnce(respostaDocumentos(5, '00.ABC.123/0001-86', 'PRONT-88776655'))
      .mockRejectedValueOnce(new ApiError('Acesso revogado', status));

    render(<DrawerTriagemSvo solicitacaoId={5} onClose={vi.fn()} onAtualizada={vi.fn()} />);
    const painel = await screen.findByRole('dialog');
    await userEvent.click(await within(painel).findByRole('button', { name: 'Consultar detalhes externos' }));
    await within(painel).findByText('Hospital Regional Sintetico');
    await confirmarRevelacao(painel, 'Revelar documentos completos');
    expect(await within(painel).findByText('00.ABC.123/0001-86')).toBeInTheDocument();

    await confirmarRevelacao(painel, 'Consultar informações médicas');
    expect(await within(painel).findByText('Acesso revogado')).toBeInTheDocument();
    expect(within(painel).queryByText('00.ABC.123/0001-86')).not.toBeInTheDocument();
    expect(within(painel).queryByText('PRONT-88776655')).not.toBeInTheDocument();
    expect(within(painel).queryByText('Hospital Regional Sintetico')).not.toBeInTheDocument();
    expect(within(painel).queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument();
  });

  it('SCRUM-411: conflito de versão descarta revelações e recarrega apenas a projeção mascarada', async () => {
    const externo = solicitacao(5, { canal_origem: 'EXTERNA', registrante_id: null });
    api.buscarPorId.mockResolvedValue({ ...externo, ordem: null });
    api.detalhesExternos.mockResolvedValue(detalhesExternosSinteticos());
    api.revelarDadosExternos
      .mockResolvedValueOnce(respostaDocumentos(5, '00.ABC.123/0001-86', 'PRONT-88776655'))
      .mockRejectedValueOnce(new ApiError('Os dados foram atualizados. Consulte novamente.', 409, [], 'VERSAO_DESATUALIZADA'))
      .mockResolvedValueOnce(respostaDocumentos(5, '00.ABC.123/0001-86', 'PRONT-88776655'));

    render(<DrawerTriagemSvo solicitacaoId={5} onClose={vi.fn()} onAtualizada={vi.fn()} />);
    const painel = await screen.findByRole('dialog');
    await userEvent.click(await within(painel).findByRole('button', { name: 'Consultar detalhes externos' }));
    await within(painel).findByText('Hospital Regional Sintetico');
    await confirmarRevelacao(painel, 'Revelar documentos completos');
    expect(await within(painel).findByText('00.ABC.123/0001-86')).toBeInTheDocument();

    await confirmarRevelacao(painel, 'Consultar informações médicas');
    expect(await within(painel).findByText('Dados atualizados. Confira a versão atual antes de decidir novamente.')).toBeInTheDocument();
    expect(api.detalhesExternos).toHaveBeenCalledTimes(2);
    expect(within(painel).queryByText('00.ABC.123/0001-86')).not.toBeInTheDocument();
    expect(within(painel).queryByText('PRONT-88776655')).not.toBeInTheDocument();
    expect(within(painel).getByText('**.***.123/0001-**')).toBeInTheDocument();

    await confirmarRevelacao(painel, 'Revelar documentos completos');
    expect(await within(painel).findByText('00.ABC.123/0001-86')).toBeInTheDocument();
    expect(api.revelarDadosExternos).toHaveBeenCalledTimes(3);
  });

  it.each(['sucesso', '404'] as const)('ignora resposta %s atrasada da solicitação anterior após abrir outra', async (resultado) => {
    const pendente = promessaControlada<RespostaRevelacaoDocumentos>();
    api.buscarPorId.mockImplementation(async (id) => ({
      ...solicitacao(id, { canal_origem: 'EXTERNA', registrante_id: null }),
      ordem: null,
    }));
    api.detalhesExternos.mockResolvedValue(detalhesExternosSinteticos());
    api.revelarDadosExternos
      .mockImplementationOnce(() => pendente.promise)
      .mockResolvedValueOnce(respostaDocumentos(6, 'CNPJ-B-6', 'DOC-B-6'));

    const { rerender } = render(<DrawerTriagemSvo solicitacaoId={5} onClose={vi.fn()} onAtualizada={vi.fn()} />);
    const painel = await screen.findByRole('dialog');
    await userEvent.click(await within(painel).findByRole('button', { name: 'Consultar detalhes externos' }));
    await within(painel).findByText('Hospital Regional Sintetico');
    await confirmarRevelacao(painel, 'Revelar documentos completos');
    await waitFor(() => expect(api.revelarDadosExternos).toHaveBeenCalledTimes(1));

    rerender(<DrawerTriagemSvo solicitacaoId={6} onClose={vi.fn()} onAtualizada={vi.fn()} />);
    await waitFor(() => expect(api.buscarPorId).toHaveBeenCalledWith(6));
    await userEvent.click(await within(painel).findByRole('button', { name: 'Consultar detalhes externos' }));
    await within(painel).findByText('Hospital Regional Sintetico');
    await confirmarRevelacao(painel, 'Revelar documentos completos');
    expect(await within(painel).findByText('CNPJ-B-6')).toBeInTheDocument();

    if (resultado === 'sucesso') {
      await act(async () => pendente.resolve(respostaDocumentos(5, 'CNPJ-A-5', 'DOC-A-5')));
    } else {
      await act(async () => pendente.reject(new ApiError('Dados externos indisponíveis', 404)));
    }

    expect(within(painel).getByText('CNPJ-B-6')).toBeInTheDocument();
    expect(within(painel).getByText('DOC-B-6')).toBeInTheDocument();
    expect(within(painel).queryByText('CNPJ-A-5')).not.toBeInTheDocument();
    expect(within(painel).queryByText('DOC-A-5')).not.toBeInTheDocument();
    expect(within(painel).queryByText('Dados externos indisponíveis')).not.toBeInTheDocument();
  });

  it.each(['fechar e reabrir', 'trocar usuário e sessão'] as const)('não restaura revelação pendente após %s', async (mudanca) => {
    const pendente = promessaControlada<RespostaRevelacaoDocumentos>();
    const externo = solicitacao(5, { canal_origem: 'EXTERNA', registrante_id: null });
    api.buscarPorId.mockResolvedValue({ ...externo, ordem: null });
    api.detalhesExternos.mockResolvedValue(detalhesExternosSinteticos());
    api.revelarDadosExternos.mockImplementationOnce(() => pendente.promise);

    const { rerender } = render(<DrawerTriagemSvo solicitacaoId={5} onClose={vi.fn()} onAtualizada={vi.fn()} />);
    const painel = await screen.findByRole('dialog');
    await userEvent.click(await within(painel).findByRole('button', { name: 'Consultar detalhes externos' }));
    await within(painel).findByText('Hospital Regional Sintetico');
    await confirmarRevelacao(painel, 'Revelar documentos completos');
    await waitFor(() => expect(api.revelarDadosExternos).toHaveBeenCalledTimes(1));

    if (mudanca === 'fechar e reabrir') {
      rerender(<DrawerTriagemSvo solicitacaoId={null} onClose={vi.fn()} onAtualizada={vi.fn()} />);
      rerender(<DrawerTriagemSvo solicitacaoId={5} onClose={vi.fn()} onAtualizada={vi.fn()} />);
    } else {
      sessao.usuarioId = 2;
      sessao.versaoSessao += 1;
      rerender(<DrawerTriagemSvo solicitacaoId={5} onClose={vi.fn()} onAtualizada={vi.fn()} />);
    }
    await waitFor(() => expect(api.buscarPorId).toHaveBeenCalledTimes(2));
    await act(async () => pendente.resolve(respostaDocumentos(5, '00.ABC.123/0001-86', 'PRONT-88776655')));

    expect(within(painel).queryByText('00.ABC.123/0001-86')).not.toBeInTheDocument();
    expect(within(painel).queryByText('PRONT-88776655')).not.toBeInTheDocument();
    expect(within(painel).getByRole('button', { name: 'Consultar detalhes externos' })).toBeInTheDocument();
  });

  it('abre o snapshot atual e descarta o rascunho em conflito sem trocar sua versão', async () => {
    const externo = solicitacao(5, { canal_origem: 'EXTERNA', registrante_id: null, local_ocorrencia: 'Rua A', local_lat: -10.9, local_lng: -37 });
    api.listar.mockResolvedValue(lista([externo]));
    api.buscarPorId.mockResolvedValue({ ...externo, ordem: null });
    const snapshot = {
      tipo_solicitante: 'PESSOA_FISICA',
      nome_instituicao: null,
      nome_solicitante: 'Maria Sintetica',
      telefone_solicitante: '(79) 99999-0000',
      email_solicitante: 'maria@example.invalid',
      documento_solicitante: { tipo: 'CPF' as const, titular: 'SOLICITANTE' as const, valor_mascarado: '***.982.247-**' },
      nome_falecido: 'Joao Falecido',
      documento_falecido_mascarado: null,
      possui_documento_falecido: false,
      data_hora_ocorrencia: '2026-11-12T12:00:00.000Z',
      descricao_ocorrencia: 'Ocorrencia sintetica.',
      numero_imovel: null,
      sem_numero_imovel: true,
      complemento_ocorrencia: 'Ala B',
      ponto_referencia: null,
      latitude_ocorrencia: null,
      longitude_ocorrencia: null,
      fora_area_cobertura: false,
      possui_informacoes_medicas: false,
      versao_aviso_privacidade: '2026-11-v1',
      versao_dados: 3,
      versao_conferida: 3,
      local_ocorrencia: 'Rua B',
      local_lat: null,
      local_lng: null,
    };
    api.detalhesExternos.mockResolvedValueOnce(snapshot).mockResolvedValueOnce({
      ...snapshot, local_ocorrencia: 'Rua C', versao_dados: 4, versao_conferida: null,
    });
    api.corrigirLocal.mockRejectedValueOnce(new ApiError('Versão desatualizada', 409, [], 'VERSAO_DESATUALIZADA'));
    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(5);
    await userEvent.click(await within(painel).findByRole('button', { name: 'Consultar detalhes externos' }));
    await userEvent.click(await within(painel).findByRole('button', { name: 'Corrigir endereço' }));
    const campo = within(painel).getByLabelText(/Local da ocorrência/);
    expect(campo).toHaveValue('Rua B');
    await userEvent.clear(campo);
    await userEvent.type(campo, 'Rua nova sintetica');
    await userEvent.clear(within(painel).getByLabelText('Complemento'));
    await userEvent.click(within(painel).getByRole('button', { name: 'Salvar endereço' }));
    expect(api.corrigirLocal).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar' }));
    await waitFor(() => expect(api.corrigirLocal).toHaveBeenCalledWith(5, {
      versao: 3, local_ocorrencia: 'Rua nova sintetica', coordenadas: null,
      numero_imovel: null, sem_numero_imovel: true, complemento_ocorrencia: null, ponto_referencia: null,
    }));
    expect(await within(painel).findByText(/Dados atualizados/)).toBeInTheDocument();
    expect(within(painel).queryByText(/Conferência manual registrada/)).not.toBeInTheDocument();
    expect(within(painel).getByRole('button', { name: 'Registrar conferência manual' })).toBeEnabled();
    expect(api.corrigirLocal).toHaveBeenCalledTimes(1);
    await userEvent.click(within(painel).getByRole('button', { name: 'Corrigir endereço' }));
    expect(within(painel).getByLabelText(/Local da ocorrência/)).toHaveValue('Rua C');
  });

  it.each(['LOCAL', 'AUTENTICIDADE'] as const)('descarta dados revelados antes de recarregar após 409 operacional em %s', async (fluxo) => {
    const externo = solicitacao(5, { canal_origem: 'EXTERNA', registrante_id: null });
    const detalheAtualizado = promessaControlada<SolicitacaoSvoDetalhada>();
    api.buscarPorId
      .mockResolvedValueOnce({ ...externo, ordem: null })
      .mockImplementationOnce(() => detalheAtualizado.promise);
    api.detalhesExternos.mockResolvedValue(detalhesExternosSinteticos());
    api.revelarDadosExternos
      .mockResolvedValueOnce(respostaDocumentos(5, '00.ABC.123/0001-86', 'PRONT-88776655'))
      .mockResolvedValueOnce({ solicitacao_id: 5, escopo: 'INFORMACOES_MEDICAS', informacoes_medicas: 'Nota clinica sintetica' });
    if (fluxo === 'LOCAL') {
      api.corrigirLocal.mockRejectedValueOnce(new ApiError('A solicitação não permite alteração de localização', 409));
    } else {
      api.registrarVerificacao.mockRejectedValueOnce(new ApiError('A solicitação não está em triagem', 409));
    }

    render(<DrawerTriagemSvo solicitacaoId={5} onClose={vi.fn()} onAtualizada={vi.fn()} />);
    const painel = await screen.findByRole('dialog');
    await userEvent.click(await within(painel).findByRole('button', { name: 'Consultar detalhes externos' }));
    await within(painel).findByText('Hospital Regional Sintetico');
    await confirmarRevelacao(painel, 'Revelar documentos completos');
    await confirmarRevelacao(painel, 'Consultar informações médicas');
    expect(within(painel).getByText('00.ABC.123/0001-86')).toBeInTheDocument();
    expect(within(painel).getByText('Nota clinica sintetica')).toBeInTheDocument();

    if (fluxo === 'LOCAL') {
      await userEvent.click(within(painel).getByRole('button', { name: 'Corrigir endereço' }));
      await userEvent.click(within(painel).getByRole('button', { name: 'Salvar endereço' }));
      await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar' }));
      await waitFor(() => expect(api.corrigirLocal).toHaveBeenCalledTimes(1));
    } else {
      await userEvent.click(within(painel).getByRole('button', { name: 'Registrar conferência manual' }));
      await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar' }));
      await waitFor(() => expect(api.registrarVerificacao).toHaveBeenCalledWith(5, 2));
    }

    await waitFor(() => expect(api.buscarPorId).toHaveBeenCalledTimes(2));
    expect(within(painel).queryByText('00.ABC.123/0001-86')).not.toBeInTheDocument();
    expect(within(painel).queryByText('PRONT-88776655')).not.toBeInTheDocument();
    expect(within(painel).queryByText('Nota clinica sintetica')).not.toBeInTheDocument();
    expect(api.detalhesExternos).toHaveBeenCalledTimes(1);

    await act(async () => detalheAtualizado.resolve({ ...externo, ordem: null }));
    expect(await within(painel).findByText('Dados atualizados. Confira a versão atual antes de decidir novamente.')).toBeInTheDocument();
    expect(api.detalhesExternos).toHaveBeenCalledTimes(2);
    expect(within(painel).getByText('**.***.123/0001-**')).toBeInTheDocument();
    expect(within(painel).queryByText('00.ABC.123/0001-86')).not.toBeInTheDocument();
    expect(within(painel).queryByText('Nota clinica sintetica')).not.toBeInTheDocument();
    expect(within(painel).getByRole('button', { name: 'Revelar documentos completos' })).toBeInTheDocument();
    expect(within(painel).getByRole('button', { name: 'Consultar informações médicas' })).toBeInTheDocument();
  });

  it.each([404, 403])('mantém as revelações descartadas quando a recarga protegida retorna %s', async (status) => {
    const externo = solicitacao(5, { canal_origem: 'EXTERNA', registrante_id: null });
    const indisponibilidade = status === 404 ? 'Dados externos indisponíveis' : 'Acesso revogado';
    api.buscarPorId.mockResolvedValue({ ...externo, ordem: null });
    api.detalhesExternos
      .mockResolvedValueOnce(detalhesExternosSinteticos())
      .mockRejectedValueOnce(new ApiError(indisponibilidade, status));
    api.revelarDadosExternos
      .mockResolvedValueOnce(respostaDocumentos(5, '00.ABC.123/0001-86', 'PRONT-88776655'))
      .mockResolvedValueOnce({ solicitacao_id: 5, escopo: 'INFORMACOES_MEDICAS', informacoes_medicas: 'Nota clinica sintetica' });
    api.registrarVerificacao.mockRejectedValueOnce(new ApiError('A solicitação não está em triagem', 409));

    render(<DrawerTriagemSvo solicitacaoId={5} onClose={vi.fn()} onAtualizada={vi.fn()} />);
    const painel = await screen.findByRole('dialog');
    await userEvent.click(await within(painel).findByRole('button', { name: 'Consultar detalhes externos' }));
    await within(painel).findByText('Hospital Regional Sintetico');
    await confirmarRevelacao(painel, 'Revelar documentos completos');
    await confirmarRevelacao(painel, 'Consultar informações médicas');
    await userEvent.click(within(painel).getByRole('button', { name: 'Registrar conferência manual' }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar' }));

    expect(await within(painel).findByText(indisponibilidade)).toBeInTheDocument();
    expect(api.detalhesExternos).toHaveBeenCalledTimes(2);
    expect(within(painel).queryByText('00.ABC.123/0001-86')).not.toBeInTheDocument();
    expect(within(painel).queryByText('PRONT-88776655')).not.toBeInTheDocument();
    expect(within(painel).queryByText('Nota clinica sintetica')).not.toBeInTheDocument();
    expect(within(painel).queryByText('Hospital Regional Sintetico')).not.toBeInTheDocument();
    expect(within(painel).queryByText('Dados atualizados. Confira a versão atual antes de decidir novamente.')).not.toBeInTheDocument();
  });

  it('solicitação que não está em triagem não pode ser confirmada', async () => {
    api.listar.mockResolvedValue(lista([solicitacao(9, { status: 'RECUSADA' })]));
    api.buscarPorId.mockResolvedValue({ ...solicitacao(9, { status: 'RECUSADA' }), ordem: null });

    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(9);

    expect(
      await within(painel).findByText('Nenhuma ordem de coleta ativa para esta solicitação.'),
    ).toBeInTheDocument();
    expect(
      within(painel).queryByRole('button', { name: 'Confirmar e gerar ordem' }),
    ).not.toBeInTheDocument();
    expect(api.confirmar).not.toHaveBeenCalled();
  });

  describe('recusa justificada (SCRUM-170 / endpoint da SCRUM-178)', () => {
    async function abrirEmTriagem(id = 5) {
      api.listar.mockResolvedValue(lista([solicitacao(id)]));
      api.buscarPorId.mockResolvedValue({ ...solicitacao(id), ordem: null });
      render(<TriagemSvoPage />);
      const painel = await abrirSolicitacao(id);
      await within(painel).findByText(`Familiar ${id} - (79) 99999-0000`);
      return painel;
    }

    it('sem o endpoint do backend, não oferece recusar', async () => {
      const painel = await abrirEmTriagem();
      expect(within(painel).queryByRole('button', { name: 'Recusar' })).not.toBeInTheDocument();
      expect(
        within(painel).getByRole('button', { name: 'Confirmar e gerar ordem' }),
      ).toBeInTheDocument();
    });

    it('exige justificativa: vazio ou só espaços não chama a API', async () => {
      RECURSOS_BACKEND.recusaSvo = true;
      const painel = await abrirEmTriagem();

      await userEvent.click(within(painel).getByRole('button', { name: 'Recusar' }));
      await userEvent.click(within(painel).getByRole('button', { name: 'Confirmar recusa' }));
      expect(within(painel).getByRole('alert')).toHaveTextContent(
        'Informe a justificativa da recusa.',
      );

      await userEvent.type(within(painel).getByLabelText(/Justificativa da recusa/), '   ');
      await userEvent.click(within(painel).getByRole('button', { name: 'Confirmar recusa' }));
      expect(within(painel).getByLabelText(/Justificativa da recusa/)).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      expect(api.recusar).not.toHaveBeenCalled();
    });

    it('recusa com motivo e mostra o status e a justificativa gravados pela API', async () => {
      RECURSOS_BACKEND.recusaSvo = true;
      const painel = await abrirEmTriagem();
      api.recusar.mockResolvedValue(undefined);

      await userEvent.click(within(painel).getByRole('button', { name: 'Recusar' }));
      await userEvent.type(
        within(painel).getByLabelText(/Justificativa da recusa/),
        '  Óbito fora da área de cobertura.  ',
      );
      api.buscarPorId.mockResolvedValue({
        ...solicitacao(5, {
          status: 'RECUSADA',
          motivo_recusa: 'Óbito fora da área de cobertura.',
        }),
        ordem: null,
      });
      await userEvent.click(within(painel).getByRole('button', { name: 'Confirmar recusa' }));

      await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar recusa' }));
      expect(api.recusar).toHaveBeenCalledWith(5, 'Óbito fora da área de cobertura.');
      expect(await within(painel).findByText('Solicitação recusada')).toBeInTheDocument();
      expect(within(painel).getByText('Óbito fora da área de cobertura.')).toBeInTheDocument();
      expect(
        within(painel).queryByRole('button', { name: 'Confirmar e gerar ordem' }),
      ).not.toBeInTheDocument();
    });

    it('aceita justificativa SVO de 500 caracteres, respeitando o limite da API', async () => {
      RECURSOS_BACKEND.recusaSvo = true;
      const painel = await abrirEmTriagem();
      api.recusar.mockResolvedValue(undefined);
      await userEvent.click(within(painel).getByRole('button', { name: 'Recusar' }));
      const campo = within(painel).getByLabelText(/Justificativa da recusa/);
      expect(campo).toHaveAttribute('maxLength', '500');
      fireEvent.change(campo, { target: { value: 'a'.repeat(500) } });
      await userEvent.click(within(painel).getByRole('button', { name: 'Confirmar recusa' }));
      await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar recusa' }));
      expect(api.recusar).toHaveBeenCalledWith(5, 'a'.repeat(500));
    });

    it('rejeita mais de 500 caracteres mesmo se o limite do campo for contornado', async () => {
      RECURSOS_BACKEND.recusaSvo = true;
      const painel = await abrirEmTriagem();
      await userEvent.click(within(painel).getByRole('button', { name: 'Recusar' }));
      fireEvent.change(within(painel).getByLabelText(/Justificativa da recusa/), {
        target: { value: 'a'.repeat(501) },
      });
      await userEvent.click(within(painel).getByRole('button', { name: 'Confirmar recusa' }));
      expect(within(painel).getByText(/no máximo 500 caracteres/)).toBeInTheDocument();
      expect(api.recusar).not.toHaveBeenCalled();
    });

    it('exige justificativa pública distinta para recusa externa e envia ambas após confirmação', async () => {
      RECURSOS_BACKEND.recusaSvo = true;
      const externo = solicitacao(5, { canal_origem: 'EXTERNA', registrante_id: null });
      api.listar.mockResolvedValue(lista([externo]));
      api.buscarPorId.mockResolvedValue({ ...externo, ordem: null });
      api.recusar.mockResolvedValue(undefined);
      render(<TriagemSvoPage />);
      const painel = await abrirSolicitacao(5);
      await userEvent.click(await within(painel).findByRole('button', { name: 'Recusar' }));
      await userEvent.type(within(painel).getByLabelText(/Justificativa da recusa/), 'Motivo interno');
      await userEvent.click(within(painel).getByRole('button', { name: 'Confirmar recusa' }));
      expect(within(painel).getByRole('alert')).toHaveTextContent('entre 5 e 500');
      const publico = within(painel).getByLabelText(/Justificativa pública/);
      expect(publico).toHaveFocus();
      await userEvent.type(publico, '  MOTIVO   INTERNO  ');
      await userEvent.click(within(painel).getByRole('button', { name: 'Confirmar recusa' }));
      expect(within(painel).getByRole('alert')).toHaveTextContent('diferente da interna');
      expect(api.recusar).not.toHaveBeenCalled();
      await userEvent.clear(publico);
      await userEvent.type(publico, 'Solicitação não acolhida após análise.');
      await userEvent.click(within(painel).getByRole('button', { name: 'Confirmar recusa' }));
      expect(api.recusar).not.toHaveBeenCalled();
      await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar recusa' }));
      expect(api.recusar).toHaveBeenCalledWith(5, 'Motivo interno', 'Solicitação não acolhida após análise.');
    });

    it('em falha da API não mostra sucesso', async () => {
      RECURSOS_BACKEND.recusaSvo = true;
      const painel = await abrirEmTriagem();
      api.recusar.mockRejectedValue(new ApiError('Solicitação já confirmada.', 409));

      await userEvent.click(within(painel).getByRole('button', { name: 'Recusar' }));
      await userEvent.type(within(painel).getByLabelText(/Justificativa da recusa/), 'Duplicada');
      await userEvent.click(within(painel).getByRole('button', { name: 'Confirmar recusa' }));

      await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar recusa' }));
      expect(await within(painel).findByText('Solicitação já confirmada.')).toBeInTheDocument();
      expect(within(painel).queryByText('Solicitação recusada')).not.toBeInTheDocument();
    });
  });

  it('com a ordem aguardando alocação, oferece o atalho para agendar a coleta', async () => {
    api.listar.mockResolvedValue(lista([solicitacao(6, { status: 'CONFIRMADA' })]));
    api.buscarPorId.mockResolvedValue({
      ...solicitacao(6, { status: 'CONFIRMADA' }),
      ordem: ordem(40, 6),
    });

    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(6);

    expect(
      await within(painel).findByRole('link', { name: /Agendar coleta em Viagens > SVO/ }),
    ).toHaveAttribute('href', '/viagens?aba=svo');
    expect(within(painel).queryByRole('button', { name: /^Excluir$/ })).not.toBeInTheDocument();
  });

  it('SCRUM-317: exclui logicamente solicitação SVO interna elegível após motivo e confirmação e oculta ação para externa', async () => {
    const interna = solicitacao(12, { canal_origem: 'INTERNA', status: 'EM_TRIAGEM' });
    const ext = solicitacao(13, { canal_origem: 'EXTERNA', registrante_id: null, protocolo: 'SVO-2026-00013', status: 'EM_TRIAGEM' });
    let itens = [interna, ext];
    api.listar.mockImplementation(async () => lista(itens));
    api.buscarPorId.mockImplementation(async (id) => ({
      ...(id === 12 ? interna : ext),
      ordem: null,
    }));
    api.excluir.mockImplementation(async (id) => {
      itens = itens.filter((s) => s.id !== id);
      return { id, excluida: true, excluida_em: '2026-12-06T12:15:00Z', excluida_por: 1 };
    });

    render(<TriagemSvoPage />);

    // Externa não exibe botão Excluir
    const painelExt = await abrirSolicitacao(13);
    expect(await within(painelExt).findByText('SVO-2026-00013')).toBeInTheDocument();
    expect(within(painelExt).queryByRole('button', { name: /^Excluir$/ })).not.toBeInTheDocument();
    await userEvent.click(within(painelExt).getByRole('button', { name: /Fechar/i }));

    // Interna sem ordem permite excluir logicamente após motivo + confirmação
    const painelInt = await abrirSolicitacao(12);
    await userEvent.click(await within(painelInt).findByRole('button', { name: /^Excluir$/ }));
    await userEvent.type(within(painelInt).getByLabelText(/Motivo da exclusão/), 'ok');
    await userEvent.click(within(painelInt).getByRole('button', { name: 'Confirmar exclusão' }));
    expect(within(painelInt).getByText(/entre 5 e 200 caracteres/)).toBeInTheDocument();
    expect(api.excluir).not.toHaveBeenCalled();

    await userEvent.clear(within(painelInt).getByLabelText(/Motivo da exclusão/));
    await userEvent.type(within(painelInt).getByLabelText(/Motivo da exclusão/), 'Registro interno duplicado');
    await userEvent.click(within(painelInt).getByRole('button', { name: 'Confirmar exclusão' }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar exclusão' }));

    expect(api.excluir).toHaveBeenCalledWith(12, 'Registro interno duplicado');
    expect(await screen.findByText(/Solicitação SVO #12 excluída da listagem/)).toBeInTheDocument();
    expect(screen.queryByText('Rua 12, Aracaju')).not.toBeInTheDocument();
  });
});

describe('TriagemSvoPage: chamados externos (SCRUM-270)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    sessao.perfil = 'GESTOR_SVO';
    RECURSOS_BACKEND.recusaSvo = false;
  });

  afterEach(() => {
    RECURSOS_BACKEND.recusaSvo = true;
  });

  const externa = (id: number, extra: Partial<SolicitacaoSvo> = {}) =>
    solicitacao(id, { canal_origem: 'EXTERNA', protocolo: `SVO-2026-00000${id}`, ...extra });

  it('mostra internos e externos na mesma fila, com o canal distinguível pelo texto', async () => {
    api.listar.mockResolvedValue(
      lista([externa(3), solicitacao(2, { canal_origem: 'INTERNA' }), solicitacao(1)]),
    );

    render(<TriagemSvoPage />);

    expect(await screen.findByText('Rua 3, Aracaju')).toBeInTheDocument();
    expect(screen.getAllByText('Externa')).toHaveLength(1);
    // O registro sem canal_origem (dado antigo) conta como interno
    expect(screen.getAllByText('Interna')).toHaveLength(2);
    expect(api.listar).toHaveBeenCalledTimes(1);
  });

  it('no detalhe do chamado externo mostra canal e protocolo e oferece iniciar a análise', async () => {
    api.listar.mockResolvedValue(lista([externa(5)]));
    api.buscarPorId.mockResolvedValue({ ...externa(5), ordem: null });

    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(5);

    expect(await within(painel).findByText('SVO-2026-000005')).toBeInTheDocument();
    expect(within(painel).getByText('Externa')).toBeInTheDocument();
    expect(within(painel).getByRole('button', { name: 'Iniciar análise' })).toBeEnabled();
  });

  it('inicia a análise pela API e mostra o marco devolvido pelo servidor', async () => {
    api.listar.mockResolvedValue(lista([externa(5)]));
    api.buscarPorId.mockResolvedValue({ ...externa(5), ordem: null });
    api.iniciarAnalise.mockResolvedValue({
      solicitacao: externa(5),
      analise_iniciada_em: '2026-11-28T15:00:00.000Z',
    });

    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(5);
    await userEvent.click(await within(painel).findByRole('button', { name: 'Iniciar análise' }));

    expect(api.iniciarAnalise).toHaveBeenCalledWith(5);
    expect(await within(painel).findByText(/Análise iniciada em/)).toBeInTheDocument();
    expect(within(painel).queryByRole('button', { name: 'Iniciar análise' })).not.toBeInTheDocument();
  });

  it('em falha ao iniciar a análise mostra o erro e permite tentar de novo', async () => {
    api.listar.mockResolvedValue(lista([externa(5)]));
    api.buscarPorId.mockResolvedValue({ ...externa(5), ordem: null });
    api.iniciarAnalise.mockRejectedValue(new ApiError('Falha de comunicação', 500));

    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(5);
    await userEvent.click(await within(painel).findByRole('button', { name: 'Iniciar análise' }));

    expect(await within(painel).findByText('Não foi possível iniciar a análise')).toBeInTheDocument();
    expect(within(painel).getByRole('button', { name: 'Iniciar análise' })).toBeEnabled();
  });

  it('carrega o marco persistido no detalhe mesmo antes de clicar em iniciar', async () => {
    api.listar.mockResolvedValue(lista([externa(5)]));
    api.buscarPorId.mockResolvedValue({ ...externa(5), ordem: null, analise_iniciada_em: '2026-11-28T15:00:00.000Z' });
    const { unmount } = render(<TriagemSvoPage />);
    expect(await within(await abrirSolicitacao(5)).findByText(/Análise iniciada em/)).toBeInTheDocument();
    unmount();
    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(5);
    expect(await within(painel).findByText(/Análise iniciada em/)).toBeInTheDocument();
    expect(within(painel).queryByRole('button', { name: 'Iniciar análise' })).not.toBeInTheDocument();
    expect(api.iniciarAnalise).not.toHaveBeenCalled();
  });

  it('bloqueia as demais decisões enquanto inicia e revalida se o marco retornou nulo', async () => {
    RECURSOS_BACKEND.recusaSvo = true;
    api.listar.mockResolvedValue(lista([externa(5)]));
    api.buscarPorId.mockResolvedValue({ ...externa(5), ordem: null, analise_iniciada_em: null });
    let responder!: (valor: { solicitacao: SolicitacaoSvo; analise_iniciada_em: null }) => void;
    api.iniciarAnalise.mockImplementation(() => new Promise((resolve) => { responder = resolve; }));
    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(5);
    await userEvent.click(await within(painel).findByRole('button', { name: 'Iniciar análise' }));
    expect(within(painel).getByRole('button', { name: 'Confirmar e gerar ordem' })).toBeDisabled();
    expect(within(painel).getByRole('button', { name: 'Recusar' })).toBeDisabled();
    responder({ solicitacao: externa(5), analise_iniciada_em: null });
    expect(await within(painel).findByText(/O servidor não registrou/)).toBeInTheDocument();
    expect(api.buscarPorId).toHaveBeenCalledTimes(2);
    expect(within(painel).getByRole('button', { name: 'Iniciar análise' })).toBeEnabled();
  });

  it('solicitação interna não oferece iniciar análise', async () => {
    api.listar.mockResolvedValue(lista([solicitacao(4)]));
    api.buscarPorId.mockResolvedValue({ ...solicitacao(4), ordem: null });

    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(4);

    expect(await within(painel).findByText('Interna')).toBeInTheDocument();
    expect(within(painel).queryByRole('button', { name: 'Iniciar análise' })).not.toBeInTheDocument();
    expect(api.iniciarAnalise).not.toHaveBeenCalled();
  });

  it('anuncia o marco em região de status e mantém o foco dentro do painel', async () => {
    api.listar.mockResolvedValue(lista([externa(5)]));
    api.buscarPorId.mockResolvedValue({ ...externa(5), ordem: null, analise_iniciada_em: null });
    api.iniciarAnalise.mockResolvedValue({
      solicitacao: externa(5),
      analise_iniciada_em: '2026-11-28T15:00:00.000Z',
    });

    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(5);
    await userEvent.click(await within(painel).findByRole('button', { name: 'Iniciar análise' }));

    const mensagem = await within(painel).findByText(/Análise iniciada em/);
    expect(within(painel).getByRole('status')).toContainElement(mensagem);
    expect(mensagem).toHaveFocus();
  });

  it('não deixa fechar o painel enquanto a análise está sendo iniciada', async () => {
    api.listar.mockResolvedValue(lista([externa(5)]));
    api.buscarPorId.mockResolvedValue({ ...externa(5), ordem: null, analise_iniciada_em: null });
    let responder!: (valor: { solicitacao: SolicitacaoSvo; analise_iniciada_em: string }) => void;
    api.iniciarAnalise.mockImplementation(() => new Promise((resolve) => { responder = resolve; }));

    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(5);
    await userEvent.click(await within(painel).findByRole('button', { name: 'Iniciar análise' }));
    await userEvent.click(within(painel).getByRole('button', { name: 'Fechar painel' }));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    responder({ solicitacao: externa(5), analise_iniciada_em: '2026-11-28T15:00:00.000Z' });
    expect(await within(painel).findByText(/Análise iniciada em/)).toBeInTheDocument();
  });

  it('chamado externo sem registrante mostra Portal público em "Registrada por"', async () => {
    api.listar.mockResolvedValue(lista([externa(5, { registrante_id: null })]));
    api.buscarPorId.mockResolvedValue({ ...externa(5, { registrante_id: null }), ordem: null });

    render(<TriagemSvoPage />);
    const painel = await abrirSolicitacao(5);

    expect(await within(painel).findByText('Portal público')).toBeInTheDocument();
    expect(within(painel).queryByText('Não informado')).not.toBeInTheDocument();
  });

  it('SCRUM-322: emite código assistido de recuperação com verificação de identidade confirmada, oculta em interna e limpa ao trocar de solicitação', async () => {
    const ext = externa(5, { registrante_id: null, protocolo: 'SVO-20261206-ABCDEFGHJKLM' });
    const int = solicitacao(6);
    api.buscarPorId.mockImplementation(async (id) =>
      id === 5 ? { ...ext, ordem: null } : { ...int, ordem: null },
    );
    api.emitirRecuperacaoAcesso.mockResolvedValue({
      solicitacao_id: 5,
      protocolo: 'SVO-20261206-ABCDEFGHJKLM',
      codigo_recuperacao: 'ABCD-EFGH-JKLM-NPQR-STUV',
      canal_verificacao: 'TELEFONE_CADASTRADO',
      emitido_em: '2026-12-06T12:00:00.000Z',
      expira_em: '2026-12-06T12:30:00.000Z',
    });

    const user = userEvent.setup();
    const { rerender } = render(
      <DrawerTriagemSvo solicitacaoId={5} onClose={vi.fn()} onAtualizada={vi.fn()} />,
    );
    const painel = await screen.findByRole('dialog');

    await user.click(await within(painel).findByRole('button', { name: 'Emitir código de recuperação' }));
    await user.click(within(painel).getByRole('button', { name: 'Confirmar emissão' }));
    expect(within(painel).getByText(/Confirme que a identidade do titular foi verificada/)).toBeInTheDocument();
    expect(api.emitirRecuperacaoAcesso).not.toHaveBeenCalled();

    await user.click(within(painel).getByRole('checkbox'));
    await user.type(within(painel).getByLabelText(/Motivo da emissão/), 'Titular verificado por ligação oficial.');
    await user.click(within(painel).getByRole('button', { name: 'Confirmar emissão' }));

    const dialogo = await screen.findByRole('alertdialog');
    await user.click(within(dialogo).getByRole('button', { name: 'Emitir código' }));

    expect(api.emitirRecuperacaoAcesso).toHaveBeenCalledWith(5, {
      canal_verificacao: 'TELEFONE_CADASTRADO',
      identidade_verificada: true,
      motivo: 'Titular verificado por ligação oficial.',
    });
    expect(await within(painel).findByText('ABCD-EFGH-JKLM-NPQR-STUV')).toBeInTheDocument();

    // Troca para solicitação interna: limpa código exibido e oculta seção de recuperação
    rerender(<DrawerTriagemSvo solicitacaoId={6} onClose={vi.fn()} onAtualizada={vi.fn()} />);
    await waitFor(() => expect(within(painel).queryByText('ABCD-EFGH-JKLM-NPQR-STUV')).not.toBeInTheDocument());
    expect(within(painel).queryByRole('button', { name: 'Emitir código de recuperação' })).not.toBeInTheDocument();
  });

  it('SCRUM-322: informa revogação administrativa ao atendente e bloqueia emissão ordinária de recuperação', async () => {
    api.buscarPorId.mockResolvedValue({
      ...externa(15),
      ordem: null,
      credencial_externa_revogada: true,
    });

    render(<DrawerTriagemSvo solicitacaoId={15} onClose={vi.fn()} onAtualizada={vi.fn()} />);
    const painel = await screen.findByRole('dialog');

    expect(
      await within(painel).findByText(/O acesso externo desta solicitação foi revogado administrativamente/i),
    ).toBeInTheDocument();
    expect(within(painel).queryByRole('button', { name: 'Emitir código de recuperação' })).not.toBeInTheDocument();
  });

  it('SCRUM-317: oculta Excluir em SVO interna com possui_vinculo_operacional=true mesmo com ordem=null e limpa modo em 409', async () => {
    const internaHist = solicitacao(12, { status: 'CANCELADA', canal_origem: 'INTERNA' });
    const internaConflito = solicitacao(13, { status: 'EM_TRIAGEM', canal_origem: 'INTERNA' });
    api.listar.mockResolvedValue(lista([internaHist, internaConflito]));
    let buscas13 = 0;
    api.buscarPorId.mockImplementation(async (id: number) => {
      if (id === 12) {
        return { ...internaHist, ordem: null, possui_vinculo_operacional: true };
      }
      buscas13 += 1;
      return {
        ...internaConflito,
        ordem: null,
        possui_vinculo_operacional: buscas13 > 1,
      };
    });
    api.excluir.mockRejectedValueOnce(new ApiError('Já existe ordem vinculada a esta solicitação SVO.', 409));

    const user = userEvent.setup();
    render(<TriagemSvoPage />);

    // Ordem histórica/cancelada (ordem=null, possui_vinculo_operacional=true) não oferece Excluir
    let painel = await abrirSolicitacao(12);
    expect(await within(painel).findByText('Interna')).toBeInTheDocument();
    expect(within(painel).queryByRole('button', { name: /^Excluir$/ })).not.toBeInTheDocument();
    await user.click(within(painel).getByRole('button', { name: 'Fechar painel' }));

    // Conflito 409 recarrega detalhe, invalida formulário/confirmação e oculta Excluir
    painel = await abrirSolicitacao(13);
    await user.click(await within(painel).findByRole('button', { name: /^Excluir$/ }));
    await user.type(within(painel).getByLabelText(/Motivo da exclusão/), 'Motivo válido SVO interno');
    await user.click(within(painel).getByRole('button', { name: 'Confirmar exclusão' }));
    const dialogo = await screen.findByRole('alertdialog');
    await user.click(within(dialogo).getByRole('button', { name: 'Confirmar exclusão' }));

    await waitFor(() => expect(buscas13).toBeGreaterThanOrEqual(2));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(await within(painel).findByText('Já existe ordem vinculada a esta solicitação SVO.')).toBeInTheDocument();
    expect(within(painel).queryByLabelText(/Motivo da exclusão/)).not.toBeInTheDocument();
    expect(within(painel).queryByRole('button', { name: /^Excluir$/ })).not.toBeInTheDocument();
  });
});
