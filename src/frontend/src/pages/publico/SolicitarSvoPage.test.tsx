import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublicLayout } from '../../components/layout/PublicLayout';
import { RECURSOS_BACKEND } from '../../config/recursosBackend';
import { AuthProvider, CHAVE_SESSAO_CONHECIDA } from '../../contexts/AuthContext';
import { RotaPortalSvo } from '../../routes/guards';
import { authApi } from '../../services/api/authApi';
import { ApiError, tokenStorage } from '../../services/api/http';
import { solicitacaoExternaApi } from '../../services/api/solicitacaoExternaApi';
import type { ComprovanteSolicitacaoExterna } from '../../services/api/solicitacaoExternaApi';
import { PERFIS } from '../../types/usuario';
import SolicitarSvoPage from './SolicitarSvoPage';

vi.mock('../../hooks/useVinculoPush', () => ({
  encerrarPushAoSair: vi.fn(),
  useVinculoPush: vi.fn(),
}));

vi.mock('../../services/api/authApi', () => ({
  authApi: {
    login: vi.fn(),
    refresh: vi.fn(),
    logout: vi.fn(),
    me: vi.fn(),
    alterarSenha: vi.fn(),
  },
}));

vi.mock('../../services/api/solicitacaoExternaApi', async () => {
  const atual = await vi.importActual<typeof import('../../services/api/solicitacaoExternaApi')>(
    '../../services/api/solicitacaoExternaApi',
  );
  return {
    ...atual,
    solicitacaoExternaApi: {
      ...atual.solicitacaoExternaApi,
      criar: vi.fn(),
    },
  };
});

const comprovanteMock: ComprovanteSolicitacaoExterna = {
  protocolo: 'SVO-20261201-K8M4P2Q7R9X1',
  credencial: '9xK4mP2vQ8nR7wL1zC5bF3tY6hJ0dS4aE2uG8pV1kM9',
  status: 'RECEBIDA',
  statusLabel: 'Recebida',
  registradaEm: '2026-12-01T15:00:00.000Z',
};

const recursosOriginais = { ...RECURSOS_BACKEND };

function renderizarFluxoIntegrado(rotaInicial = '/solicitar-svo') {
  return render(
    <MemoryRouter initialEntries={[rotaInicial]}>
      <AuthProvider pathname={rotaInicial}>
        <Routes>
          <Route element={<PublicLayout />}>
            <Route element={<RotaPortalSvo />}>
              <Route path="/solicitar-svo" element={<SolicitarSvoPage />} />
            </Route>
            <Route path="/acompanhar" element={<div>TELA_ACOMPANHAR</div>} />
          </Route>
          <Route path="/solicitacoes" element={<div>FLUXO_INTERNO_SVO</div>} />
          <Route path="/inicio" element={<div>INICIO_INTERNO</div>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

async function preencherEtapa1(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/nome completo/i), 'Cidadao Sintetico Teste');
  await user.type(screen.getByLabelText(/cpf/i), '52998224725');
  await user.type(screen.getByLabelText(/telefone/i), '79999990000');
  await user.type(screen.getByLabelText(/e-mail/i), 'Cidadao.Teste@Example.com');
  await user.click(screen.getByRole('button', { name: /continuar/i }));
}

async function preencherEtapa2(user: ReturnType<typeof userEvent.setup>, semNumero = false) {
  await user.type(screen.getByLabelText(/nome do falecido/i), 'Falecido Sintetico Teste');
  await user.type(
    screen.getByLabelText(/endereço da ocorrência/i),
    'Rua Sintetica dos Testes, Centro, Aracaju',
  );
  if (semNumero) {
    await user.click(screen.getByLabelText(/imóvel sem número/i));
  } else {
    await user.type(screen.getByLabelText(/número do imóvel/i), '142');
  }
  await user.click(screen.getByRole('button', { name: /continuar/i }));
}

async function preencherEtapa3(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/data e hora da ocorrência/i), '2026-12-01T10:30');
  await user.type(
    screen.getByLabelText(/descrição da ocorrência/i),
    'Ocorrencia sintetica para validacao do portal publico.',
  );
  await user.click(screen.getByLabelText(/declaro ciência do aviso de privacidade/i));
}

describe('SolicitarSvoPage — formulário público, tela de protocolo e integração real', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tokenStorage.clear();
    localStorage.clear();
    sessionStorage.clear();
    RECURSOS_BACKEND.portalSvo = true;
    RECURSOS_BACKEND.acompanhamentoExterno = true;
    RECURSOS_BACKEND.mapasSvo = false;
    vi.mocked(authApi.logout).mockResolvedValue(undefined);
    vi.mocked(authApi.refresh).mockRejectedValue(new ApiError('Sem sessão', 401));
    vi.mocked(solicitacaoExternaApi.criar).mockResolvedValue(comprovanteMock);
  });

  afterEach(() => {
    Object.assign(RECURSOS_BACKEND, recursosOriginais);
  });

  it('visitante anônimo conclui fluxo manual completo (mapas desligados), sem refresh, e recebe protocolo + segredo + link /acompanhar sem persistir PII', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    renderizarFluxoIntegrado();

    // Visitante anônimo: zero chamadas a /auth/refresh e /auth/me
    expect(authApi.refresh).not.toHaveBeenCalled();
    expect(authApi.me).not.toHaveBeenCalled();

    await preencherEtapa1(user);
    await preencherEtapa2(user);
    await preencherEtapa3(user);
    await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));

    expect(await screen.findByText(/solicitação registrada com sucesso/i)).toBeInTheDocument();
    expect(screen.getByTestId('protocolo-confirmado')).toHaveTextContent(comprovanteMock.protocolo);
    expect(screen.getByTestId('credencial-confirmada')).toHaveTextContent('••••••••');
    expect(screen.getByText(/não garante saída imediata de equipe/i)).toBeInTheDocument();

    // Verifica contrato enviado à API (CPF normalizado, email minúsculo, sem website_hp vazio, prova 43 chars)
    expect(solicitacaoExternaApi.criar).toHaveBeenCalledTimes(1);
    const [payloadEnviado, opcoesEnviadas] = vi.mocked(solicitacaoExternaApi.criar).mock.calls[0]!;
    expect(payloadEnviado.cpf_solicitante).toBe('52998224725');
    expect(payloadEnviado.email_solicitante).toBe('cidadao.teste@example.com');
    expect(payloadEnviado.tipo_solicitante).toBe('PESSOA_FISICA');
    expect(payloadEnviado.sem_numero_imovel).toBe(false);
    expect(payloadEnviado.numero_imovel).toBe('142');
    expect(payloadEnviado).not.toHaveProperty('website_hp');
    expect(opcoesEnviadas.chaveIdempotencia).toMatch(/^svo-/);
    expect(opcoesEnviadas.provaTentativa).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Mostrar/ocultar segredo e botões de cópia
    await user.click(screen.getByRole('button', { name: /mostrar/i }));
    expect(screen.getByTestId('credencial-confirmada')).toHaveTextContent(
      comprovanteMock.credencial,
    );

    await user.click(screen.getByRole('button', { name: /copiar protocolo/i }));
    expect(writeText).toHaveBeenCalledWith(comprovanteMock.protocolo);

    await user.click(screen.getByRole('button', { name: /copiar segredo/i }));
    expect(writeText).toHaveBeenCalledWith(comprovanteMock.credencial);

    await user.click(screen.getByRole('button', { name: /copiar link/i }));
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/\/acompanhar$/));

    // Zero PII ou credencial em localStorage, sessionStorage ou URL
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(window.location.search).toBe('');
    expect(authApi.refresh).not.toHaveBeenCalled();
  });

  it('valida campos obrigatórios, condicionais (INSTITUICAO e sem número) e rejeita data futura', async () => {
    const user = userEvent.setup();
    renderizarFluxoIntegrado();

    // Tenta avançar etapa 1 vazia
    await user.click(screen.getByRole('button', { name: /continuar/i }));
    expect(screen.getByText(/nome do solicitante deve ter no mínimo/i)).toBeInTheDocument();

    // Seleciona Instituição e exige nome da instituição
    await user.click(screen.getByRole('button', { name: /instituição/i }));
    expect(screen.getByLabelText(/nome da instituição/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /continuar/i }));
    expect(screen.getByText(/nome da instituição deve ter no mínimo/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/nome da instituição/i), 'Hospital Teste');
    await preencherEtapa1(user);

    // Etapa 2: marcar sem número desabilita campo de número e permite avançar
    await preencherEtapa2(user, true);
    expect(screen.getByRole('heading', { name: /detalhes da ocorrência/i })).toBeInTheDocument();

    // Etapa 3: data futura é bloqueada
    await user.type(screen.getByLabelText(/data e hora da ocorrência/i), '2099-01-01T12:00');
    await user.type(screen.getByLabelText(/descrição da ocorrência/i), 'Descricao valida teste');
    await user.click(screen.getByLabelText(/declaro ciência/i));
    await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));

    expect(screen.getByText(/não podem estar no futuro/i)).toBeInTheDocument();
    expect(solicitacaoExternaApi.criar).not.toHaveBeenCalled();
  });

  it('protege duplo clique e retoma após falha ambígua (503) reutilizando exatamente a mesma chave e prova', async () => {
    const user = userEvent.setup();
    let rejeitarPrimeiro!: (erro: unknown) => void;
    vi.mocked(solicitacaoExternaApi.criar)
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejeitarPrimeiro = reject;
          }),
      )
      .mockResolvedValueOnce(comprovanteMock);

    renderizarFluxoIntegrado();
    await preencherEtapa1(user);
    await preencherEtapa2(user);
    await preencherEtapa3(user);

    const botaoEnviar = screen.getByRole('button', { name: /enviar solicitação svo/i });
    await user.click(botaoEnviar);
    await user.click(botaoEnviar);
    expect(solicitacaoExternaApi.criar).toHaveBeenCalledTimes(1);

    // Simula falha ambígua (503 / resposta perdida após commit)
    rejeitarPrimeiro(new ApiError('Servidor indisponível', 503));
    const botaoVerificar = await screen.findByRole('button', { name: /verificar envio/i });
    await user.click(botaoVerificar);

    expect(await screen.findByText(/solicitação registrada com sucesso/i)).toBeInTheDocument();
    expect(solicitacaoExternaApi.criar).toHaveBeenCalledTimes(2);

    const primeiraOpcao = vi.mocked(solicitacaoExternaApi.criar).mock.calls[0]![1];
    const segundaOpcao = vi.mocked(solicitacaoExternaApi.criar).mock.calls[1]![1];
    expect(segundaOpcao.chaveIdempotencia).toBe(primeiraOpcao.chaveIdempotencia);
    expect(segundaOpcao.provaTentativa).toBe(primeiraOpcao.provaTentativa);
  });

  it('trata 409 regenerando chave e trata 429 com contagem regressiva', async () => {
    const user = userEvent.setup();
    vi.mocked(solicitacaoExternaApi.criar)
      .mockRejectedValueOnce(
        new ApiError('Conflito de idempotência', 409, [], 'CONFLITO_IDEMPOTENCIA'),
      )
      .mockRejectedValueOnce(new ApiError('Muitas tentativas', 429, [], undefined, undefined, 25));

    renderizarFluxoIntegrado();
    await preencherEtapa1(user);
    await preencherEtapa2(user);
    await preencherEtapa3(user);

    await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));
    expect(await screen.findByText(/diferem de uma tentativa anterior/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));
    expect(await screen.findByText(/muitas tentativas em sequência/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /aguarde 25s/i })).toBeDisabled();

    const chave1 = vi.mocked(solicitacaoExternaApi.criar).mock.calls[0]![1].chaveIdempotencia;
    const chave2 = vi.mocked(solicitacaoExternaApi.criar).mock.calls[1]![1].chaveIdempotencia;
    expect(chave2).not.toBe(chave1);
  });

  it('mantém honeypot website_hp oculto de teclado e leitores de tela e abre modal de Contatos com dados oficiais da FSPH', async () => {
    const user = userEvent.setup();
    renderizarFluxoIntegrado();

    const honeypot = document.querySelector('input[name="website_hp"]') as HTMLInputElement;
    expect(honeypot).toBeInTheDocument();
    expect(honeypot.tabIndex).toBe(-1);
    expect(honeypot.getAttribute('autocomplete')).toBe('off');
    expect(honeypot.closest('[aria-hidden="true"]')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: 'Contatos' }));
    expect(screen.getByText(/contatos institucionais — fsph/i)).toBeInTheDocument();
    expect(screen.getAllByText('(79) 3234-6070').length).toBeGreaterThan(0);
    expect(screen.getByText('ouvidoria.fsph@fsph.se.gov.br')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /sic e e-sic/i })).toHaveAttribute(
      'href',
      'https://fsph.se.gov.br/transparencia/sic-esic',
    );
  });

  it('integração real com AuthProvider + RotaPortalSvo: GESTOR_SVO associado vê orientação interna; sem associação usa modo cidadão e revalida em 403 USAR_FLUXO_INTERNO_SVO', async () => {
    const user = userEvent.setup();
    const gestorSvo = {
      id: 7,
      nome: 'Gestor SVO Teste',
      email: 'gestor.svo@example.com',
      tipo_usuario: 'GESTOR_SVO' as const,
      perfil: PERFIS.GESTOR_SVO,
      ativo: true,
    };

    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, 'g_sessao_gestor');
    vi.mocked(authApi.refresh).mockResolvedValueOnce({
      token: 'token-gestor-svo',
      tipo: 'Bearer',
      expiraEm: '2h',
      usuario: gestorSvo,
    });
    vi.mocked(authApi.me)
      .mockResolvedValueOnce({ ...gestorSvo, pode_registrar_svo_interno: false })
      .mockResolvedValueOnce({ ...gestorSvo, pode_registrar_svo_interno: true });

    vi.mocked(solicitacaoExternaApi.criar).mockRejectedValueOnce(
      new ApiError('Utilize o fluxo interno.', 403, [], 'USAR_FLUXO_INTERNO_SVO', {
        destino_interno: '/solicitacoes?aba=svo',
      }),
    );

    renderizarFluxoIntegrado();

    // Inicialmente sem associação: libera modo cidadão com formulário
    expect(await screen.findByText('Modo cidadão')).toBeInTheDocument();
    await preencherEtapa1(user);
    await preencherEtapa2(user);
    await preencherEtapa3(user);
    await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));

    // Backend retorna 403 USAR_FLUXO_INTERNO_SVO -> aciona revalidarPermissoes() -> orienta fluxo interno sem perder sessão!
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /utilize o fluxo interno do svo/i }),
      ).toBeInTheDocument();
    });
    expect(tokenStorage.get()).toBe('token-gestor-svo');
  });
});
