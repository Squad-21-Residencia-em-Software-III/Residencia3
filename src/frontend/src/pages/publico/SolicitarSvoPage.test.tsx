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
import type {
  ComprovanteCriacaoExterna,
  ComprovanteRecuperacaoExterna,
} from '../../services/api/solicitacaoExternaApi';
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
      recuperarComprovante: vi.fn(),
    },
  };
});

const comprovanteMock: ComprovanteCriacaoExterna = {
  origem: 'criacao',
  protocolo: 'SVO-20261201-K8M4P2Q7R9X1',
  credencial: '9xK4mP2vQ8nR7wL1zC5bF3tY6hJ0dS4aE2uG8pV1kM9',
  status: 'RECEBIDA',
  statusLabel: 'Recebida',
  registradaEm: '2026-12-01T15:00:00.000Z',
};

const comprovanteRecuperadoMock: ComprovanteRecuperacaoExterna = {
  origem: 'recuperacao',
  protocolo: 'SVO-20261201-K8M4P2Q7R9X1',
  credencial: '9xK4mP2vQ8nR7wL1zC5bF3tY6hJ0dS4aE2uG8pV1kM9',
  emitidaEm: '2026-12-01T15:00:00.000Z',
  recuperacaoExpiraEm: '2026-12-01T15:15:00.000Z',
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

describe(
  'SolicitarSvoPage — formulário público, tela de protocolo e integração real',
  { timeout: 15000 },
  () => {
    beforeEach(() => {
      vi.resetAllMocks();
      tokenStorage.clear();
      localStorage.clear();
      sessionStorage.clear();
      RECURSOS_BACKEND.portalSvo = true;
      RECURSOS_BACKEND.acompanhamentoExterno = true;
      RECURSOS_BACKEND.mapasSvo = false;
      vi.mocked(authApi.logout).mockResolvedValue(undefined);
      vi.mocked(authApi.refresh).mockRejectedValue(new ApiError('Sem sessão', 401));
      vi.mocked(solicitacaoExternaApi.criar).mockResolvedValue(comprovanteMock);
      vi.mocked(solicitacaoExternaApi.recuperarComprovante).mockResolvedValue(
        comprovanteRecuperadoMock,
      );
    });

    afterEach(() => {
      Object.assign(RECURSOS_BACKEND, recursosOriginais);
    });

    it('visitante anônimo conclui fluxo manual completo (mapas desligados), sem refresh, e recebe protocolo + segredo + link /acompanhar sem persistir PII', async () => {
      const user = userEvent.setup({ delay: null });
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
      expect(screen.getByTestId('protocolo-confirmado')).toHaveTextContent(
        comprovanteMock.protocolo,
      );
      expect(screen.getByTestId('credencial-confirmada')).toHaveTextContent('••••••••');
      expect(screen.getByText(/não garante saída imediata de equipe/i)).toBeInTheDocument();

      // Verifica contrato enviado à API (CPF normalizado, email minúsculo, sem website_hp vazio, prova 43 chars)
      expect(solicitacaoExternaApi.criar).toHaveBeenCalledTimes(1);
      const [payloadEnviado, opcoesEnviadas] = vi.mocked(solicitacaoExternaApi.criar).mock
        .calls[0]!;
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
      const user = userEvent.setup({ delay: null });
      renderizarFluxoIntegrado();

      // Tenta avançar etapa 1 vazia
      await user.click(screen.getByRole('button', { name: /continuar/i }));
      expect(screen.getByText(/nome do solicitante deve ter no mínimo/i)).toBeInTheDocument();
      const nomeSolicitante = screen.getByLabelText(/nome completo/i);
      expect(nomeSolicitante).toHaveAttribute('aria-invalid', 'true');
      const idErroNome = nomeSolicitante.getAttribute('aria-describedby')?.split(' ').find((id) => id.endsWith('-erro'));
      expect(idErroNome).toBeTruthy();
      expect(document.getElementById(idErroNome!)).toHaveTextContent(/nome do solicitante deve ter no mínimo/i);

      // Seleciona Instituição e exige nome da instituição e CNPJ por padrão
      await user.click(screen.getByRole('button', { name: /instituição \/ hospital/i }));
      expect(screen.getByLabelText(/nome da instituição/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/cnpj da instituição/i)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /continuar/i }));
      expect(screen.getByText(/nome da instituição deve ter no mínimo/i)).toBeInTheDocument();
      expect(screen.getByText(/cnpj da instituição é obrigatório/i)).toBeInTheDocument();

      // Alterna para CPF do representante e avança
      await user.click(screen.getByRole('button', { name: /cpf do representante/i }));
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

    it('SCRUM-411: instituição envia com CNPJ alfanumérico (zero inicial) sem CPF, limpa campos ao alternar tipo/documento e exibe resumo do aviso de privacidade', async () => {
      const user = userEvent.setup({ delay: null });
      renderizarFluxoIntegrado();

      // Preenche CPF como Pessoa Física e depois alterna para Instituição -> CPF deve ser limpo
      await user.type(screen.getByLabelText(/^cpf/i), '01234567890');
      expect(screen.getByLabelText(/^cpf/i)).toHaveValue('012.345.678-90');

      await user.click(screen.getByRole('button', { name: /instituição \/ hospital/i }));
      const campoCnpj = screen.getByLabelText(/cnpj da instituição/i);
      expect(campoCnpj).toHaveValue('');

      // Letras inválidas nos DVs são rejeitadas na validação
      await user.type(screen.getByLabelText(/nome da instituição/i), 'Hospital Alfanumerico');
      await user.type(screen.getByLabelText(/nome completo do responsável/i), 'Responsavel Hospitalar');
      await user.type(campoCnpj, '00abc12300018a');
      await user.type(screen.getByLabelText(/telefone/i), '79999990000');
      await user.type(screen.getByLabelText(/e-mail/i), 'hospital@example.invalid');
      await user.click(screen.getByRole('button', { name: /continuar/i }));
      expect(screen.getByText(/informe um cnpj válido/i)).toBeInTheDocument();

      // Troca para CPF do representante limpa o CNPJ, e voltar para CNPJ limpa o CPF
      await user.click(screen.getByRole('button', { name: /cpf do representante/i }));
      expect(screen.getByLabelText(/cpf do representante/i)).toHaveValue('');
      await user.type(screen.getByLabelText(/cpf do representante/i), '52998224725');
      await user.click(screen.getByRole('button', { name: /cnpj da instituição/i }));
      expect(screen.getByLabelText(/cnpj da instituição/i)).toHaveValue('');

      // Informa CNPJ alfanumérico válido com zero inicial
      await user.type(screen.getByLabelText(/cnpj da instituição/i), '00abc123000186');
      expect(screen.getByLabelText(/cnpj da instituição/i)).toHaveValue('00.ABC.123/0001-86');
      await user.click(screen.getByRole('button', { name: /continuar/i }));

      await preencherEtapa2(user);
      expect(screen.getByText(/resumo do aviso de privacidade/i)).toBeInTheDocument();
      expect(screen.getByText(/não substitui a base legal institucional/i)).toBeInTheDocument();

      await preencherEtapa3(user);
      await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));

      expect(await screen.findByText(/solicitação registrada com sucesso/i)).toBeInTheDocument();
      const [payloadEnviado] = vi.mocked(solicitacaoExternaApi.criar).mock.calls[0]!;
      expect(payloadEnviado.tipo_solicitante).toBe('INSTITUICAO');
      expect(payloadEnviado.nome_instituicao).toBe('Hospital Alfanumerico');
      expect(payloadEnviado.cnpj_solicitante).toBe('00ABC123000186');
      expect(payloadEnviado).not.toHaveProperty('cpf_solicitante');
    });

    it('rejeita CPF colado com caracteres extras, permite corrigir e envia somente o CPF válido', async () => {
      const user = userEvent.setup({ delay: null });
      renderizarFluxoIntegrado();

      await user.type(screen.getByLabelText(/nome completo/i), 'Cidadao Sintetico Teste');
      const campoCpf = screen.getByLabelText(/^cpf/i);
      await user.click(campoCpf);
      await user.paste('529.982.247-25x');
      await user.type(screen.getByLabelText(/telefone/i), '79999990000');
      await user.type(screen.getByLabelText(/e-mail/i), 'cidadao@example.invalid');
      await user.click(screen.getByRole('button', { name: /continuar/i }));

      expect(campoCpf).toHaveValue('529.982.247-25x');
      expect(screen.getByText(/informe um cpf válido/i)).toBeInTheDocument();
      expect(screen.queryByLabelText(/endereço da ocorrência/i)).not.toBeInTheDocument();
      expect(solicitacaoExternaApi.criar).not.toHaveBeenCalled();

      await user.clear(campoCpf);
      await user.paste('012.345.678-90');
      await user.click(screen.getByRole('button', { name: /continuar/i }));
      await preencherEtapa2(user);
      await preencherEtapa3(user);
      await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));

      expect(await screen.findByText(/solicitação registrada com sucesso/i)).toBeInTheDocument();
      const [payload] = vi.mocked(solicitacaoExternaApi.criar).mock.calls[0]!;
      expect(payload.cpf_solicitante).toBe('01234567890');
      expect(payload.cpf_solicitante).not.toContain('x');
    });

    it('não trunca CNPJ alfanumérico colado com caractere excedente e aceita a correção', async () => {
      const user = userEvent.setup({ delay: null });
      renderizarFluxoIntegrado();

      await user.click(screen.getByRole('button', { name: /instituição \/ hospital/i }));
      await user.type(screen.getByLabelText(/nome da instituição/i), 'Hospital Sintetico');
      await user.type(screen.getByLabelText(/nome completo do responsável/i), 'Responsavel Sintetico');
      const campoCnpj = screen.getByLabelText(/cnpj da instituição/i);
      await user.click(campoCnpj);
      await user.paste('00.ABC.123/0001-86x');
      await user.type(screen.getByLabelText(/telefone/i), '79999990000');
      await user.type(screen.getByLabelText(/e-mail/i), 'hospital@example.invalid');
      await user.click(screen.getByRole('button', { name: /continuar/i }));

      expect(campoCnpj).toHaveValue('00.ABC.123/0001-86X');
      expect(screen.getByText(/informe um cnpj válido/i)).toBeInTheDocument();
      expect(screen.queryByLabelText(/endereço da ocorrência/i)).not.toBeInTheDocument();
      expect(solicitacaoExternaApi.criar).not.toHaveBeenCalled();

      await user.clear(campoCnpj);
      await user.paste('00.abc.123/0001-86');
      expect(campoCnpj).toHaveValue('00.ABC.123/0001-86');
      await user.click(screen.getByRole('button', { name: /continuar/i }));
      expect(screen.getByLabelText(/endereço da ocorrência/i)).toBeInTheDocument();
    });

    it('protege duplo clique, preserva tentativa imutável em falha ambígua (503/edição/Enter/429) e recupera via endpoint dedicado sem inventar status', async () => {
      const user = userEvent.setup({ delay: null });
      let rejeitarPrimeiro!: (erro: unknown) => void;
      vi.mocked(solicitacaoExternaApi.criar).mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejeitarPrimeiro = reject;
          }),
      );
      vi.mocked(solicitacaoExternaApi.recuperarComprovante)
        .mockRejectedValueOnce(new ApiError('Instabilidade', 503))
        .mockResolvedValueOnce(comprovanteRecuperadoMock);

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
      expect(await screen.findByText(/confirmação de envio pendente/i)).toBeInTheDocument();

      // Editar um campo do rascunho NÃO apaga a tentativa pendente nem gera nova chave
      const campoDescricao = screen.getByLabelText(/descrição da ocorrência/i);
      await user.type(campoDescricao, ' texto editado no rascunho');
      expect(screen.getByText(/confirmação de envio pendente/i)).toBeInTheDocument();

      // Acionar submit principal (ou Enter) chama recuperarComprovante com a MESMA chave/prova/payload congelado
      const botoesVerificar = screen.getAllByRole('button', { name: /verificar envio/i });
      await user.click(botoesVerificar[botoesVerificar.length - 1]!);
      expect(await screen.findByText(/não foi possível confirmar o registro da solicitação/i)).toBeInTheDocument();

      // Segunda tentativa de verificação conclui via endpoint dedicado de recuperação
      const botoesVerificar2 = screen.getAllByRole('button', { name: /verificar envio/i });
      await user.click(botoesVerificar2[0]!);

      expect(await screen.findByText(/comprovante da solicitação recuperado/i)).toBeInTheDocument();
      expect(screen.getByText(/comprovante recuperado/i)).toBeInTheDocument();
      expect(screen.getByText(/emitida em/i)).toBeInTheDocument();
      expect(screen.queryByText(/registrada em/i)).not.toBeInTheDocument();

      // Nunca chamou criar novamente!
      expect(solicitacaoExternaApi.criar).toHaveBeenCalledTimes(1);
      expect(solicitacaoExternaApi.recuperarComprovante).toHaveBeenCalledTimes(2);

      const [payloadOriginal, opcaoOriginal] = vi.mocked(solicitacaoExternaApi.criar).mock
        .calls[0]!;
      for (const [payloadRecup, opcaoRecup] of vi.mocked(solicitacaoExternaApi.recuperarComprovante)
        .mock.calls) {
        expect(opcaoRecup.chaveIdempotencia).toBe(opcaoOriginal.chaveIdempotencia);
        expect(opcaoRecup.provaTentativa).toBe(opcaoOriginal.provaTentativa);
        expect(payloadRecup).toEqual(payloadOriginal);
      }
    });

    it('quando recuperação retorna 401 (não encontrada), permite replay explícito com a mesma chave e prova', async () => {
      const user = userEvent.setup({ delay: null });
      vi.mocked(solicitacaoExternaApi.criar)
        .mockRejectedValueOnce(new ApiError('Erro de rede', 0))
        .mockResolvedValueOnce(comprovanteMock);
      vi.mocked(solicitacaoExternaApi.recuperarComprovante).mockRejectedValueOnce(
        new ApiError('Não localizado', 401, [], 'CREDENCIAL_EXTERNA_INVALIDA'),
      );

      renderizarFluxoIntegrado();
      await preencherEtapa1(user);
      await preencherEtapa2(user);
      await preencherEtapa3(user);

      await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));
      const botoesVerificar = await screen.findAllByRole('button', { name: /verificar envio/i });
      await user.click(botoesVerificar[0]!);

      expect(await screen.findByText(/comprovante ainda não confirmado/i)).toBeInTheDocument();
      const botoesReenviar = screen.getAllByRole('button', {
        name: /reenviar esta mesma tentativa/i,
      });
      await user.click(botoesReenviar[0]!);

      expect(await screen.findByText(/solicitação registrada com sucesso/i)).toBeInTheDocument();
      expect(solicitacaoExternaApi.criar).toHaveBeenCalledTimes(2);
      const [payload1, op1] = vi.mocked(solicitacaoExternaApi.criar).mock.calls[0]!;
      const [payload2, op2] = vi.mocked(solicitacaoExternaApi.criar).mock.calls[1]!;
      expect(op2.chaveIdempotencia).toBe(op1.chaveIdempotencia);
      expect(op2.provaTentativa).toBe(op1.provaTentativa);
      expect(payload2).toEqual(payload1);
    });

    it('HTTP 400 no replay de intenção incerta mantém a tentativa congelada sem gerar nova chave até abandono explícito informado', async () => {
      const user = userEvent.setup({ delay: null });
      vi.mocked(solicitacaoExternaApi.criar)
        .mockRejectedValueOnce(new ApiError('Servidor indisponível', 503))
        .mockRejectedValueOnce(
          new ApiError('Versão do aviso inválida', 400, [
            { campo: 'versao_aviso_privacidade', mensagem: 'Versão do aviso não aceita.' },
          ]),
        )
        .mockResolvedValueOnce(comprovanteMock);
      vi.mocked(solicitacaoExternaApi.recuperarComprovante)
        .mockRejectedValueOnce(
          new ApiError('Não localizado', 401, [], 'CREDENCIAL_EXTERNA_INVALIDA'),
        )
        .mockRejectedValueOnce(new ApiError('Ainda indisponível', 503));

      renderizarFluxoIntegrado();
      await preencherEtapa1(user);
      await preencherEtapa2(user);
      await preencherEtapa3(user);

      // 1) Criação inicial sofre 503 (resultado incerto)
      await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));
      const botoesVerificar = await screen.findAllByRole('button', { name: /verificar envio/i });

      // 2) Recuperação dedicada retorna 401 -> habilita replay explícito
      await user.click(botoesVerificar[0]!);
      const botoesReenviar = await screen.findAllByRole('button', {
        name: /reenviar esta mesma tentativa/i,
      });

      // 3) Replay com mesma chave/prova/payload retorna 400 -> tentativa NÃO é descartada
      await user.click(botoesReenviar[0]!);
      expect(
        await screen.findByText(/não foi possível confirmar o registro desta tentativa/i),
      ).toBeInTheDocument();
      expect(screen.getAllByText(/versão do aviso não aceita/i).length).toBeGreaterThan(0);

      // 4) Editar campo e acionar Enter/botão principal NÃO chama criar nem gera nova chave —
      // consulta novamente recuperarComprovante com a mesma chave/prova/payload congelado
      await user.type(screen.getByLabelText(/descrição da ocorrência/i), ' ajuste pos 400');
      const botoesVerificarPos400 = screen.getAllByRole('button', { name: /verificar envio/i });
      await user.click(botoesVerificarPos400[botoesVerificarPos400.length - 1]!);

      expect(solicitacaoExternaApi.criar).toHaveBeenCalledTimes(2);
      expect(solicitacaoExternaApi.recuperarComprovante).toHaveBeenCalledTimes(2);
      const [payloadOrig, opOrig] = vi.mocked(solicitacaoExternaApi.criar).mock.calls[0]!;
      const [payloadRecup2, opRecup2] = vi.mocked(solicitacaoExternaApi.recuperarComprovante).mock
        .calls[1]!;
      expect(opRecup2.chaveIdempotencia).toBe(opOrig.chaveIdempotencia);
      expect(opRecup2.provaTentativa).toBe(opOrig.provaTentativa);
      expect(payloadRecup2).toEqual(payloadOrig);

      // 5) Abandono só é possível mediante ciência explícita -> só então libera nova chave
      const botaoDescartar = screen.getByRole('button', {
        name: /descartar verificação e iniciar nova tentativa/i,
      });
      expect(botaoDescartar).toBeDisabled();
      await user.click(
        screen.getByLabelText(/estou ciente de que a solicitação anterior pode já/i),
      );
      await user.click(botaoDescartar);

      await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));
      expect(await screen.findByText(/solicitação registrada com sucesso/i)).toBeInTheDocument();
      expect(solicitacaoExternaApi.criar).toHaveBeenCalledTimes(3);
      const opNova = vi.mocked(solicitacaoExternaApi.criar).mock.calls[2]![1];
      expect(opNova.chaveIdempotencia).not.toBe(opOrig.chaveIdempotencia);
    });

    it('não regenera chave em 409 ou janela expirada sem abandono explícito informado, mas permite nova tentativa após erro definitivo 400', async () => {
      const user = userEvent.setup({ delay: null });
      vi.mocked(solicitacaoExternaApi.criar)
        .mockRejectedValueOnce(
          new ApiError('Conflito de idempotência', 409, [], 'CONFLITO_IDEMPOTENCIA'),
        )
        .mockRejectedValueOnce(
          new ApiError('Dados inválidos', 400, [
            { campo: 'descricao_ocorrencia', mensagem: 'Descrição muito curta.' },
          ]),
        )
        .mockRejectedValueOnce(
          new ApiError('Muitas tentativas', 429, [], undefined, undefined, 25),
        );

      renderizarFluxoIntegrado();
      await preencherEtapa1(user);
      await preencherEtapa2(user);
      await preencherEtapa3(user);

      // 1) 409 bloqueia submit principal e exige abandono explícito informado
      await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));
      expect(await screen.findByText(/conflito na tentativa anterior/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /resolução pendente/i })).toBeDisabled();
      const botaoDescartar = screen.getByRole('button', {
        name: /descartar verificação e iniciar nova tentativa/i,
      });
      expect(botaoDescartar).toBeDisabled();

      await user.click(
        screen.getByLabelText(/estou ciente de que a solicitação anterior pode já/i),
      );
      expect(botaoDescartar).toBeEnabled();
      await user.click(botaoDescartar);

      // 2) Após abandono informado, envia nova tentativa e recebe erro definitivo 400
      await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));
      expect((await screen.findAllByText(/descrição muito curta/i)).length).toBeGreaterThan(0);

      // 3) Erro 400 é definitivo: corrigir e enviar gera chave nova legitimamente e trata 429
      await user.type(screen.getByLabelText(/descrição da ocorrência/i), ' corrigida');
      await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));
      expect(await screen.findByText(/muitas tentativas em sequência/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /aguarde 25s/i })).toBeDisabled();

      const chave1 = vi.mocked(solicitacaoExternaApi.criar).mock.calls[0]![1].chaveIdempotencia;
      const chave2 = vi.mocked(solicitacaoExternaApi.criar).mock.calls[1]![1].chaveIdempotencia;
      const chave3 = vi.mocked(solicitacaoExternaApi.criar).mock.calls[2]![1].chaveIdempotencia;
      expect(chave2).not.toBe(chave1);
      expect(chave3).not.toBe(chave2);
    }, 15000);

    it('quando a janela de recuperação de 15 minutos expira, bloqueia criação automática e orienta contato com a FSPH', async () => {
      const user = userEvent.setup({ delay: null });
      const agoraReal = Date.now();
      const spyNow = vi.spyOn(Date, 'now').mockReturnValue(agoraReal);
      try {
        vi.mocked(solicitacaoExternaApi.criar).mockRejectedValueOnce(
          new ApiError('Servidor indisponível', 503),
        );

        renderizarFluxoIntegrado();
        await preencherEtapa1(user);
        await preencherEtapa2(user);
        await preencherEtapa3(user);

        await user.click(screen.getByRole('button', { name: /enviar solicitação svo/i }));
        expect(await screen.findByText(/confirmação de envio pendente/i)).toBeInTheDocument();

        // Avança relógio em 16 minutos (> 15 min) e tenta verificar envio
        spyNow.mockReturnValue(agoraReal + 16 * 60 * 1000);
        const botoesVerificar = screen.getAllByRole('button', { name: /verificar envio/i });
        await user.click(botoesVerificar[0]!);

        expect(await screen.findByText(/prazo de verificação encerrado/i)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /resolução pendente/i })).toBeDisabled();
        expect(solicitacaoExternaApi.criar).toHaveBeenCalledTimes(1);
        expect(solicitacaoExternaApi.recuperarComprovante).not.toHaveBeenCalled();
      } finally {
        spyNow.mockRestore();
      }
    });

    it('mantém honeypot website_hp oculto de teclado e leitores de tela e abre modal de Contatos com dados oficiais da FSPH', async () => {
      const user = userEvent.setup({ delay: null });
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
      const user = userEvent.setup({ delay: null });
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
  },
);
